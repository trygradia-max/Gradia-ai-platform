BEGIN;

-- Commercial Billing: automatic period close (sandbox/test mode only).
--
-- Until now a closed Stripe period could be settled only by a LIVE OWNER calling `commercial_settlement_begin`, and no
-- application code did, so the (already merged) dispatch worker never had anything to dispatch. This migration lets ONE
-- system actor settle a period, under rules that are strictly narrower than the owner's:
--   * the period must be a verified Stripe subscription period this database already holds (the caller cannot invent one);
--   * the renewal must be confirmed: this database also holds the NEXT verified period of the same subscription, which is the
--     account's current one. A canceled, lapsed or unconfirmed subscription has no successor and is never closed automatically;
--   * not before a short evidence delay after the period end;
--   * a period that would SEND anything must be settled before the renewal invoice finalizes. Late, it is refused and stays
--     visible as missed; it is never sent into an invoice that has already closed;
--   * the system actor names no person: `requested_by` is NULL and `requested_by_kind` says so. Nobody is impersonated.
-- Everything else (catalog, customer, sticky integrity block, exact period + chain, membership coverage, evidence digest,
-- arithmetic, cap, replay, conflict, overlap, deterministic identifiers) is the SAME body, moved into one internal function.
--
-- Objects:
--  * commercial_settlements.requested_by_kind    new column, constant default 'owner' (no row is rewritten); requested_by is
--                                                nullable ONLY for the system kind (CHECK)
--  * commercial_settlement_begin_core            the PR E1 body, executable by NO role; differs only in the requester check,
--                                                the recorded requester kind and one event detail
--  * commercial_settlement_begin                 same signature and ACL; now delegates to the core as 'owner'
--  * commercial_settlement_close_begin           service role only; the system actor
--  * commercial_settlement_close_attempts        append-only record of every attempt that did NOT settle
--  * commercial_settlement_close_due / _record / _overview   service-role worklist, refusal record and operator counts
--  * commercial_worker_leases                    one more fixed worker kind, `settlement_close`
-- No settlement, line, event, period, evidence, account or usage row is altered or backfilled.

DO $$
BEGIN
  IF to_regprocedure('public.commercial_settlement_begin(uuid,uuid,text,text,timestamptz,timestamptz,timestamptz,text,jsonb,text,text,jsonb,text)') IS NULL
     OR to_regprocedure('public.commercial_subscription_period_status(uuid,timestamptz,timestamptz)') IS NULL
     OR to_regclass('public.commercial_worker_leases') IS NULL
     OR to_regclass('public.commercial_subscription_poll_schedule') IS NULL THEN
    RAISE EXCEPTION 'PR D, E1, F2 and F3 billing objects are required' USING ERRCODE='23514';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Who requested a settlement
-- ---------------------------------------------------------------------------
ALTER TABLE public.commercial_settlements
  ADD COLUMN requested_by_kind text NOT NULL DEFAULT 'owner'
    CONSTRAINT commercial_settlements_requested_by_kind_check CHECK (requested_by_kind IN ('owner', 'system_period_close')),
  ALTER COLUMN requested_by DROP NOT NULL,
  ADD CONSTRAINT commercial_settlements_requester_check CHECK ((requested_by_kind = 'owner') = (requested_by IS NOT NULL));

-- ---------------------------------------------------------------------------
-- One more fixed worker kind (existing rows already satisfy the wider check)
-- ---------------------------------------------------------------------------
ALTER TABLE public.commercial_worker_leases DROP CONSTRAINT commercial_worker_leases_worker_check;
ALTER TABLE public.commercial_worker_leases ADD CONSTRAINT commercial_worker_leases_worker_check
  CHECK (worker IN ('settlement_close', 'settlement_dispatch', 'delivery_reconcile', 'adjustment_apply', 'subscription_poll'));
INSERT INTO public.commercial_worker_leases (worker) VALUES ('settlement_close');

-- ---------------------------------------------------------------------------
-- Attempts that did not settle (append-only). A success needs no row: the settlement is its own evidence.
-- ---------------------------------------------------------------------------
CREATE TABLE public.commercial_settlement_close_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  period_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('blocked', 'refused', 'failed')),
  -- A finite code, never an error text.
  code text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{2,63}$'),
  attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (shop_id, period_id) REFERENCES public.commercial_subscription_periods(shop_id, id) ON DELETE CASCADE
);
CREATE INDEX commercial_settlement_close_attempts_period_idx
  ON public.commercial_settlement_close_attempts (shop_id, period_id, attempted_at DESC);
