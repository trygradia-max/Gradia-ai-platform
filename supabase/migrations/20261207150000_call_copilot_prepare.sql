BEGIN;

-- Call Copilot: the explicit, owner-requested "Prepare proposals" path (completion orchestration).
--
-- Until now proposeFromCall (PR E) had no caller and no model-backed extractor. This migration adds the durable contract
-- that request path needs, and nothing that can act on its own:
--
--  * call_copilot_current_evidence     resolves, on the server, the call's latest sealed evidence revision and whether it
--                                      is still current. The caller never chooses the evidence.
--  * call_copilot_extraction_attempts  a claim ledger: at most ONE extractor attempt in flight per output identity
--                                      (shop, call, evidence digest, extractor id + version, schema version), each with a
--                                      bounded lease. A lease that ran out can never prove that nothing was sent, so it
--                                      becomes a terminal unknown outcome, never a retry.
--  * call_copilot_extraction_outcomes  the FIRST outcome recorded for an attempt (first wins). A completed outcome stores the
--                                      validated extractor output with a SHA-256 digest that is re-verified on every read;
--                                      it is the output cache for its identity, so the same evidence and extractor are never
--                                      sent to the provider twice. An unknown outcome is terminal for its identity.
--  * call_copilot_claim_extraction / call_copilot_finish_extraction   the only writers (service role only).
--
-- The output identity deliberately excludes the requesting member, the CRM context and the agent definition: the
-- extractor's output depends only on the evidence and the extractor. Planning and the run identity stay exactly as PR E
-- defined them (call_copilot_record_extraction is untouched), so every member, CRM state and definition still gets its
-- own run and its own APPROVAL REQUIRED proposals, re-verified by control_claim at approval.
--
-- No existing table, column, function, row or grant is altered. Lock order: claim and finish lock ONLY the call row
-- (FOR UPDATE), and the new tables reference no shop row directly, so they cannot invert the recorder's shop -> call order.
--
-- Deploy order: apply this migration BEFORE deploying the app code that calls these functions. Until then the Prepare
-- action fails closed (the database refuses an unknown function and nothing is prepared).

DO $$
BEGIN
  IF to_regclass('public.call_copilot_evidence_revisions') IS NULL OR to_regclass('public.call_copilot_extraction_runs') IS NULL
     OR to_regprocedure('public.call_copilot_evidence_is_current(uuid,uuid)') IS NULL
     OR to_regprocedure('public.call_copilot_actor_ok(uuid,uuid)') IS NULL
     OR to_regprocedure('public.call_copilot_assert_capture(uuid,uuid,text,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Call Copilot PR D/E objects are required' USING ERRCODE = '23514';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Attempts: one claim per extractor attempt. Never updated; the lease is fixed when the attempt is claimed.
-- ---------------------------------------------------------------------------
CREATE TABLE public.call_copilot_extraction_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL,
  call_id uuid NOT NULL,
  evidence_revision_id uuid NOT NULL,
  -- sha256 of (shop, call, evidence digest, extractor id, extractor version, schema version), computed by the claim.
  output_key text NOT NULL CHECK (output_key ~ '^[0-9a-f]{64}$'),
  extractor_id text NOT NULL CHECK (extractor_id ~ '^[a-z][a-z0-9._-]{1,63}$'),
  extractor_version text NOT NULL CHECK (extractor_version ~ '^[A-Za-z0-9._-]{1,64}$'),
  schema_version integer NOT NULL CHECK (schema_version >= 1),
  requested_by uuid NOT NULL,
  claimed_at timestamptz NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  CHECK (lease_expires_at > claimed_at AND lease_expires_at <= claimed_at + interval '300 seconds'),
  UNIQUE (shop_id, id),
  UNIQUE (shop_id, id, call_id, output_key),
  FOREIGN KEY (shop_id, call_id) REFERENCES public.call_copilot_calls(shop_id, id) ON DELETE CASCADE,
  FOREIGN KEY (shop_id, evidence_revision_id) REFERENCES public.call_copilot_evidence_revisions(shop_id, id) ON DELETE CASCADE
);
CREATE INDEX call_copilot_extraction_attempts_key_idx
  ON public.call_copilot_extraction_attempts (shop_id, output_key, claimed_at);

