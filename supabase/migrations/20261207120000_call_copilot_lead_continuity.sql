BEGIN;

-- Call Copilot -> lead -> draft quote / appointment continuity.
--
-- Before this migration a Call Copilot quote proposal could never name a lead: the planner had no lead reference to
-- give it and Call Copilot could not propose creating a lead at all, so every draft quote from a call was created
-- unlinked. This migration lets a reviewed call carry an EXPLICIT lead reference into the existing atomic
-- draft-quote path (create_agent_lead_quote) and into the booking executor's existing lead reuse, in exactly two ways
-- (the same for a quote proposal and an appointment proposal):
--
--   lead_id         an existing lead that trusted server code said this call is about. Recorded only when the lead
--                   is in this shop, belongs to the proposal's own customer and has no quote yet.
--   lead_action_id  the create_lead proposal staged FROM THE SAME extraction. The caller never supplies this id: it
--                   names the dependency by its position in the same record call and this function substitutes the
--                   dependency's own pending action id. The lineage is kept in depends_on_proposal_id.
--
-- Nothing is matched by name, phone, e-mail, latest lead or similarity. At approval (claim and pre-effect recheck) a
-- quote or appointment that names a lead is refused, writing nothing, unless that lead is saved, in this shop, for the
-- same customer (and, for a quote, still without another quote). A dependency that is waiting, dismissed, failed,
-- unconfirmed or gone fails closed, so an approved booking can never fall back to creating a second lead.
-- A Call Copilot create_lead is an ordinary APPROVAL REQUIRED create_lead for the proposal's own resolved customer.
--
-- Changed objects: one CHECK on call_copilot_proposals (adds 'create_lead'), one nullable column + FK + CHECK, one new
-- internal helper, and CREATE OR REPLACE of call_copilot_record_extraction, call_copilot_recheck and
-- call_copilot_review_freshness. Each replaced body is its previous body plus the marked "lead continuity" lines;
-- CREATE OR REPLACE keeps ownership and ACLs. control_claim is untouched.

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------
ALTER TABLE public.call_copilot_proposals DROP CONSTRAINT call_copilot_proposals_action_type_check;
ALTER TABLE public.call_copilot_proposals ADD CONSTRAINT call_copilot_proposals_action_type_check CHECK (action_type IN (
  'resolve_customer', 'update_customer', 'record_interaction', 'create_quote', 'book_appointment', 'send_sms', 'create_lead'));
-- A create_lead is only ever the 'lead' kind, and the 'lead' kind is only ever executable as a create_lead.
ALTER TABLE public.call_copilot_proposals ADD CONSTRAINT call_copilot_proposals_lead_action_check
  CHECK ((coalesce(action_type, '-') = 'create_lead') = (kind = 'lead' AND route = 'pending_action'));

-- The exact proposal a quote or appointment depends on (same shop; the recorder enforces same call, run and evidence revision).
ALTER TABLE public.call_copilot_proposals ADD COLUMN depends_on_proposal_id uuid;
ALTER TABLE public.call_copilot_proposals ADD CONSTRAINT call_copilot_proposals_depends_on_fk
  FOREIGN KEY (shop_id, depends_on_proposal_id) REFERENCES public.call_copilot_proposals(shop_id, id) ON DELETE CASCADE;
ALTER TABLE public.call_copilot_proposals ADD CONSTRAINT call_copilot_proposals_depends_on_check
  CHECK (depends_on_proposal_id IS NULL OR (kind IN ('quote_draft', 'appointment_draft') AND depends_on_proposal_id <> id));