CREATE TRIGGER commercial_settlement_close_attempts_append_only
  BEFORE UPDATE OR DELETE ON public.commercial_settlement_close_attempts
  FOR EACH ROW EXECUTE FUNCTION public.commercial_usage_append_only();
CREATE TRIGGER commercial_settlement_close_attempts_no_truncate
  BEFORE TRUNCATE ON public.commercial_settlement_close_attempts
  FOR EACH STATEMENT EXECUTE FUNCTION public.commercial_usage_append_only();
ALTER TABLE public.commercial_settlement_close_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_settlement_close_attempts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.commercial_settlement_close_attempts TO service_role;

-- ---------------------------------------------------------------------------
-- The close window, in one place:
--   not_before  period end + 10 minutes  (let evidence recorded at the boundary land)
--   deadline    period end + 50 minutes  (the renewal invoice stays a draft for about an hour)
--   give up     period end + 35 days     (the provider refuses meter events older than that)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.commercial_settlement_close_bounds(p_period_end timestamptz)
RETURNS TABLE (not_before timestamptz, deadline timestamptz, give_up timestamptz)
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT p_period_end + interval '10 minutes', p_period_end + interval '50 minutes', p_period_end + interval '840 hours';
$$;

-- Stripe itself confirmed that this period was followed by the next one, the account still follows that subscription, and it
-- is not canceled, incomplete, unknown or under an integrity block. Anything else is not closed automatically.
CREATE FUNCTION public.commercial_settlement_close_renewal_confirmed(p_shop uuid, p_period uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.commercial_subscription_periods p
      JOIN public.commercial_billing_accounts a ON a.shop_id = p.shop_id
      JOIN public.commercial_subscription_evidence ev ON ev.shop_id = a.shop_id AND ev.id = a.current_evidence_id
      JOIN public.commercial_subscription_periods nxt ON nxt.shop_id = p.shop_id
           AND nxt.provider_subscription_id = p.provider_subscription_id AND nxt.period_start = p.period_end
     WHERE p.shop_id = p_shop AND p.id = p_period
       AND a.state IN ('active', 'past_due') AND a.provider_mode = 'test'
       AND ev.provider_subscription_id = p.provider_subscription_id);
$$;