-- ---------------------------------------------------------------------------
-- Outcomes: the first outcome of an attempt. A completed outcome carries the validated output and its digest.
-- ---------------------------------------------------------------------------
CREATE TABLE public.call_copilot_extraction_outcomes (
  attempt_id uuid PRIMARY KEY,
  shop_id uuid NOT NULL,
  call_id uuid NOT NULL,
  output_key text NOT NULL CHECK (output_key ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('completed', 'failed_before_effect', 'unknown_outcome')),
  failure_code text CHECK (failure_code ~ '^[a-z][a-z0-9_]{2,63}$'),
  output jsonb,
  output_digest text CHECK (output_digest ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'completed') = (output IS NOT NULL)),
  CHECK ((status = 'completed') = (failure_code IS NULL)),
  CHECK ((output IS NULL) = (output_digest IS NULL)),
  CHECK (output IS NULL OR (jsonb_typeof(output) = 'object' AND jsonb_typeof(output -> 'proposals') = 'array'
    AND octet_length(output::text) <= 1048576)),
  -- The outcome inherits its call and output identity from its attempt; neither can be written independently.
  FOREIGN KEY (shop_id, attempt_id, call_id, output_key)
    REFERENCES public.call_copilot_extraction_attempts(shop_id, id, call_id, output_key) ON DELETE CASCADE
);
CREATE INDEX call_copilot_extraction_outcomes_key_idx
  ON public.call_copilot_extraction_outcomes (shop_id, output_key, status, recorded_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['call_copilot_extraction_attempts', 'call_copilot_extraction_outcomes'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.call_copilot_append_only()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.call_copilot_append_only()', t || '_no_truncate', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END $$;
-- Readable by the service role like the other derived Call Copilot tables; written ONLY through the functions below.
GRANT SELECT ON public.call_copilot_extraction_attempts, public.call_copilot_extraction_outcomes TO service_role;

-- ---------------------------------------------------------------------------
-- Which evidence a preparation uses: the call's latest sealed revision, and only while it is still current.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.call_copilot_current_evidence(p_shop uuid, p_actor uuid, p_call uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE rev public.call_copilot_evidence_revisions; cur jsonb;
BEGIN
  IF NOT public.call_copilot_actor_ok(p_shop, p_actor) THEN
    RAISE EXCEPTION 'Evidence actor unavailable' USING ERRCODE = '42501';
  END IF;
  IF p_call IS NULL OR NOT EXISTS (SELECT 1 FROM public.call_copilot_calls c WHERE c.id = p_call AND c.shop_id = p_shop) THEN
    RETURN jsonb_build_object('outcome', 'unknown_call');
  END IF;
  SELECT * INTO rev FROM public.call_copilot_evidence_revisions r
   WHERE r.shop_id = p_shop AND r.call_id = p_call ORDER BY r.revision DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'no_evidence');
  END IF;
  cur := public.call_copilot_evidence_is_current(p_shop, rev.id);
  IF NOT coalesce((cur ->> 'current')::boolean, false) THEN
    RETURN jsonb_build_object('outcome', 'not_current', 'reason', coalesce(cur ->> 'reason', 'evidence_changed'), 'revision', rev.revision);
  END IF;
  RETURN jsonb_build_object('outcome', 'current', 'evidence_revision_id', rev.id, 'revision', rev.revision);
END $$;

-- ---------------------------------------------------------------------------
-- Claim: return the verified cached output, or refuse, or hand out ONE bounded attempt.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.call_copilot_claim_extraction(
  p_shop uuid, p_actor uuid, p_call uuid, p_revision uuid,
  p_extractor_id text, p_extractor_version text, p_schema_version integer, p_lease_seconds integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  cur jsonb; rev public.call_copilot_evidence_revisions; v_key text; v_now timestamptz; v_attempt uuid; v_tries integer;
  done public.call_copilot_extraction_outcomes; live public.call_copilot_extraction_attempts;
BEGIN
  IF NOT public.call_copilot_actor_ok(p_shop, p_actor) THEN
    RAISE EXCEPTION 'Extraction actor unavailable' USING ERRCODE = '42501';
  END IF;
  IF p_call IS NULL OR p_revision IS NULL
     OR p_extractor_id IS NULL OR p_extractor_id !~ '^[a-z][a-z0-9._-]{1,63}$'
     OR p_extractor_version IS NULL OR p_extractor_version !~ '^[A-Za-z0-9._-]{1,64}$'
     OR p_schema_version IS NULL OR p_schema_version < 1
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 300 THEN
    RAISE EXCEPTION 'Invalid extraction claim' USING ERRCODE = '22023';
  END IF;

  -- Every claim and finish for this call is serialised on the call row. It is the only lock taken here.
  PERFORM 1 FROM public.call_copilot_calls WHERE id = p_call AND shop_id = p_shop FOR UPDATE;
  -- The extractor receives transcript text: the same model_use gate as the transcript read, and current evidence only.
  PERFORM public.call_copilot_assert_capture(p_shop, p_call, 'model_use', NULL);
  cur := public.call_copilot_evidence_is_current(p_shop, p_revision);
  SELECT * INTO rev FROM public.call_copilot_evidence_revisions WHERE shop_id = p_shop AND id = p_revision AND call_id = p_call;
  IF NOT FOUND OR NOT coalesce((cur ->> 'current')::boolean, false) THEN
    IF coalesce(cur ->> 'reason', 'evidence_revision_unknown') IN ('evidence_changed', 'evidence_revision_unknown') THEN
      RAISE EXCEPTION 'Evidence revision is not current' USING ERRCODE = 'PT409', DETAIL = coalesce(cur ->> 'reason', 'evidence_revision_unknown');
    END IF;
    RAISE EXCEPTION 'Call Copilot capture is not permitted' USING ERRCODE = 'CC403', DETAIL = cur ->> 'reason';
  END IF;

  v_key := encode(sha256(convert_to(concat_ws('|', 'call_copilot_output.v1', p_shop::text, p_call::text, rev.evidence_digest,
    p_extractor_id, p_extractor_version, p_schema_version::text), 'UTF8')), 'hex');

  -- 1. A completed outcome IS the output for this identity. It is handed back only while its digest still verifies.
  SELECT o.* INTO done FROM public.call_copilot_extraction_outcomes o
   WHERE o.shop_id = p_shop AND o.output_key = v_key AND o.status = 'completed'
   ORDER BY o.recorded_at, o.attempt_id LIMIT 1;
  IF FOUND THEN
    IF done.output_digest IS DISTINCT FROM encode(sha256(convert_to(done.output::text, 'UTF8')), 'hex') THEN
      RETURN jsonb_build_object('outcome', 'cache_invalid', 'attempt_id', done.attempt_id);
    END IF;
    RETURN jsonb_build_object('outcome', 'cached', 'attempt_id', done.attempt_id, 'output', done.output);
  END IF;

  -- 2. An unknown outcome is terminal for this identity: the provider may already have processed the transcript.
  SELECT o.* INTO done FROM public.call_copilot_extraction_outcomes o
   WHERE o.shop_id = p_shop AND o.output_key = v_key AND o.status = 'unknown_outcome'
   ORDER BY o.recorded_at, o.attempt_id LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'unknown', 'attempt_id', done.attempt_id, 'failure_code', done.failure_code);
  END IF;

  -- 3. At most one attempt in flight. A lease that ran out cannot prove nothing was sent: it becomes unknown, never a retry.
  v_now := clock_timestamp();
  SELECT a.* INTO live FROM public.call_copilot_extraction_attempts a
   WHERE a.shop_id = p_shop AND a.output_key = v_key
     AND NOT EXISTS (SELECT 1 FROM public.call_copilot_extraction_outcomes o WHERE o.attempt_id = a.id)
   ORDER BY a.claimed_at, a.id LIMIT 1;
  IF FOUND THEN
    IF live.lease_expires_at > v_now THEN
      RETURN jsonb_build_object('outcome', 'in_progress', 'attempt_id', live.id, 'lease_expires_at', live.lease_expires_at);
    END IF;
    INSERT INTO public.call_copilot_extraction_outcomes (attempt_id, shop_id, call_id, output_key, status, failure_code)
    VALUES (live.id, p_shop, live.call_id, live.output_key, 'unknown_outcome', 'lease_expired');
    RETURN jsonb_build_object('outcome', 'unknown', 'attempt_id', live.id, 'failure_code', 'lease_expired');
  END IF;

  -- 4. Bounded: after three attempts that each ended with a known failure, a person decides. Nothing tries again.
  SELECT count(*) INTO v_tries FROM public.call_copilot_extraction_attempts a WHERE a.shop_id = p_shop AND a.output_key = v_key;
  IF v_tries >= 3 THEN
    RETURN jsonb_build_object('outcome', 'exhausted', 'attempts', v_tries);
  END IF;

  INSERT INTO public.call_copilot_extraction_attempts (shop_id, call_id, evidence_revision_id, output_key, extractor_id,
    extractor_version, schema_version, requested_by, claimed_at, lease_expires_at)
  VALUES (p_shop, p_call, p_revision, v_key, p_extractor_id, p_extractor_version, p_schema_version, p_actor, v_now,
    v_now + make_interval(secs => p_lease_seconds))
  RETURNING id INTO v_attempt;
  RETURN jsonb_build_object('outcome', 'claimed', 'attempt_id', v_attempt, 'lease_expires_at', v_now + make_interval(secs => p_lease_seconds));
END $$;

-- ---------------------------------------------------------------------------
-- Finish: record the attempt's outcome. The first outcome wins; the stored one is returned, verified.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.call_copilot_finish_extraction(
  p_shop uuid, p_actor uuid, p_attempt uuid, p_status text, p_failure_code text, p_output jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.call_copilot_extraction_attempts; o public.call_copilot_extraction_outcomes; v_inserted boolean;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('completed', 'failed_before_effect', 'unknown_outcome')
     OR (p_status = 'completed' AND (p_failure_code IS NOT NULL OR p_output IS NULL OR jsonb_typeof(p_output) <> 'object'
          OR jsonb_typeof(p_output -> 'proposals') IS DISTINCT FROM 'array' OR octet_length(p_output::text) > 1048576))
     OR (p_status <> 'completed' AND (p_output IS NOT NULL OR p_failure_code IS NULL OR p_failure_code !~ '^[a-z][a-z0-9_]{2,63}$')) THEN
    RAISE EXCEPTION 'Invalid extraction outcome' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO a FROM public.call_copilot_extraction_attempts WHERE shop_id = p_shop AND id = p_attempt;
  -- Only the member whose claim created the attempt can finish it. Membership was verified by that claim; it is not
  -- re-checked here so a provider result is never lost, and the recorder re-verifies everything before any proposal.
  IF NOT FOUND OR a.requested_by IS DISTINCT FROM p_actor THEN
    RAISE EXCEPTION 'Extraction attempt unavailable' USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.call_copilot_calls WHERE id = a.call_id AND shop_id = p_shop FOR UPDATE;
  INSERT INTO public.call_copilot_extraction_outcomes (attempt_id, shop_id, call_id, output_key, status, failure_code, output, output_digest)
  VALUES (a.id, p_shop, a.call_id, a.output_key, p_status, p_failure_code, p_output,
    CASE WHEN p_output IS NULL THEN NULL ELSE encode(sha256(convert_to(p_output::text, 'UTF8')), 'hex') END)
  ON CONFLICT (attempt_id) DO NOTHING;
  v_inserted := FOUND;

  SELECT * INTO o FROM public.call_copilot_extraction_outcomes WHERE attempt_id = a.id;
  IF o.status = 'completed' AND o.output_digest IS DISTINCT FROM encode(sha256(convert_to(o.output::text, 'UTF8')), 'hex') THEN
    RETURN jsonb_build_object('outcome', 'cache_invalid', 'attempt_id', a.id);
  END IF;
  RETURN jsonb_build_object('outcome', CASE WHEN v_inserted THEN 'recorded' ELSE 'already_recorded' END,
    'attempt_id', a.id, 'status', o.status, 'failure_code', o.failure_code, 'output', o.output);
END $$;

-- ---------------------------------------------------------------------------
-- Function ACLs: the service role only. No browser session can claim, finish or resolve evidence.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION
  public.call_copilot_current_evidence(uuid, uuid, uuid),
  public.call_copilot_claim_extraction(uuid, uuid, uuid, uuid, text, text, integer, integer),
  public.call_copilot_finish_extraction(uuid, uuid, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.call_copilot_current_evidence(uuid, uuid, uuid),
  public.call_copilot_claim_extraction(uuid, uuid, uuid, uuid, text, text, integer, integer),
  public.call_copilot_finish_extraction(uuid, uuid, uuid, text, text, jsonb)
  TO service_role;

COMMIT;