-- ---------------------------------------------------------------------------
-- Lead state for a quote or appointment proposal that names a lead. NULL when the proposal names none (unchanged behaviour) or when
-- the named lead is usable; otherwise a stable denial. Read-only. Shared by the claim recheck, the pre-effect recheck
-- (through call_copilot_recheck) and the review freshness, so the three cannot disagree.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.call_copilot_lead_dependency(p_shop uuid, p_proposal uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE prop public.call_copilot_proposals; dep public.call_copilot_proposals; la public.pending_actions;
  l public.leads; v_lead uuid; v_own uuid;
BEGIN
  SELECT * INTO prop FROM public.call_copilot_proposals WHERE shop_id = p_shop AND id = p_proposal;
  IF NOT FOUND THEN RETURN 'call_proposal_unknown'; END IF;
  IF prop.action_type IS NULL OR prop.action_type NOT IN ('create_quote', 'book_appointment') THEN RETURN NULL; END IF;
  IF prop.staged_payload ? 'lead_action_id' THEN
    -- Only through the exact dependency recorded with this proposal, never through any other create_lead.
    SELECT * INTO dep FROM public.call_copilot_proposals WHERE shop_id = p_shop AND id = prop.depends_on_proposal_id;
    IF NOT FOUND OR dep.call_id <> prop.call_id OR dep.evidence_revision_id <> prop.evidence_revision_id
       OR dep.action_type IS DISTINCT FROM 'create_lead' OR dep.pending_action_id IS NULL
       OR dep.pending_action_id::text IS DISTINCT FROM prop.staged_payload ->> 'lead_action_id' THEN
      RETURN 'call_lead_unavailable';
    END IF;
    SELECT * INTO la FROM public.pending_actions WHERE shop_id = p_shop AND id = dep.pending_action_id;
    IF NOT FOUND OR la.action_type::text <> 'create_lead' THEN RETURN 'call_lead_unavailable'; END IF;
    IF la.status::text IN ('pending', 'edit_requested') THEN RETURN 'call_lead_pending'; END IF;
    IF la.status::text <> 'approved' THEN RETURN 'call_lead_unavailable'; END IF;      -- dismissed
    IF la.result_id IS NULL THEN RETURN 'call_lead_unconfirmed'; END IF;               -- approved, outcome unknown
    v_lead := la.result_id;
  ELSIF prop.staged_payload ? 'lead_id' THEN
    IF jsonb_typeof(prop.staged_payload -> 'lead_id') IS DISTINCT FROM 'string'
       OR (prop.staged_payload ->> 'lead_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN 'call_lead_unavailable';
    END IF;
    v_lead := (prop.staged_payload ->> 'lead_id')::uuid;
  ELSE
    RETURN NULL;
  END IF;
  SELECT * INTO l FROM public.leads WHERE shop_id = p_shop AND id = v_lead;
  IF NOT FOUND OR l.customer_id IS NULL OR l.customer_id IS DISTINCT FROM prop.customer_id THEN
    RETURN 'call_lead_unavailable';
  END IF;
  -- An appointment books the named lead whatever quote it has (normally the draft from this same call).
  IF prop.action_type = 'create_quote' AND l.quote_id IS NOT NULL THEN
    -- Only this very approval's own draft may already be on the lead (a replay); any other quote wins.
    SELECT result_id INTO v_own FROM public.pending_actions WHERE shop_id = p_shop AND id = prop.pending_action_id;
    IF v_own IS DISTINCT FROM l.quote_id THEN RETURN 'call_lead_quoted'; END IF;
  END IF;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- Extraction recorder: previous body (20261120140000) plus the marked lead continuity lines.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.call_copilot_record_extraction(
  p_shop uuid, p_actor uuid, p_call uuid, p_revision uuid, p_run jsonb, p_proposals jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  cur jsonb; rev public.call_copilot_evidence_revisions; run_row public.call_copilot_extraction_runs;
  v_run_key text; v_status text; v_def_agent uuid; v_def_rev integer; p jsonb;
  v_fields jsonb; v_route text; v_atype text; v_payload jsonb; v_reason text; v_cust uuid; v_binding jsonb;
  v_key text; v_cmd uuid; v_prop_id uuid; v_conf text; v_existing uuid; v_ids jsonb := '[]'::jsonb; v_count integer := 0;
  v_vehicle uuid; v_skipped integer := 0; v_bind text[]; v_pos integer := 0;
  -- lead continuity
  e record; v_ord integer; v_seen jsonb := '[]'::jsonb; v_dep_pos integer; v_dep uuid; dep public.call_copilot_proposals;
BEGIN
  IF NOT public.call_copilot_actor_ok(p_shop, p_actor) THEN
    RAISE EXCEPTION 'Extraction actor unavailable' USING ERRCODE = '42501';
  END IF;
  IF p_run IS NULL OR jsonb_typeof(p_run) <> 'object' OR p_proposals IS NULL OR jsonb_typeof(p_proposals) <> 'array'
     OR jsonb_array_length(p_proposals) > 100 THEN
    RAISE EXCEPTION 'Invalid extraction record' USING ERRCODE = '22023';
  END IF;
  v_status := p_run ->> 'status';
  IF v_status NOT IN ('completed', 'unknown_outcome', 'failed_before_effect')
     OR (v_status <> 'completed' AND jsonb_array_length(p_proposals) > 0) THEN
    RAISE EXCEPTION 'Invalid extraction status' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.shops WHERE id = p_shop FOR UPDATE;
  PERFORM 1 FROM public.call_copilot_calls WHERE id = p_call AND shop_id = p_shop FOR UPDATE;
  PERFORM public.call_copilot_assert_capture(p_shop, p_call, 'extraction', NULL);
  cur := public.call_copilot_evidence_is_current(p_shop, p_revision);
  SELECT * INTO rev FROM public.call_copilot_evidence_revisions WHERE shop_id = p_shop AND id = p_revision AND call_id = p_call;
  IF NOT FOUND OR NOT (cur ->> 'current')::boolean THEN
    IF coalesce(cur ->> 'reason', 'evidence_revision_unknown') IN ('evidence_changed', 'evidence_revision_unknown') THEN
      RAISE EXCEPTION 'Evidence revision is not current' USING ERRCODE = 'PT409', DETAIL = coalesce(cur ->> 'reason', 'evidence_revision_unknown');
    END IF;
    RAISE EXCEPTION 'Call Copilot capture is not permitted' USING ERRCODE = 'CC403', DETAIL = cur ->> 'reason';
  END IF;

  v_def_agent := nullif(p_run ->> 'definition_agent_id', '')::uuid;
  v_def_rev := nullif(p_run ->> 'definition_revision', '')::integer;
  IF (v_def_agent IS NULL) <> (v_def_rev IS NULL) THEN RAISE EXCEPTION 'Invalid definition binding' USING ERRCODE = '22023'; END IF;
  IF v_def_agent IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.agent_definition_state d
     WHERE d.shop_id = p_shop AND d.agent_id = v_def_agent AND d.lifecycle = 'active' AND d.active_revision = v_def_rev) THEN
    RAISE EXCEPTION 'Agent definition revision is not active' USING ERRCODE = 'PT409', DETAIL = 'call_definition_inactive';
  END IF;

  -- Run identity = EVERYTHING that decides what a run may produce and who it is bound to: the exact evidence, the
  -- extractor identity and schema, the CRM facts it was planned against, the requesting member (authority) and the
  -- exact agent definition binding. Changing any of them is a NEW run; an identical request is a replay.
  v_run_key := encode(sha256(convert_to(
    'v2|' || rev.evidence_digest || '|' || (p_run ->> 'extractor_id') || '|' || (p_run ->> 'extractor_version')
    || '|' || (p_run ->> 'schema_version') || '|' || (p_run ->> 'crm_context_digest')
    || '|' || p_actor::text || '|' || coalesce(v_def_agent::text, '-') || '|' || coalesce(v_def_rev::text, '-'), 'UTF8')), 'hex');

  IF v_status IN ('completed', 'unknown_outcome') THEN
    SELECT * INTO run_row FROM public.call_copilot_extraction_runs
     WHERE shop_id = p_shop AND call_id = p_call AND run_key = v_run_key AND status IN ('completed', 'unknown_outcome');
    IF FOUND THEN
      RETURN jsonb_build_object('outcome', 'replayed', 'run_id', run_row.id, 'status', run_row.status,
        'proposal_ids', coalesce((SELECT jsonb_agg(rp.proposal_id ORDER BY rp.position) FROM public.call_copilot_run_proposals rp
                                   WHERE rp.shop_id = p_shop AND rp.run_id = run_row.id), '[]'::jsonb));
    END IF;
  END IF;

  INSERT INTO public.call_copilot_extraction_runs (
    shop_id, call_id, evidence_revision_id, run_key, extractor_id, extractor_version, schema_version, crm_context_digest,
    status, failure_code, refused_count, proposal_count, definition_agent_id, definition_revision, requested_by)
  VALUES (p_shop, p_call, p_revision, v_run_key, p_run ->> 'extractor_id', p_run ->> 'extractor_version',
    (p_run ->> 'schema_version')::integer, p_run ->> 'crm_context_digest', v_status, nullif(p_run ->> 'failure_code', ''),
    coalesce((p_run ->> 'refused_count')::integer, 0), jsonb_array_length(p_proposals), v_def_agent, v_def_rev, p_actor)
  RETURNING * INTO run_row;

  FOR e IN SELECT x.value AS p, (x.ordinality - 1)::integer AS ord FROM jsonb_array_elements(p_proposals) WITH ORDINALITY x LOOP
    p := e.p; v_ord := e.ord;                                                                          -- lead continuity
    IF jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'Invalid proposal' USING ERRCODE = '22023'; END IF;
    v_fields := public.call_copilot_resolve_fields(p_shop, p_call, p -> 'fields');
    v_route := p ->> 'route';
    v_atype := nullif(p ->> 'action_type', '');
    v_payload := p -> 'payload';
    v_reason := nullif(p ->> 'review_reason', '');
    v_cust := nullif(p ->> 'customer_id', '')::uuid;
    v_vehicle := nullif(p ->> 'vehicle_id', '')::uuid;
    v_conf := p ->> 'confidence';
    IF coalesce(p ->> 'kind', '') NOT IN ('customer', 'vehicle', 'service_request', 'timing', 'lead', 'quote_draft',
         'appointment_draft', 'followup_task', 'message_draft', 'memory_candidate')
       OR v_route NOT IN ('pending_action', 'review_only') OR v_conf NOT IN ('low', 'medium', 'high')
       OR (v_route = 'pending_action' AND (v_atype IS NULL OR v_payload IS NULL OR jsonb_typeof(v_payload) <> 'object'
            OR v_atype NOT IN ('resolve_customer', 'update_customer', 'record_interaction', 'create_quote', 'book_appointment', 'send_sms',
                               'create_lead')))                                                    -- lead continuity
       OR (v_route = 'review_only' AND (v_reason IS NULL OR v_atype IS NOT NULL OR v_payload IS NOT NULL)) THEN
      RAISE EXCEPTION 'Invalid proposal shape' USING ERRCODE = '22023';
    END IF;
    IF p ->> 'kind' = 'memory_candidate' AND v_route <> 'review_only' THEN
      RAISE EXCEPTION 'Customer memory is review-only' USING ERRCODE = '22023';
    END IF;
    IF v_payload IS NOT NULL AND public.call_copilot_has_card_number(v_payload::text) THEN
      RAISE EXCEPTION 'Payment-card data cannot be proposed' USING ERRCODE = '22023';
    END IF;
    -- The database reads the CRM row itself; a forged or cross-shop id fails here.
    v_binding := NULL;
    IF p -> 'bind' IS NOT NULL AND jsonb_typeof(p -> 'bind') <> 'array' THEN RAISE EXCEPTION 'Invalid binding' USING ERRCODE = '22023'; END IF;
    v_bind := ARRAY(SELECT jsonb_array_elements_text(coalesce(p -> 'bind', '[]'::jsonb)));
    IF EXISTS (SELECT 1 FROM unnest(v_bind) b WHERE b NOT IN ('name', 'phone', 'email')) THEN RAISE EXCEPTION 'Invalid binding' USING ERRCODE = '22023'; END IF;
    IF v_cust IS NOT NULL THEN
      v_binding := public.call_copilot_customer_binding(p_shop, v_cust, v_bind);
      IF v_binding IS NULL THEN RAISE EXCEPTION 'Customer unavailable' USING ERRCODE = '42501'; END IF;
    END IF;
    IF v_vehicle IS NOT NULL AND (v_cust IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.vehicles WHERE shop_id = p_shop AND customer_id = v_cust AND id = v_vehicle)) THEN
      RAISE EXCEPTION 'Vehicle unavailable' USING ERRCODE = '42501';
    END IF;

    -- lead continuity -------------------------------------------------------------------------------------------
    -- A create_lead is the 'lead' kind, for the proposal's own resolved customer, with exactly that customer's name
    -- and canonical phone (both bound, so a later identity change stales it), as a new lead.
    IF (coalesce(v_atype, '-') = 'create_lead') <> (coalesce(p ->> 'kind', '-') = 'lead' AND v_route = 'pending_action') THEN
      RAISE EXCEPTION 'Invalid proposal shape' USING ERRCODE = '22023';
    END IF;
    IF v_atype = 'create_lead' AND (
         v_cust IS NULL OR NOT ('name' = ANY (v_bind) AND 'phone' = ANY (v_bind))
         OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_payload) k WHERE k NOT IN ('customer_name', 'phone', 'car_info', 'pin_notes', 'status'))
         OR v_payload ->> 'status' IS DISTINCT FROM 'new'
         OR v_payload ->> 'customer_name' IS DISTINCT FROM v_binding ->> 'name'
         OR v_payload ->> 'phone' IS DISTINCT FROM v_binding ->> 'phone') THEN
      RAISE EXCEPTION 'Invalid lead proposal' USING ERRCODE = '22023';
    END IF;
    -- A lead reference is never accepted from the caller in a form that could point anywhere: lead_action_id is
    -- substituted below from the declared dependency only, and lead_id must be this customer's unquoted lead.
    v_dep := NULL; v_dep_pos := NULL;
    IF p ? 'depends_on' THEN
      IF jsonb_typeof(p -> 'depends_on') <> 'number' OR (p ->> 'depends_on') !~ '^[0-9]+$' THEN
        RAISE EXCEPTION 'Invalid dependency' USING ERRCODE = '22023';
      END IF;
      v_dep_pos := (p ->> 'depends_on')::integer;
      IF v_dep_pos >= v_ord OR v_cust IS NULL
         OR NOT ((p ->> 'kind' = 'quote_draft' AND v_atype IS NOT DISTINCT FROM 'create_quote')
              OR (p ->> 'kind' = 'appointment_draft' AND v_atype IS NOT DISTINCT FROM 'book_appointment')) THEN
        RAISE EXCEPTION 'Invalid dependency' USING ERRCODE = '22023';
      END IF;
    END IF;
    IF v_payload IS NOT NULL AND (v_payload ? 'lead_action_id' OR (v_payload ? 'lead_id' AND v_dep_pos IS NOT NULL)) THEN
      RAISE EXCEPTION 'Invalid lead reference' USING ERRCODE = '22023';
    END IF;
    IF v_payload IS NOT NULL AND v_payload ? 'lead_id' THEN
      IF v_atype IS NULL OR v_atype NOT IN ('create_quote', 'book_appointment') OR v_cust IS NULL
         OR jsonb_typeof(v_payload -> 'lead_id') <> 'string'
         OR (v_payload ->> 'lead_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'Invalid lead reference' USING ERRCODE = '22023';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.leads l WHERE l.shop_id = p_shop AND l.id = (v_payload ->> 'lead_id')::uuid
                       AND l.customer_id = v_cust AND (l.quote_id IS NULL OR v_atype = 'book_appointment')) THEN
        RAISE EXCEPTION 'Lead unavailable' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF v_dep_pos IS NOT NULL THEN
      v_dep := (v_seen ->> v_dep_pos)::uuid;
      SELECT * INTO dep FROM public.call_copilot_proposals WHERE shop_id = p_shop AND id = v_dep;
      IF NOT FOUND OR dep.kind <> 'lead' OR dep.call_id <> p_call OR dep.evidence_revision_id <> p_revision THEN
        RAISE EXCEPTION 'Invalid dependency' USING ERRCODE = '22023';
      END IF;
      IF dep.route = 'pending_action' AND dep.action_type = 'create_lead' AND dep.customer_id = v_cust THEN
        v_payload := v_payload || jsonb_build_object('lead_action_id', dep.pending_action_id);
      ELSE
        -- The lead it needs cannot be created from this call (for example the policy kept it review-only): the quote or
        -- appointment is not staged at all, so it can never become an unlinked draft or a booking with a second lead.
        v_route := 'review_only'; v_atype := NULL; v_payload := NULL; v_reason := 'lead_dependency_unavailable';
      END IF;
    END IF;
    -- -----------------------------------------------------------------------------------------------------------

    -- Proposal identity = the staged content AND everything that gives it authority or a subject: confidence, the
    -- ambiguity it carries, the customer / vehicle it is about, the CRM identity snapshot the database just read,
    -- the exact definition binding and the requesting member. Identical words about a DIFFERENT known customer,
    -- under a different definition, or from a different requester are therefore a different proposal and can never
    -- be answered with (or staged as) the old one.
    v_key := encode(sha256(convert_to(
      'v2|' || (p ->> 'kind') || '|' || v_route || '|' || coalesce(v_atype, '-') || '|' || coalesce(v_payload::text, '-')
      || '|' || v_fields::text || '|' || coalesce(v_reason, '-') || '|' || v_conf || '|' || coalesce((p -> 'ambiguity')::text, '-')
      || '|' || coalesce(v_cust::text, '-') || '|' || coalesce(v_vehicle::text, '-') || '|' || coalesce(v_binding::text, '-')
      || '|' || coalesce(v_def_agent::text, '-') || '|' || coalesce(v_def_rev::text, '-') || '|' || p_actor::text
      || CASE WHEN v_dep IS NULL THEN '' ELSE '|dep:' || v_dep::text END, 'UTF8')), 'hex');        -- lead continuity
    SELECT id INTO v_existing FROM public.call_copilot_proposals
     WHERE shop_id = p_shop AND evidence_revision_id = p_revision AND proposal_key = v_key;
    IF FOUND THEN
      -- Same evidence, same subject, same authority: the existing proposal IS this proposal. The run still lists it,
      -- so the answer (now and on every replay) names every relevant proposal id.
      IF NOT v_ids @> jsonb_build_array(v_existing) THEN
        v_ids := v_ids || to_jsonb(v_existing);
        INSERT INTO public.call_copilot_run_proposals (shop_id, run_id, position, proposal_id) VALUES (p_shop, run_row.id, v_pos, v_existing);
        v_pos := v_pos + 1;
      END IF;
      v_seen := v_seen || to_jsonb(v_existing);                                                      -- lead continuity
      v_skipped := v_skipped + 1; CONTINUE;
    END IF;

    v_cmd := NULL;
    IF v_route = 'pending_action' THEN
      -- Stable command id: the same content on the same evidence always maps to the same action.
      v_cmd := encode(substring(sha256(convert_to(p_shop::text || '|' || p_call::text || '|' || p_revision::text || '|' || v_key, 'UTF8')) from 1 for 16), 'hex')::uuid;
      BEGIN
        INSERT INTO public.pending_actions (id, shop_id, requested_by, action_type, payload)
        VALUES (v_cmd, p_shop, p_actor, v_atype::public.pending_action_type, v_payload);
      EXCEPTION WHEN insufficient_privilege THEN
        -- The active Control Center policy does not permit executable staging for this action:
        -- keep it as a private, review-only suggestion. Nothing is queued.
        v_route := 'review_only'; v_atype := NULL; v_payload := NULL; v_cmd := NULL; v_reason := 'policy_does_not_permit_staging';
      END;
    END IF;

    INSERT INTO public.call_copilot_proposals (
      shop_id, call_id, run_id, evidence_revision_id, kind, proposal_key, route, action_type, pending_action_id,
      staged_payload, review_reason, confidence, fields, ambiguity, crm_binding, customer_id,
      definition_agent_id, definition_revision, created_by, depends_on_proposal_id)                   -- lead continuity
    VALUES (p_shop, p_call, run_row.id, p_revision, p ->> 'kind', v_key, v_route, v_atype, v_cmd,
      v_payload, v_reason, v_conf, v_fields, p -> 'ambiguity', v_binding, v_cust, v_def_agent, v_def_rev, p_actor, v_dep)
    RETURNING id INTO v_prop_id;
    v_ids := v_ids || to_jsonb(v_prop_id);
    v_seen := v_seen || to_jsonb(v_prop_id);                                                          -- lead continuity
    INSERT INTO public.call_copilot_run_proposals (shop_id, run_id, position, proposal_id) VALUES (p_shop, run_row.id, v_pos, v_prop_id);
    v_pos := v_pos + 1; v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object('outcome', 'recorded', 'run_id', run_row.id, 'status', v_status,
    'proposal_ids', v_ids, 'created', v_count, 'deduplicated', v_skipped);