-- ---------------------------------------------------------------------------
-- The settlement body (PR E1 text). Executable by no role; the two entry points below are the only callers.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.commercial_settlement_begin_core(
  p_requested_by_kind text,
  p_shop uuid,
  p_actor uuid,
  p_catalog_version text,
  p_plan_key text,
  p_window_start timestamptz,
  p_window_end timestamptz,
  p_as_of timestamptz,
  p_evidence_digest text,
  p_document jsonb,
  p_document_digest text,
  p_mapping_version text,
  p_deliveries jsonb,
  p_idempotency_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  acct public.commercial_billing_accounts;
  existing public.commercial_settlements;
  hdr public.commercial_settlements;
  usage jsonb;
  membership jsonb;
  computed text;
  comp jsonb;
  dlv jsonb;
  cov_from timestamptz;
  base_c integer; seat_c integer; usage_c integer; cap_c integer; total_c integer;
  sum_usage bigint := 0;
  seat_found boolean := false;
  comp_count integer := 0;
  seen text[] := ARRAY[]::text[];
  basis text; ev_value bigint; line_id uuid;
  dlv_by_component jsonb := '{}'::jsonb;
  period_status jsonb;
BEGIN
  PERFORM public.commercial_billing_require_service();
  -- Exactly two requesters exist: a live owner of this exact shop, or the period-close system actor (which names no person).
  IF p_requested_by_kind = 'owner' THEN
    IF NOT public.commercial_billing_actor_is_owner(p_shop, p_actor) THEN
      RAISE EXCEPTION 'Owner authority required' USING ERRCODE='42501';
    END IF;
  ELSIF p_requested_by_kind IS DISTINCT FROM 'system_period_close' OR p_actor IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown settlement requester' USING ERRCODE='42501';
  END IF;
  IF p_catalog_version IS DISTINCT FROM '2026-11-03.v1' OR p_plan_key IS DISTINCT FROM 'founder-pilot' THEN
    RAISE EXCEPTION 'Unapproved catalog or plan' USING ERRCODE='22023';
  END IF;
  IF p_window_start IS NULL OR p_window_end IS NULL OR p_as_of IS NULL
     OR p_evidence_digest !~ '^[0-9a-f]{64}$' OR p_document_digest !~ '^[0-9a-f]{64}$'
     OR p_document IS NULL OR jsonb_typeof(p_document) <> 'object'
     OR p_deliveries IS NULL OR jsonb_typeof(p_deliveries) <> 'array'
     OR p_mapping_version IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Invalid settlement request' USING ERRCODE='22023';
  END IF;

  -- Exact and closed. The window must equal a VERIFIED Stripe subscription period (below);
  -- calendar/UTC alignment and month length are no longer what authorizes a settlement.
  IF p_window_end <= p_window_start OR p_window_end - p_window_start > interval '40 days' THEN
    RAISE EXCEPTION 'Window is not a subscription period' USING ERRCODE='CB422';
  END IF;
  IF p_window_end > p_as_of OR p_as_of > clock_timestamp() THEN
    RAISE EXCEPTION 'Window is not closed at the evidence instant' USING ERRCODE='CB422';
  END IF;

  -- Serialize every settlement and activation-adjacent write for this shop on the
  -- account row (same lock order as PR C: the account row is the single shop lock).
  SELECT * INTO acct FROM public.commercial_billing_accounts WHERE shop_id = p_shop FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No billing account' USING ERRCODE='CB422';
  END IF;
  IF acct.catalog_version <> p_catalog_version OR acct.plan_key <> p_plan_key THEN
    RAISE EXCEPTION 'Account is bound to a different catalog or plan' USING ERRCODE='CB409';
  END IF;
  IF acct.platform_customer_id IS NULL THEN
    RAISE EXCEPTION 'No platform customer' USING ERRCODE='CB422';
  END IF;
  -- An integrity block (duplicate subscription, period conflict, ...) means the ledger and
  -- the provider disagree: nothing is settled until a reviewed reconciliation clears it.
  IF acct.state = 'reconciliation_required' THEN
    RAISE EXCEPTION 'Account requires reconciliation' USING ERRCODE='CB422';
  END IF;
  -- Exact verified Stripe subscription period, chained back to the subscription's own start.
  period_status := public.commercial_subscription_period_status(p_shop, p_window_start, p_window_end);
  IF (period_status ->> 'verified')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Window is not a verified subscription period' USING ERRCODE='CB422';
  END IF;
  IF (period_status ->> 'chain_complete')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Subscription period history is incomplete' USING ERRCODE='CB422';
  END IF;

  -- Complete membership coverage of the whole window (never reconstructed).
  SELECT c.covered_from INTO cov_from FROM public.commercial_membership_coverage c
    WHERE c.shop_id = p_shop AND c.recorded_at <= p_as_of;
  IF cov_from IS NULL OR cov_from > p_window_start THEN
    RAISE EXCEPTION 'Membership coverage is incomplete' USING ERRCODE='CB422';
  END IF;

  -- The evidence the document was built from must still be exactly this evidence.
  usage := public.commercial_usage_read(p_shop, p_window_start, p_window_end, p_as_of);
  membership := public.commercial_membership_read(p_shop, p_window_start, p_window_end, p_as_of);
  computed := public.commercial_settlement_evidence_digest(usage, membership);

  SELECT * INTO existing FROM public.commercial_settlements
    WHERE shop_id = p_shop AND window_start = p_window_start AND window_end = p_window_end;
  IF FOUND THEN
    IF existing.catalog_version = p_catalog_version AND existing.plan_key = p_plan_key
       AND existing.document_digest = p_document_digest AND existing.evidence_digest = p_evidence_digest
       AND existing.idempotency_key = p_idempotency_key AND existing.mapping_version = p_mapping_version
       AND computed = existing.evidence_digest THEN
      RETURN jsonb_build_object('action', 'replay', 'settlement_id', existing.id,
        'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('line_id', l.id, 'component', l.component,
           'delivery_status', l.delivery_status) ORDER BY l.component), '[]'::jsonb)
           FROM public.commercial_settlement_lines l WHERE l.settlement_id = existing.id));
    END IF;
    RAISE EXCEPTION 'A different settlement already exists for this window' USING ERRCODE='CB409';
  END IF;
  IF computed <> p_evidence_digest THEN
    RAISE EXCEPTION 'Evidence changed since it was read' USING ERRCODE='CB409';
  END IF;
  IF EXISTS (SELECT 1 FROM public.commercial_settlements s
              WHERE s.shop_id = p_shop AND s.window_start < p_window_end AND s.window_end > p_window_start) THEN
    RAISE EXCEPTION 'Window overlaps an existing settlement' USING ERRCODE='CB409';
  END IF;

  -- Document invariants (arithmetic only; pricing stays in the reviewed preview code).
  IF p_document ->> 'state' IS DISTINCT FROM 'ok'
     OR p_document ->> 'catalog_version' IS DISTINCT FROM p_catalog_version
     OR p_document ->> 'plan_key' IS DISTINCT FROM p_plan_key
     OR jsonb_typeof(p_document -> 'components') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Document is not a settleable preview' USING ERRCODE='22023';
  END IF;
  BEGIN
    base_c := (p_document ->> 'base_cents')::int;
    seat_c := (p_document ->> 'seat_cents')::int;
    usage_c := (p_document ->> 'usage_cents')::int;
    cap_c := (p_document ->> 'usage_cap_cents')::int;
    total_c := (p_document ->> 'total_cents')::int;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Document totals are malformed' USING ERRCODE='22023';
  END;
  IF base_c < 0 OR seat_c < 0 OR usage_c < 0 OR cap_c < 0 OR total_c <> base_c + seat_c + usage_c OR usage_c > cap_c THEN
    RAISE EXCEPTION 'Document totals are inconsistent or exceed the cap' USING ERRCODE='22023';
  END IF;

  FOR dlv IN SELECT * FROM jsonb_array_elements(p_deliveries) LOOP
    IF jsonb_typeof(dlv) <> 'object' OR dlv ->> 'component' IS NULL OR dlv_by_component ? (dlv ->> 'component') THEN
      RAISE EXCEPTION 'Malformed or duplicate delivery' USING ERRCODE='22023';
    END IF;
    dlv_by_component := dlv_by_component || jsonb_build_object(dlv ->> 'component', dlv);
  END LOOP;

  FOR comp IN SELECT * FROM jsonb_array_elements(p_document -> 'components') LOOP
    comp_count := comp_count + 1;
    IF comp ->> 'component' IS NULL OR comp ->> 'component' = ANY (seen)
       OR comp ->> 'component' NOT IN ('standard_digital_outcome', 'qualified_lead', 'confirmed_appointment',
          'inbound_voice_agent_minute', 'sms_segment', 'extra_operator_seat_proration') THEN
      RAISE EXCEPTION 'Unknown or duplicate component' USING ERRCODE='22023';
    END IF;
    seen := seen || (comp ->> 'component');
    IF comp ->> 'component' = 'extra_operator_seat_proration' THEN
      seat_found := true;
      IF (comp ->> 'charge_cents')::int <> seat_c THEN
        RAISE EXCEPTION 'Seat component does not match the document total' USING ERRCODE='22023';
      END IF;
    ELSE
      sum_usage := sum_usage + (comp ->> 'charge_cents')::int;
    END IF;
  END LOOP;
  IF comp_count <> 6 OR NOT seat_found OR sum_usage <> usage_c THEN
    RAISE EXCEPTION 'Components do not match the document totals' USING ERRCODE='22023';
  END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(dlv_by_component)) > 6 THEN
    RAISE EXCEPTION 'Too many deliveries' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.commercial_settlements (
    shop_id, catalog_version, plan_key, window_start, window_end, as_of, evidence_digest, document_digest,
    document, base_cents, seat_cents, usage_cents, usage_cap_cents, total_cents, mapping_version,
    stripe_customer_id, account_version, requested_by, requested_by_kind, idempotency_key)
  VALUES (p_shop, p_catalog_version, p_plan_key, p_window_start, p_window_end, p_as_of, p_evidence_digest,
    p_document_digest, p_document, base_c, seat_c, usage_c, cap_c, total_c, p_mapping_version,
    acct.platform_customer_id, acct.version, p_actor, p_requested_by_kind, p_idempotency_key)
  RETURNING * INTO hdr;

  FOR comp IN SELECT * FROM jsonb_array_elements(p_document -> 'components') LOOP
    dlv := dlv_by_component -> (comp ->> 'component');
    IF dlv IS NULL THEN
      -- Nothing to deliver: the component must settle to zero in BOTH measures.
      IF (comp ->> 'charge_cents')::int <> 0 THEN
        RAISE EXCEPTION 'A charged component has no delivery' USING ERRCODE='22023';
      END IF;
      INSERT INTO public.commercial_settlement_lines (settlement_id, shop_id, component, included_quantity,
        recognized_quantity, billed_quantity, charge_cents, delivery_status)
      VALUES (hdr.id, p_shop, comp ->> 'component', comp ->> 'included_quantity', comp ->> 'recognized_quantity',
        comp ->> 'billed_quantity', 0, 'not_required');
    ELSE
      basis := dlv ->> 'value_basis';
      ev_value := (dlv ->> 'event_value')::bigint;
      IF basis = 'charge_cents' THEN
        IF ev_value <> (comp ->> 'charge_cents')::int THEN
          RAISE EXCEPTION 'Delivery value does not equal the settled charge' USING ERRCODE='22023';
        END IF;
      ELSIF basis = 'billed_quantity' THEN
        IF (comp ->> 'billed_quantity') !~ '^[0-9]+$' OR ev_value <> (comp ->> 'billed_quantity')::bigint THEN
          RAISE EXCEPTION 'Delivery value does not equal the settled quantity' USING ERRCODE='22023';
        END IF;
      ELSE
        RAISE EXCEPTION 'Unknown delivery value basis' USING ERRCODE='22023';
      END IF;
      IF ev_value <= 0 THEN
        RAISE EXCEPTION 'A delivery must carry a positive value' USING ERRCODE='22023';
      END IF;
      INSERT INTO public.commercial_settlement_lines (settlement_id, shop_id, component, included_quantity,
        recognized_quantity, billed_quantity, charge_cents, value_basis, event_name, event_value,
        provider_identifier, event_timestamp, delivery_status)
      VALUES (hdr.id, p_shop, comp ->> 'component', comp ->> 'included_quantity', comp ->> 'recognized_quantity',
        comp ->> 'billed_quantity', (comp ->> 'charge_cents')::int, basis, dlv ->> 'event_name', ev_value,
        dlv ->> 'provider_identifier', (dlv ->> 'event_timestamp')::timestamptz, 'pending');
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(dlv_by_component) k
              WHERE NOT (k = ANY (seen))) THEN
    RAISE EXCEPTION 'Delivery for an unknown component' USING ERRCODE='22023';
  END IF;

  PERFORM public.commercial_settlement_emit(p_shop, hdr.id, NULL, 'settlement_created', p_actor,
    jsonb_build_object('requested_by_kind', p_requested_by_kind, 'total_cents', total_c, 'usage_cents', usage_c, 'seat_cents', seat_c,
      'deliveries', (SELECT count(*) FROM public.commercial_settlement_lines WHERE settlement_id = hdr.id AND delivery_status = 'pending')));

  RETURN jsonb_build_object('action', 'created', 'settlement_id', hdr.id,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('line_id', l.id, 'component', l.component,
       'delivery_status', l.delivery_status) ORDER BY l.component), '[]'::jsonb)
       FROM public.commercial_settlement_lines l WHERE l.settlement_id = hdr.id));
