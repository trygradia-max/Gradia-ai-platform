BEGIN;
-- One platform (2026-12-22).
-- 1. An owner can let a manager approve quotes and booking changes, each with its own grant, on top of
--    messages. Off until the owner turns it on. Same single claim, same review binding, same audit.
--    Customer edits, leads, notes, identity and every setting stay with the owner.
-- 2. One review list for a manager, holding exactly what they may decide.
-- 3. A shop's hosted lead page can read the shop's name and menu names, nothing else.

DO $$
DECLARE target text;
BEGIN
 FOREACH target IN ARRAY ARRAY['shop_memberships','shop_invitations'] LOOP
  EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',target,target||'_capabilities_known');
  EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (capabilities <@ ARRAY[''crm.read'',''notes.write'',''jobs.progress'',''assignments.manage'',''delivery.reconcile'',''approvals.messages'',''leads.qualify'',''baseline.draft'',''approvals.quotes'',''approvals.bookings'']::text[])',target,target||'_capabilities_known');
  EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (NOT (capabilities && ARRAY[''approvals.quotes'',''approvals.bookings'']::text[]) OR ''crm.read''=ANY(capabilities))',target,target||'_work_approval_needs_read');
 END LOOP;
END $$;

-- The grant that covers one kind of action. NULL: only the owner may decide it.
CREATE FUNCTION public.manager_approval_grant(p_type text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT CASE
  WHEN p_type IN ('send_sms','send_email') THEN 'approvals.messages'
  WHEN p_type='create_quote' THEN 'approvals.quotes'
  WHEN p_type IN ('book_appointment','reschedule_appointment','cancel_appointment') THEN 'approvals.bookings'
 END
$$;

-- Who the signed-in caller is for approvals in this shop, and which grants they hold. No row: nobody.
CREATE FUNCTION public.approval_viewer(p_shop uuid) RETURNS TABLE(viewer_role text,grants text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT m.role,CASE WHEN m.role='owner' THEN ARRAY['approvals.messages','approvals.quotes','approvals.bookings']::text[] ELSE m.capabilities END
 FROM public.shop_memberships m JOIN public.shops s ON s.id=m.shop_id
 WHERE m.shop_id=p_shop AND m.user_id=auth.uid() AND m.active
 AND ((m.role='owner' AND s.owner_id=m.user_id)
  OR (m.role='manager' AND 'crm.read'=ANY(m.capabilities)
   AND m.capabilities && ARRAY['approvals.messages','approvals.quotes','approvals.bookings']::text[]));
$$;

CREATE OR REPLACE FUNCTION public.control_claim(p_shop uuid,p_action uuid,p_actor uuid,p_context text,p_expected text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE shop public.shops; action public.pending_actions; revision integer; definition jsonb; location uuid;
 record_id uuid; effective text:='approval'; reason text; allowed boolean:=false; actor_role text; ceiling text;
 modes text[]:=ARRAY['off','read','suggest','approval','autonomous']; call_reason text; grants text[]:='{}'; may boolean:=true;
BEGIN
 IF p_context NOT IN ('hitl','automatic') OR p_context IS NULL THEN RETURN jsonb_build_object('denied','invalid_context'); END IF;
 SELECT * INTO shop FROM public.shops WHERE id=p_shop FOR UPDATE;
 IF shop.id IS NULL OR p_actor IS NULL THEN RETURN jsonb_build_object('denied','actor_not_authorized'); END IF;
 IF p_actor=shop.owner_id
  AND EXISTS(SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=p_actor AND active AND role='owner')
  AND (auth.role() IS NOT DISTINCT FROM 'service_role' OR (auth.uid() IS NOT DISTINCT FROM p_actor AND p_context='hitl')) THEN
  actor_role:='owner';
 -- A manager is authorized only by their own live session and both explicit grants.
 -- A service caller can never act as a manager, and a manager is never automatic.
 ELSIF p_expected IS NOT NULL AND auth.role() IS DISTINCT FROM 'service_role' AND auth.uid() IS NOT DISTINCT FROM p_actor AND p_context='hitl'
  AND EXISTS(SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=p_actor AND active AND role='manager'
   AND capabilities @> ARRAY['crm.read']::text[]
   AND capabilities && ARRAY['approvals.messages','approvals.quotes','approvals.bookings']::text[]) THEN
  actor_role:='manager';
  SELECT capabilities INTO grants FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=p_actor AND active AND role='manager';
 ELSE
  RETURN jsonb_build_object('denied','actor_not_authorized');
 END IF;
 SELECT id INTO location FROM public.shop_locations WHERE shop_id=p_shop;
 IF location IS NULL THEN RETURN jsonb_build_object('denied','location_unavailable'); END IF;
 SELECT * INTO action FROM public.pending_actions WHERE id=p_action AND shop_id=p_shop FOR UPDATE;
 IF action.id IS NULL THEN RETURN jsonb_build_object('already_decided',true); END IF;
 IF action.status::text NOT IN ('pending','edit_requested') THEN RETURN jsonb_build_object('already_decided',true); END IF;
 -- The exact kind of action must be one the owner handed over. Everything else stays with the owner.
 IF actor_role='manager' THEN may:=coalesce(public.manager_approval_grant(action.action_type::text)=ANY(grants),false); END IF;
 -- A delegated approval is bound to the exact message reviewed. An owner edit in
 -- progress, or any change since the review, requires a fresh review. Actions a
 -- manager can never approve skip this and reach the audited refusal below.
 IF may
  AND ((actor_role='manager' AND action.status::text<>'pending')
   OR (p_expected IS NOT NULL AND p_expected IS DISTINCT FROM public.control_review_hash(action.payload))) THEN
  RETURN jsonb_build_object('denied','review_changed');
 END IF;
 -- Token permission is required again at approval, including old queued MCP work.
 IF action.payload->>'source'='mcp' AND NOT EXISTS(SELECT 1 FROM public.mcp_tokens
  WHERE id=(action.payload->>'mcp_token_id')::uuid AND shop_id=p_shop AND revoked_at IS NULL
  AND public.mcp_proposal_capability(action.action_type::text)=ANY(capabilities) FOR SHARE) THEN
  RETURN jsonb_build_object('denied','mcp_capability_unavailable');
 END IF;
 -- Call Copilot proposals only: re-verify consent, evidence revision, payload, requester, agent definition
 -- and CRM identity at the moment of approval. NULL for every other action (unchanged path).
 call_reason:=public.call_copilot_claim_recheck(p_shop,p_action,action.payload,p_context);
 SELECT a.revision,h.definition INTO revision,definition FROM public.control_policy_active a
 JOIN public.control_policy_history h ON h.shop_id=a.shop_id AND h.revision=a.revision WHERE a.shop_id=p_shop;
 IF revision IS NOT NULL THEN effective:=public.control_pending_mode(definition,action.action_type::text); END IF;
 -- The activated policy's manager ceiling can only tighten a delegated approval.
 IF actor_role='manager' AND revision IS NOT NULL THEN
  ceiling:=definition->'roleCeilings'->>'manager';
  IF ceiling IS NOT NULL THEN effective:=coalesce(modes[least(array_position(modes,effective),array_position(modes,ceiling))],'off'); END IF;
 END IF;
 -- Unknown actions fail closed even before activation.
 IF action.action_type::text NOT IN ('create_lead','add_note','send_sms','send_email','book_appointment','reschedule_appointment','cancel_appointment','create_quote','update_customer','resolve_customer','record_interaction') THEN effective:='off'; END IF;
 reason:=CASE
  WHEN call_reason IS NOT NULL THEN call_reason
  WHEN NOT may THEN 'owner_approval_required'
  WHEN effective IN ('off','read','suggest') THEN 'execution_not_permitted'
  WHEN p_context='automatic' AND revision IS NULL THEN 'explicit_activation_required'
  WHEN p_context='automatic' AND effective<>'autonomous' THEN 'human_approval_required'
  WHEN p_context='automatic' AND (shop.plan::text IS DISTINCT FROM 'active' OR shop.voice_addon IS DISTINCT FROM true) THEN 'autonomy_entitlement_required'
  ELSE 'current_policy_authorized' END;
 allowed:=reason='current_policy_authorized';
 INSERT INTO public.control_execution_decisions(shop_id,action_id,actor_id,actor_role,location_id,action_type,policy_revision,staged_revision,payload_hash,context,mode,allowed,reason)
 VALUES(p_shop,p_action,p_actor,actor_role,location,action.action_type::text,revision,action.control_staged_revision,encode(sha256(convert_to(jsonb_build_object('shop',p_shop,'location',location,'action',p_action,'type',action.action_type,'payload',action.payload)::text,'UTF8')),'hex'),p_context,effective,allowed,reason);
 IF NOT allowed THEN RETURN jsonb_build_object('denied',reason); END IF;
 IF action.action_type::text IN ('update_customer','resolve_customer','record_interaction') THEN
  record_id:=public.control_apply_record(p_shop,p_action,p_actor,action.action_type::text,action.payload);
 END IF;
 UPDATE public.pending_actions SET result_id=coalesce(record_id,result_id),status='approved',decided_at=now(),decided_by_user=p_actor WHERE id=p_action AND shop_id=p_shop;
 RETURN jsonb_build_object('id',action.id,'shop_id',action.shop_id,'action_type',action.action_type,'payload',action.payload,'result_id',record_id);
END $$;

CREATE OR REPLACE FUNCTION public.reject_delegated_message(p_shop uuid,p_action uuid,p_expected text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE action public.pending_actions; reviewer text; grants text[]; location uuid; revision integer;
BEGIN
 IF auth.uid() IS NULL OR p_expected IS NULL OR p_expected !~ '^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('denied','actor_not_authorized'); END IF;
 -- Same serialization lock as claims, membership changes and policy activation.
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 SELECT v.viewer_role,v.grants INTO reviewer,grants FROM public.approval_viewer(p_shop) v;
 IF reviewer IS NULL THEN RETURN jsonb_build_object('denied','actor_not_authorized'); END IF;
 SELECT id INTO location FROM public.shop_locations WHERE shop_id=p_shop;
 IF location IS NULL THEN RETURN jsonb_build_object('denied','location_unavailable'); END IF;
 SELECT * INTO action FROM public.pending_actions WHERE id=p_action AND shop_id=p_shop FOR UPDATE;
 IF action.id IS NULL OR action.status::text NOT IN ('pending','edit_requested') THEN RETURN jsonb_build_object('already_decided',true); END IF;
 IF public.manager_approval_grant(action.action_type::text) IS NULL OR NOT public.manager_approval_grant(action.action_type::text)=ANY(grants) THEN RETURN jsonb_build_object('denied','owner_approval_required'); END IF;
 IF action.status::text<>'pending' OR p_expected IS DISTINCT FROM public.control_review_hash(action.payload) THEN
  RETURN jsonb_build_object('denied','review_changed');
 END IF;
 -- A message whose sending authority was already claimed is an uncertain delivery,
 -- not a draft: it is reconciled through delivery review, never quietly dropped.
 IF EXISTS(SELECT 1 FROM public.service_proof_consumptions WHERE shop_id=p_shop AND action_id=p_action) THEN
  RETURN jsonb_build_object('denied','delivery_review_required');
 END IF;
 SELECT a.revision INTO revision FROM public.control_policy_active a WHERE a.shop_id=p_shop;
 INSERT INTO public.control_execution_decisions(shop_id,action_id,actor_id,actor_role,location_id,action_type,policy_revision,staged_revision,payload_hash,context,mode,allowed,reason)
 VALUES(p_shop,p_action,auth.uid(),reviewer,location,action.action_type::text,revision,action.control_staged_revision,encode(sha256(convert_to(jsonb_build_object('shop',p_shop,'location',location,'action',p_action,'type',action.action_type,'payload',action.payload)::text,'UTF8')),'hex'),'hitl','approval',false,'rejected_by_reviewer');
 UPDATE public.pending_actions SET status='rejected',decided_at=now(),decided_by_user=auth.uid() WHERE id=p_action AND shop_id=p_shop;
 RETURN jsonb_build_object('id',action.id,'shop_id',action.shop_id,'action_type',action.action_type);
END $$;

-- Everything waiting that the caller may decide, oldest first. Presentation fields only: no proofs,
-- tokens or internal references. Reading changes nothing.
CREATE FUNCTION public.list_delegated_approvals(p_shop uuid,p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE viewer record; items jsonb;
BEGIN
 SELECT * INTO viewer FROM public.approval_viewer(p_shop);
 IF auth.uid() IS NULL OR viewer.viewer_role IS NULL THEN RAISE EXCEPTION 'Approvals unavailable' USING ERRCODE='42501'; END IF;
 IF p_offset IS NULL OR p_offset<0 OR p_offset>100000 THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.created_at,q.action_id),'[]') INTO items FROM (
  SELECT a.id AS action_id,a.action_type::text AS action_type,a.created_at,
   c.id AS customer_id,left(coalesce(c.name,a.payload->>'customer_name'),200) AS customer_name,
   left(coalesce(a.payload->>'to_phone',a.payload->>'to_email',a.payload->>'phone'),320) AS destination,
   left(a.payload->>'subject',200) AS subject,left(a.payload->>'body',8000) AS body,
   CASE WHEN a.action_type::text NOT IN ('send_sms','send_email') THEN NULL
        WHEN a.payload->>'category'='transactional' THEN 'service' ELSE 'marketing' END AS purpose,
   left(coalesce(a.payload->>'reason',a.payload->>'notes',a.payload->>'pin_notes'),500) AS reason,
   left(nullif(btrim(a.payload->>'car_info'),''),200) AS vehicle,
   CASE WHEN jsonb_typeof(a.payload->'services')='array' THEN a.payload->'services'
        WHEN nullif(a.payload->>'service','') IS NOT NULL THEN jsonb_build_array(a.payload->>'service')
        ELSE '[]'::jsonb END AS services,
   left(coalesce(a.payload->>'iso_start_time',a.payload->>'iso_new_start_time'),40) AS starts_at,
   left(a.payload->>'current_scheduled_at',40) AS current_at,left(a.payload->>'new_when',200) AS requested_text,
   CASE WHEN jsonb_typeof(a.payload->'availability'->'conflicts')='array' THEN
    (SELECT left(k->>'label',200) FROM jsonb_array_elements(a.payload->'availability'->'conflicts') k WHERE k->>'severity'='blocking' LIMIT 1) END AS conflict,
   public.control_review_hash(a.payload) AS review_hash
  FROM public.pending_actions a
  LEFT JOIN public.customers c ON c.shop_id=a.shop_id AND c.id::text=a.payload->>'customer_id'
  WHERE a.shop_id=p_shop AND a.status='pending'
   AND public.manager_approval_grant(a.action_type::text)=ANY(viewer.grants)
   AND NOT EXISTS(SELECT 1 FROM public.service_proof_consumptions spent WHERE spent.shop_id=a.shop_id AND spent.action_id=a.id)
  ORDER BY a.created_at,a.id LIMIT 21 OFFSET p_offset
 ) q;
 -- A reviewer sees what a quote will be priced at. Menu names and prices only.
 RETURN jsonb_build_object('viewer_role',viewer.viewer_role,'items',items,'menu',CASE WHEN 'approvals.quotes'=ANY(viewer.grants) THEN
  (SELECT coalesce(jsonb_agg(jsonb_build_object('name',v.name,'price_cents',v.price_cents) ORDER BY v.name),'[]') FROM public.services v WHERE v.shop_id=p_shop) ELSE '[]'::jsonb END);
END $$;

CREATE OR REPLACE FUNCTION public.list_operations_queue(
 p_shop uuid,
 p_before_observed_at timestamptz DEFAULT NULL,
 p_before_source_kind text DEFAULT NULL,
 p_before_source_id uuid DEFAULT NULL,
 p_limit integer DEFAULT 20,
 p_unfiled boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
 viewer public.shop_memberships;
 items jsonb;
BEGIN
 IF auth.uid() IS NULL THEN
  RAISE EXCEPTION 'Operations queue unavailable' USING ERRCODE='42501';
 END IF;
 IF p_unfiled IS NULL OR p_limit IS NULL OR p_limit<1 OR p_limit>50
  OR ((p_before_observed_at IS NULL)<>(p_before_source_kind IS NULL))
  OR ((p_before_observed_at IS NULL)<>(p_before_source_id IS NULL))
  OR (p_before_source_kind IS NOT NULL AND p_before_source_kind NOT IN ('pending_action','intake_workflow')) THEN
  RAISE EXCEPTION 'Invalid operations queue page' USING ERRCODE='22023';
 END IF;

 SELECT m.* INTO viewer
 FROM public.shop_memberships m
 JOIN public.shops s ON s.id=m.shop_id
 WHERE m.shop_id=p_shop AND m.user_id=auth.uid() AND m.active
  AND ((m.role='owner' AND s.owner_id=m.user_id)
   OR (m.role='manager' AND 'crm.read'=ANY(m.capabilities)
    AND m.capabilities && ARRAY['crm.read','approvals.messages','delivery.reconcile']::text[]));
 IF viewer.id IS NULL THEN
  RAISE EXCEPTION 'Operations queue unavailable' USING ERRCODE='42501';
 END IF;

 WITH candidates AS (
  SELECT 'pending_action'::text AS source_kind,a.id AS source_id,a.shop_id,
   a.created_at AS observed_at,a.action_type::text AS action_type,
   a.status::text AS action_status,a.result_id,
   CASE WHEN spent.action_id IS NULL THEN 'unspent'
        WHEN spent.completed_at IS NULL THEN 'claimed'
        ELSE 'provider_accepted' END AS delivery_state,
   spent.claimed_at,spent.completed_at,
   EXISTS(
    SELECT 1 FROM public.interactions i
    WHERE i.shop_id=a.shop_id AND i.role='gradia' AND i.channel IN ('sms','email')
     AND i.metadata->>'pending_action_id'=a.id::text
     AND jsonb_typeof(i.metadata->'twilio_status_conflict')='object'
   ) AS delivery_conflict,
   CASE
    WHEN jsonb_typeof(a.payload->'qualification')='object'
     AND a.payload->'qualification'->>'workflow_id' ~
      '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
    THEN (a.payload->'qualification'->>'workflow_id')::uuid
    ELSE NULL
   END AS linked_workflow_id,
   NULL::integer AS intake_revision,
   NULL::text AS intake_step
  FROM public.pending_actions a
  LEFT JOIN public.service_proof_consumptions spent
   ON spent.shop_id=a.shop_id AND spent.action_id=a.id
  WHERE a.shop_id=p_shop
   AND (
    a.status::text IN ('pending','edit_requested')
    OR (a.status::text='approved' AND a.result_id IS NULL)
    OR (spent.action_id IS NOT NULL AND
     (spent.completed_at IS NULL OR a.result_id IS NULL OR a.status::text<>'approved'))
    OR EXISTS(
     SELECT 1 FROM public.interactions i
     WHERE i.shop_id=a.shop_id AND i.role='gradia' AND i.channel IN ('sms','email')
      AND i.metadata->>'pending_action_id'=a.id::text
      AND jsonb_typeof(i.metadata->'twilio_status_conflict')='object'
    )
   )
   AND (
    viewer.role='owner'
    OR (
     -- Quotes and booking changes the owner handed to this manager.
     (viewer.capabilities && ARRAY['approvals.quotes','approvals.bookings']::text[]
      AND a.action_type::text NOT IN ('send_sms','send_email')
      AND public.manager_approval_grant(a.action_type::text)=ANY(viewer.capabilities)
      AND a.status::text IN ('pending','edit_requested'))
     OR (a.action_type::text IN ('send_sms','send_email')
     AND (
      (viewer.capabilities @> ARRAY['crm.read','approvals.messages']::text[]
       AND a.status::text IN ('pending','edit_requested')
       AND spent.action_id IS NULL
       AND NOT EXISTS(
        SELECT 1 FROM public.interactions i
        WHERE i.shop_id=a.shop_id AND i.role='gradia' AND i.channel IN ('sms','email')
         AND i.metadata->>'pending_action_id'=a.id::text
         AND jsonb_typeof(i.metadata->'twilio_status_conflict')='object'
       ))
      OR (viewer.capabilities @> ARRAY['crm.read','delivery.reconcile']::text[] AND (
       (spent.action_id IS NOT NULL AND
        (spent.completed_at IS NULL OR a.result_id IS NULL OR a.status::text<>'approved'))
       OR EXISTS(
        SELECT 1 FROM public.interactions i
        WHERE i.shop_id=a.shop_id AND i.role='gradia' AND i.channel IN ('sms','email')
         AND i.metadata->>'pending_action_id'=a.id::text
         AND jsonb_typeof(i.metadata->'twilio_status_conflict')='object'
       )
      ))
     ))
    )
   )

  UNION ALL

  SELECT 'intake_workflow'::text,w.id,w.shop_id,w.last_received_at,
   NULL::text,NULL::text,NULL::uuid,NULL::text,NULL::timestamptz,NULL::timestamptz,
   NULL::boolean,w.id,w.revision,
   CASE WHEN w.handoff_pending THEN 'identity' ELSE 'pipeline' END
  FROM public.lead_workflows w
  WHERE w.shop_id=p_shop
   AND (w.handoff_pending OR (p_unfiled AND w.state='identity_linked' AND w.channel<>'synthetic'
    AND NOT EXISTS(SELECT 1 FROM public.leads l WHERE l.shop_id=w.shop_id AND l.id=w.lead_id AND l.customer_id=w.customer_id)))
   AND (viewer.role='owner' OR viewer.capabilities @> ARRAY['crm.read']::text[])
   -- One text, one item: while its own lead approval waits, that approval is the item.
   AND NOT (viewer.role='owner' AND coalesce(public.intake_text_lead_approval(p_shop,w.id)->>'status','')='waiting')
 ), page AS (
  SELECT * FROM candidates c
  WHERE p_before_observed_at IS NULL
   OR c.observed_at<p_before_observed_at
   OR (c.observed_at=p_before_observed_at AND c.source_kind<p_before_source_kind)
   OR (c.observed_at=p_before_observed_at AND c.source_kind=p_before_source_kind
    AND c.source_id<p_before_source_id)
  ORDER BY c.observed_at DESC,c.source_kind DESC,c.source_id DESC
  LIMIT p_limit+1
 )
 SELECT coalesce(jsonb_agg(CASE WHEN p_unfiled THEN to_jsonb(page) ELSE to_jsonb(page)-'intake_step' END ORDER BY observed_at DESC,source_kind DESC,source_id DESC),'[]')
 INTO items FROM page;
 RETURN jsonb_build_object('viewer_role',viewer.role,'items',items);
END $$;

-- The shop's clock, for anyone on its team: a technician's start time is the shop's time.
CREATE FUNCTION public.team_shop_clock(p_shop uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT s.timezone FROM public.shops s WHERE s.id=p_shop
 AND EXISTS(SELECT 1 FROM public.shop_memberships m WHERE m.shop_id=s.id AND m.user_id=auth.uid() AND m.active);
$$;

-- What a visitor to the shop's hosted lead page sees: the shop's name and its menu names. Only for a
-- form the owner turned on for this exact address.
CREATE FUNCTION public.public_lead_page(p_form uuid,p_origin text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('shop_name',s.name,'services',coalesce((
   SELECT jsonb_agg(v.name ORDER BY v.name) FROM (SELECT left(name,120) AS name FROM public.services WHERE shop_id=s.id AND btrim(name)<>'' ORDER BY name LIMIT 30) v),'[]'::jsonb))
 FROM public.public_intake_forms f JOIN public.shops s ON s.id=f.shop_id
 WHERE f.id=p_form AND public.public_intake_form_origin(p_form,p_origin);
$$;

REVOKE ALL ON FUNCTION public.manager_approval_grant(text),public.approval_viewer(uuid),public.list_delegated_approvals(uuid,integer),public.team_shop_clock(uuid),public.public_lead_page(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_delegated_approvals(uuid,integer),public.team_shop_clock(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.public_lead_page(uuid,text) TO service_role;
COMMIT;