END $$;

-- ---------------------------------------------------------------------------
-- Shared recheck: previous body (20261120140000) plus one marked lead continuity line.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.call_copilot_recheck(p_shop uuid, p_proposal uuid, p_payload jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE prop public.call_copilot_proposals; cur jsonb; now_binding jsonb;
BEGIN
  SELECT * INTO prop FROM public.call_copilot_proposals WHERE shop_id = p_shop AND id = p_proposal;
  IF NOT FOUND THEN RETURN 'call_proposal_unknown'; END IF;
  -- Serialise against event / segment writers for this call. For record commands the effect is applied inside the claim
  -- transaction, so consent cannot change between this check and the write. Lock order is shop -> call everywhere (the
  -- claim already holds the shop lock).
  PERFORM 1 FROM public.call_copilot_calls WHERE id = prop.call_id AND shop_id = p_shop FOR SHARE;

  -- An edit of any operative field invalidates the proof. System annotations written by the executor
  -- (availability summary, conflict override, post-effect reconciliation notes) are not operative.
  IF (p_payload - ARRAY['availability', 'conflict_override', 'calendar_sync', 'reconciliation', 'reconciliation_quote'])
       IS DISTINCT FROM prop.staged_payload THEN
    RETURN 'call_proposal_edited';
  END IF;
  IF NOT public.call_copilot_actor_ok(p_shop, prop.created_by) THEN RETURN 'call_requester_revoked'; END IF;
  -- A proposed appointment time that has passed can never be booked from a stale proposal.
  IF prop.action_type = 'book_appointment' AND (
       prop.staged_payload ->> 'iso_start_time' IS NULL OR (prop.staged_payload ->> 'iso_start_time')::timestamptz <= clock_timestamp()) THEN
    RETURN 'call_proposal_expired';
  END IF;
  BEGIN
    PERFORM public.call_copilot_assert_capture(p_shop, prop.call_id, 'crm_mutation', NULL);
  EXCEPTION WHEN OTHERS THEN
    RETURN 'call_consent_unavailable';
  END;
  cur := public.call_copilot_evidence_is_current(p_shop, prop.evidence_revision_id);
  IF NOT coalesce((cur ->> 'current')::boolean, false) THEN RETURN 'call_evidence_changed'; END IF;
  IF prop.definition_agent_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.agent_definition_state d
     WHERE d.shop_id = p_shop AND d.agent_id = prop.definition_agent_id AND d.lifecycle = 'active'
       AND d.active_revision = prop.definition_revision) THEN
    RETURN 'call_definition_inactive';
  END IF;
  IF prop.crm_binding IS NOT NULL THEN
    now_binding := public.call_copilot_customer_binding(p_shop, prop.customer_id,
      ARRAY(SELECT k FROM jsonb_object_keys(prop.crm_binding) k WHERE k <> 'customer_id'));
    IF now_binding IS DISTINCT FROM prop.crm_binding THEN RETURN 'call_crm_state_changed'; END IF;
  END IF;
  RETURN public.call_copilot_lead_dependency(p_shop, prop.id);                                      -- lead continuity