END $$;

-- The owner path: same signature, same ACL (CREATE OR REPLACE keeps it), same behavior.
CREATE OR REPLACE FUNCTION public.commercial_settlement_begin(
  p_shop uuid,
  p_actor uuid,
  p_catalog_version text,
  p_plan_key text,
  p_window_start timestamptz,
  p_window_end timestamptz,
  p_as_of timestamptz,
  p_evidence_digest text,
  p_document jsonb,
  p_document_digest text,
  p_mapping_version text,
  p_deliveries jsonb,
  p_idempotency_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  RETURN public.commercial_settlement_begin_core('owner', p_shop, p_actor, p_catalog_version, p_plan_key, p_window_start,
    p_window_end, p_as_of, p_evidence_digest, p_document, p_document_digest, p_mapping_version, p_deliveries, p_idempotency_key);
END $$;

-- The system path. The window is not an input: it is read from the named VERIFIED period of that exact shop.
CREATE FUNCTION public.commercial_settlement_close_begin(
  p_shop uuid,
  p_period uuid,
  p_catalog_version text,
  p_plan_key text,
  p_as_of timestamptz,
  p_evidence_digest text,
  p_document jsonb,
  p_document_digest text,
  p_mapping_version text,
  p_deliveries jsonb,
  p_idempotency_key text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  per public.commercial_subscription_periods;
  b record;
  v_document_start timestamptz;
  v_document_end timestamptz;
BEGIN
  PERFORM public.commercial_billing_require_service();
  SELECT * INTO per FROM public.commercial_subscription_periods WHERE shop_id = p_shop AND id = p_period;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown subscription period' USING ERRCODE='22023';
  END IF;
  SELECT * INTO b FROM public.commercial_settlement_close_bounds(per.period_end);
  -- The document and the evidence instant must be about THIS period, so a document built for one period cannot close another.
  BEGIN
    v_document_start := (p_document ->> 'window_start')::timestamptz;
    v_document_end := (p_document ->> 'window_end')::timestamptz;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Document window is malformed' USING ERRCODE='22023';
  END;
  IF v_document_start IS DISTINCT FROM per.period_start OR v_document_end IS DISTINCT FROM per.period_end THEN
    RAISE EXCEPTION 'Document is not about this period' USING ERRCODE='22023';
  END IF;
  -- Serialize on the shop lock BEFORE reading the clock, so waiting for it cannot carry a close past the deadline.
  PERFORM 1 FROM public.commercial_billing_accounts WHERE shop_id = p_shop FOR UPDATE;
  IF NOT public.commercial_settlement_close_renewal_confirmed(p_shop, p_period) THEN
    RAISE EXCEPTION 'Renewal is not confirmed' USING ERRCODE='CB422';
  END IF;
  IF p_as_of IS NULL OR p_as_of < b.not_before THEN
    RAISE EXCEPTION 'Period close is too early' USING ERRCODE='CB422';
  END IF;
  IF p_deliveries IS NULL OR jsonb_typeof(p_deliveries) <> 'array' THEN
    RAISE EXCEPTION 'Invalid settlement request' USING ERRCODE='22023';
  END IF;
  -- Past the deadline only a period that sends nothing may still close (an exact replay is always allowed).
  IF jsonb_array_length(p_deliveries) > 0 AND clock_timestamp() > b.deadline
     AND NOT EXISTS (SELECT 1 FROM public.commercial_settlements s
                      WHERE s.shop_id = p_shop AND s.window_start = per.period_start AND s.window_end = per.period_end) THEN
    RAISE EXCEPTION 'Period close deadline has passed' USING ERRCODE='CB422';
  END IF;
  RETURN public.commercial_settlement_begin_core('system_period_close', p_shop, NULL, p_catalog_version, p_plan_key,
    per.period_start, per.period_end, p_as_of, p_evidence_digest, p_document, p_document_digest, p_mapping_version,
    p_deliveries, p_idempotency_key);
END $$;

-- ---------------------------------------------------------------------------
-- Worklist: closed, verified, unsettled periods. Periods still inside the window come first (a backlog that is already late
-- cannot push them past their deadline), then never-attempted, then least recently attempted, so a period that can never settle
-- (cap exceeded, coverage gap, ...) cannot starve the others. Inside the window a refused period is retried every
-- 5 minutes; past the deadline once a day until the provider would refuse its events anyway.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.commercial_settlement_close_due(p_limit integer DEFAULT 10, p_shop uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
BEGIN
  PERFORM public.commercial_billing_require_service();
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('shop_id', d.shop_id, 'period_id', d.id,
      'window_start', d.period_start, 'window_end', d.period_end) ORDER BY d.late, d.last_attempt NULLS FIRST, d.period_end, d.id), '[]'::jsonb)
    FROM (
      SELECT p.shop_id, p.id, p.period_start, p.period_end, la.last_attempt, v_now > b.deadline AS late
        FROM public.commercial_subscription_periods p
        JOIN public.commercial_billing_accounts a ON a.shop_id = p.shop_id
        CROSS JOIN LATERAL public.commercial_settlement_close_bounds(p.period_end) b
        LEFT JOIN LATERAL (SELECT max(t.attempted_at) AS last_attempt FROM public.commercial_settlement_close_attempts t
                            WHERE t.shop_id = p.shop_id AND t.period_id = p.id) la ON true
       WHERE (p_shop IS NULL OR p.shop_id = p_shop)
         AND a.platform_customer_id IS NOT NULL
         AND a.catalog_version = '2026-11-03.v1' AND a.plan_key = 'founder-pilot'
         AND public.commercial_settlement_close_renewal_confirmed(p.shop_id, p.id)
         AND v_now >= b.not_before AND v_now < b.give_up
         AND (la.last_attempt IS NULL OR la.last_attempt <=
               v_now - CASE WHEN v_now <= b.deadline THEN interval '5 minutes' ELSE interval '24 hours' END)
         AND NOT EXISTS (SELECT 1 FROM public.commercial_settlements s
                          WHERE s.shop_id = p.shop_id AND s.window_start = p.period_start AND s.window_end = p.period_end)
       ORDER BY v_now > b.deadline, la.last_attempt NULLS FIRST, p.period_end, p.id
       LIMIT greatest(1, least(coalesce(p_limit, 10), 100))) d);