END $$;

-- ---------------------------------------------------------------------------
-- Review freshness: previous body (20261120160000) plus one marked lead continuity line, so the review shows the
-- same denial the claim would give.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.call_copilot_review_freshness(
  p_shop uuid, p_proposal uuid, p_payload jsonb, p_consent_ok boolean DEFAULT NULL, p_evidence_current boolean DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE prop public.call_copilot_proposals; cur jsonb; now_binding jsonb; v_consent boolean; v_current boolean;
BEGIN
  SELECT * INTO prop FROM public.call_copilot_proposals WHERE shop_id = p_shop AND id = p_proposal;
  IF NOT FOUND THEN RETURN 'call_proposal_unknown'; END IF;
  IF prop.route = 'pending_action' AND
     (p_payload - ARRAY['availability', 'conflict_override', 'calendar_sync', 'reconciliation', 'reconciliation_quote'])
       IS DISTINCT FROM prop.staged_payload THEN
    RETURN 'call_proposal_edited';
  END IF;
  IF NOT public.call_copilot_actor_ok(p_shop, prop.created_by) THEN RETURN 'call_requester_revoked'; END IF;
  IF prop.action_type = 'book_appointment' AND (
       prop.staged_payload ->> 'iso_start_time' IS NULL OR (prop.staged_payload ->> 'iso_start_time')::timestamptz <= clock_timestamp()) THEN
    RETURN 'call_proposal_expired';
  END IF;
  -- The detail reader asks the two expensive questions ONCE per call and passes the answers in; a standalone caller
  -- (the parity tests) lets them be computed here.
  v_consent := p_consent_ok;
  IF v_consent IS NULL THEN
    BEGIN
      PERFORM public.call_copilot_assert_capture(p_shop, prop.call_id, 'crm_mutation', NULL);
      v_consent := true;
    EXCEPTION WHEN OTHERS THEN
      v_consent := false;
    END;
  END IF;
  IF NOT v_consent THEN RETURN 'call_consent_unavailable'; END IF;
  v_current := p_evidence_current;
  IF v_current IS NULL THEN
    cur := public.call_copilot_evidence_is_current(p_shop, prop.evidence_revision_id);
    v_current := coalesce((cur ->> 'current')::boolean, false);
  END IF;
  IF NOT v_current THEN RETURN 'call_evidence_changed'; END IF;
  IF prop.definition_agent_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.agent_definition_state d
     WHERE d.shop_id = p_shop AND d.agent_id = prop.definition_agent_id AND d.lifecycle = 'active'
       AND d.active_revision = prop.definition_revision) THEN
    RETURN 'call_definition_inactive';
  END IF;
  IF prop.crm_binding IS NOT NULL THEN
    now_binding := public.call_copilot_customer_binding(p_shop, prop.customer_id,
      ARRAY(SELECT k FROM jsonb_object_keys(prop.crm_binding) k WHERE k <> 'customer_id'));
    IF now_binding IS DISTINCT FROM prop.crm_binding THEN RETURN 'call_crm_state_changed'; END IF;
  END IF;
  -- lead continuity: a dependency that is merely waiting is shown as "approve the lead first" by the review model
  -- (it is not stale); every other lead denial is stale.
  RETURN nullif(public.call_copilot_lead_dependency(p_shop, prop.id), 'call_lead_pending');
END $$;

-- Internal helper: callable by no API role (it runs inside the SECURITY DEFINER rechecks and readers).
REVOKE ALL ON FUNCTION public.call_copilot_lead_dependency(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