END $$;

CREATE FUNCTION public.commercial_settlement_close_record(p_shop uuid, p_period uuid, p_outcome text, p_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM public.commercial_billing_require_service();
  IF NOT EXISTS (SELECT 1 FROM public.commercial_subscription_periods WHERE shop_id = p_shop AND id = p_period) THEN
    RAISE EXCEPTION 'Unknown subscription period' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.commercial_settlement_close_attempts (shop_id, period_id, outcome, code)
  VALUES (p_shop, p_period, p_outcome, p_code);
  RETURN jsonb_build_object('recorded', true);
END $$;

-- Operator counts only: no tenant, id or amount.
--   unsettled  closed, verified periods with no settlement, past the evidence delay (any account state)
--   missed     of those, past the deadline: an automatic close can no longer send their usage
--   held       of those, not attempted: renewal not confirmed (canceled, lapsed, unconfirmed or under an integrity block)
--   gave_up    of those, past the provider's own event-age limit
CREATE FUNCTION public.commercial_settlement_close_overview(p_shop uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
BEGIN
  PERFORM public.commercial_billing_require_service();
  RETURN (SELECT jsonb_build_object(
      'unsettled', count(*),
      'missed', count(*) FILTER (WHERE v_now > b.deadline),
      'held', count(*) FILTER (WHERE NOT public.commercial_settlement_close_renewal_confirmed(p.shop_id, p.id)),
      'gave_up', count(*) FILTER (WHERE v_now >= b.give_up))
    FROM public.commercial_subscription_periods p
    CROSS JOIN LATERAL public.commercial_settlement_close_bounds(p.period_end) b
   WHERE (p_shop IS NULL OR p.shop_id = p_shop) AND v_now >= b.not_before
     AND NOT EXISTS (SELECT 1 FROM public.commercial_settlements s
                      WHERE s.shop_id = p.shop_id AND s.window_start = p.period_start AND s.window_end = p.period_end));
END $$;

-- ---------------------------------------------------------------------------
-- ACLs. Browser roles get nothing. The core and the two helpers are executable by no role.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION
  public.commercial_settlement_close_bounds(timestamptz),
  public.commercial_settlement_close_renewal_confirmed(uuid, uuid),
  public.commercial_settlement_begin_core(text, uuid, uuid, text, text, timestamptz, timestamptz, timestamptz, text, jsonb, text, text, jsonb, text),
  public.commercial_settlement_close_begin(uuid, uuid, text, text, timestamptz, text, jsonb, text, text, jsonb, text),
  public.commercial_settlement_close_due(integer, uuid),
  public.commercial_settlement_close_record(uuid, uuid, text, text),
  public.commercial_settlement_close_overview(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.commercial_settlement_close_begin(uuid, uuid, text, text, timestamptz, text, jsonb, text, text, jsonb, text),
  public.commercial_settlement_close_due(integer, uuid),
  public.commercial_settlement_close_record(uuid, uuid, text, text),
  public.commercial_settlement_close_overview(uuid)
  TO service_role;

COMMIT;
