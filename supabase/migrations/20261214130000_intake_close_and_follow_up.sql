BEGIN;

-- Intake could only grow. A thank-you, a wrong number or spam stayed in the owner's
-- queue for good, a link to the wrong customer could not be undone, and approving the
-- lead a text proposed left that same text waiting. Closing, reopening and following
-- an approval are recorded in the same append-only history. None of them sends
-- anything, records consent, or touches a lead already on the board.
ALTER TABLE public.lead_workflows
 DROP CONSTRAINT lead_workflows_state_check,
 DROP CONSTRAINT lead_workflows_handoff_reason_check,
 DROP CONSTRAINT lead_workflows_check,
 ADD CONSTRAINT lead_workflows_state_check CHECK(state IN ('identity_review','identity_linked','closed')),
 ADD CONSTRAINT lead_workflows_handoff_reason_check CHECK(handoff_reason IN ('identity_unresolved','identity_confirmed','closed_by_owner')),
 ADD CONSTRAINT lead_workflows_check CHECK(
  (state='identity_review' AND handoff_pending AND handoff_reason='identity_unresolved')
  OR (state='identity_linked' AND NOT handoff_pending AND handoff_reason='identity_confirmed')
  OR (state='closed' AND NOT handoff_pending AND handoff_reason='closed_by_owner'));
ALTER TABLE public.lead_workflow_transitions
 DROP CONSTRAINT lead_workflow_transitions_from_state_check,
 DROP CONSTRAINT lead_workflow_transitions_to_state_check,
 DROP CONSTRAINT lead_workflow_transitions_reason_check,
 DROP CONSTRAINT lead_workflow_transitions_check,
 ADD CONSTRAINT lead_workflow_transitions_from_state_check CHECK(from_state IS NULL OR from_state IN ('identity_review','identity_linked','closed')),
 ADD CONSTRAINT lead_workflow_transitions_to_state_check CHECK(to_state IN ('identity_review','identity_linked','closed')),
 ADD CONSTRAINT lead_workflow_transitions_reason_check
  CHECK(reason IN ('identity_unresolved','additional_evidence','identity_confirmed','vehicle_confirmed','lead_created','lead_linked','lead_approved','closed_by_owner','reopened_by_owner')),
 ADD CONSTRAINT lead_workflow_transitions_check CHECK(
  (reason IN ('identity_confirmed','vehicle_confirmed','lead_created','lead_linked','lead_approved','closed_by_owner','reopened_by_owner') AND envelope_id IS NULL AND command_id IS NOT NULL AND decision IS NOT NULL)
  OR (reason IN ('identity_unresolved','additional_evidence') AND envelope_id IS NOT NULL AND command_id IS NULL AND decision IS NULL));

-- A registered website test is removed from website setup, never closed here.
CREATE FUNCTION public.intake_is_form_test(p_shop uuid,p_workflow uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.lead_intake_envelopes e JOIN public.public_intake_form_tests t
  ON t.shop_id=e.shop_id AND e.provider_event_id=t.form_id::text||':'||t.id::text
  WHERE e.shop_id=p_shop AND e.workflow_id=p_workflow AND e.provider='public_website_form')
$$;

-- One decision: the history entry and the state it leads to. The caller has already
-- authorized the shop and holds the workflow row lock.
CREATE FUNCTION public.record_intake_decision(
 w public.lead_workflows,p_state text,p_reason text,p_actor uuid,p_command uuid,p_decision jsonb,p_customer uuid,p_lead uuid
) RETURNS void LANGUAGE sql SET search_path='' AS $$
 INSERT INTO public.lead_workflow_transitions(shop_id,workflow_id,envelope_id,from_state,to_state,revision,reason,received_at,actor_id,command_id,decision)
 VALUES((w).shop_id,(w).id,NULL,(w).state,p_state,(w).revision+1,p_reason,clock_timestamp(),p_actor,p_command,p_decision);
 UPDATE public.lead_workflows SET customer_id=p_customer,lead_id=p_lead,state=p_state,revision=(w).revision+1,
  handoff_pending=(p_state='identity_review'),
  handoff_reason=CASE p_state WHEN 'closed' THEN 'closed_by_owner' WHEN 'identity_linked' THEN 'identity_confirmed' ELSE 'identity_unresolved' END,
  updated_at=clock_timestamp() WHERE shop_id=(w).shop_id AND id=(w).id;
$$;
REVOKE ALL ON FUNCTION public.intake_is_form_test(uuid,uuid),
 public.record_intake_decision(public.lead_workflows,text,text,uuid,uuid,jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- The owner says this inquiry needs no lead. A later submission on it reopens review.
CREATE FUNCTION public.close_intake(p_shop uuid,p_workflow uuid,p_revision integer,p_reason text,p_command uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE w public.lead_workflows; previous public.lead_workflow_transitions; request jsonb;
BEGIN
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) OR NOT EXISTS(SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND role='owner' AND active) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 IF p_command IS NULL OR p_revision IS NULL OR p_revision<1 OR p_reason IS NULL OR p_reason NOT IN ('not_a_job','already_handled','spam') THEN
  RAISE EXCEPTION 'Invalid review' USING ERRCODE='22023'; END IF;
 request:=jsonb_build_object('reason',p_reason,'reviewed_revision',p_revision);
 SELECT * INTO previous FROM public.lead_workflow_transitions WHERE command_id=p_command;
 IF previous.id IS NOT NULL THEN
  IF previous.reason<>'closed_by_owner' OR previous.shop_id IS DISTINCT FROM p_shop OR previous.workflow_id IS DISTINCT FROM p_workflow
   OR previous.actor_id IS DISTINCT FROM auth.uid() OR previous.decision IS DISTINCT FROM request THEN RAISE EXCEPTION 'Command conflict' USING ERRCODE='PT409'; END IF;
  RETURN jsonb_build_object('status','already_recorded','workflow_id',p_workflow);
 END IF;
 SELECT * INTO w FROM public.lead_workflows WHERE shop_id=p_shop AND id=p_workflow FOR UPDATE;
 IF w.id IS NULL THEN RAISE EXCEPTION 'Workflow unavailable' USING ERRCODE='42501'; END IF;
 IF w.revision<>p_revision OR w.state='closed' THEN RAISE EXCEPTION 'Review changed' USING ERRCODE='PT409'; END IF;
 IF public.intake_is_form_test(p_shop,w.id) THEN RAISE EXCEPTION 'Remove this test from website setup' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM public.leads WHERE shop_id=p_shop AND id=w.lead_id AND customer_id=w.customer_id) THEN
  RAISE EXCEPTION 'Already in the pipeline' USING ERRCODE='PT409'; END IF;
 IF coalesce(public.intake_text_lead_approval(p_shop,w.id)->>'status','')='waiting' THEN
  RAISE EXCEPTION 'Lead approval is waiting' USING ERRCODE='PT409'; END IF;
 PERFORM public.record_intake_decision(w,'closed','closed_by_owner',auth.uid(),p_command,request,w.customer_id,w.lead_id);
 RETURN jsonb_build_object('status','closed','workflow_id',w.id);
END $$;

-- Undo a close, or ask again who a linked inquiry is from. Undoing a close returns to
-- where it was. Asking again clears the link; a lead already filed stays on the board.
CREATE FUNCTION public.reopen_intake(p_shop uuid,p_workflow uuid,p_revision integer,p_command uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE w public.lead_workflows; previous public.lead_workflow_transitions; request jsonb; linked boolean;
BEGIN
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) OR NOT EXISTS(SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND role='owner' AND active) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 IF p_command IS NULL OR p_revision IS NULL OR p_revision<1 THEN RAISE EXCEPTION 'Invalid review' USING ERRCODE='22023'; END IF;
 request:=jsonb_build_object('reviewed_revision',p_revision);
 SELECT * INTO previous FROM public.lead_workflow_transitions WHERE command_id=p_command;
 IF previous.id IS NOT NULL THEN
  IF previous.reason<>'reopened_by_owner' OR previous.shop_id IS DISTINCT FROM p_shop OR previous.workflow_id IS DISTINCT FROM p_workflow
   OR previous.actor_id IS DISTINCT FROM auth.uid() OR previous.decision-ARRAY['customer_id','lead_id'] IS DISTINCT FROM request THEN RAISE EXCEPTION 'Command conflict' USING ERRCODE='PT409'; END IF;
  RETURN jsonb_build_object('status','already_recorded','workflow_id',p_workflow);
 END IF;
 SELECT * INTO w FROM public.lead_workflows WHERE shop_id=p_shop AND id=p_workflow FOR UPDATE;
 IF w.id IS NULL THEN RAISE EXCEPTION 'Workflow unavailable' USING ERRCODE='42501'; END IF;
 IF w.revision<>p_revision OR w.state='identity_review' THEN RAISE EXCEPTION 'Review changed' USING ERRCODE='PT409'; END IF;
 linked:=w.state='closed' AND w.customer_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.lead_workflow_transitions t
  WHERE t.shop_id=p_shop AND t.workflow_id=w.id AND t.revision=w.revision AND t.from_state='identity_linked');
 PERFORM public.record_intake_decision(w,CASE WHEN linked THEN 'identity_linked' ELSE 'identity_review' END,'reopened_by_owner',auth.uid(),p_command,
  request||jsonb_build_object('customer_id',w.customer_id,'lead_id',w.lead_id),CASE WHEN linked THEN w.customer_id END,CASE WHEN linked THEN w.lead_id END);
 RETURN jsonb_build_object('status','reopened','workflow_id',w.id);
END $$;

-- A text's lead approval and its inquiry are one question. When the approval is
-- answered, its own inquiry (same shop, same provider message id) follows:
--   approved  the inquiry is linked to the customer and lead the approval created;
--   dismissed the inquiry closes, only when the owner dismissed it in person;
--   undone    the inquiry that dismissal closed comes back.
-- An owner's own link or an existing lead is never replaced.
CREATE FUNCTION public.follow_text_lead_decision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE w public.lead_workflows; l public.leads;
BEGIN
 SELECT x.* INTO w FROM public.lead_workflows x JOIN public.lead_intake_envelopes e ON e.shop_id=x.shop_id AND e.workflow_id=x.id
 WHERE e.shop_id=NEW.shop_id AND e.channel='sms' AND e.provider='twilio' AND e.provider_event_id=NEW.payload->>'twilio_message_sid'
 FOR UPDATE OF x;
 IF w.id IS NULL THEN RETURN NULL; END IF;
 IF NEW.status::text='approved' AND NEW.result_id IS NOT NULL THEN
  SELECT * INTO l FROM public.leads WHERE shop_id=NEW.shop_id AND id=NEW.result_id AND customer_id IS NOT NULL;
  IF l.id IS NULL OR (w.state='identity_linked' AND w.customer_id IS DISTINCT FROM l.customer_id)
   OR EXISTS(SELECT 1 FROM public.leads f WHERE f.shop_id=w.shop_id AND f.id=w.lead_id AND f.customer_id=w.customer_id) THEN RETURN NULL; END IF;
  PERFORM public.record_intake_decision(w,'identity_linked','lead_approved',NEW.decided_by_user,pg_catalog.gen_random_uuid(),
   jsonb_build_object('action_id',NEW.id,'customer_id',l.customer_id,'lead_id',l.id),l.customer_id,l.id);
 ELSIF NEW.status::text='rejected' THEN
  IF w.state='identity_review' AND EXISTS(SELECT 1 FROM public.shops s WHERE s.id=NEW.shop_id AND s.owner_id=NEW.decided_by_user) THEN
   PERFORM public.record_intake_decision(w,'closed','closed_by_owner',NEW.decided_by_user,pg_catalog.gen_random_uuid(),
    jsonb_build_object('reason','lead_dismissed','action_id',NEW.id,'reviewed_revision',w.revision),w.customer_id,w.lead_id);
  END IF;
 ELSIF OLD.status::text='rejected' AND w.state='closed' AND EXISTS(SELECT 1 FROM public.lead_workflow_transitions t
   WHERE t.shop_id=w.shop_id AND t.workflow_id=w.id AND t.revision=w.revision AND t.decision->>'action_id'=NEW.id::text) THEN
  PERFORM public.record_intake_decision(w,'identity_review','reopened_by_owner',auth.uid(),pg_catalog.gen_random_uuid(),
   jsonb_build_object('action_id',NEW.id),NULL,NULL);
 END IF;
 RETURN NULL;
EXCEPTION WHEN OTHERS THEN
 -- The decision stands even if its inquiry cannot follow. The inquiry then stays in
 -- the owner's queue, where it is still visible and can be settled by hand.
 RAISE WARNING 'Inquiry did not follow approval % (%)',NEW.id,SQLSTATE;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.follow_text_lead_decision() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER follow_text_lead_decision AFTER UPDATE OF status,result_id ON public.pending_actions
 FOR EACH ROW WHEN (NEW.action_type='create_lead' AND NEW.payload ? 'twilio_message_sid'
  AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.result_id IS DISTINCT FROM NEW.result_id))
 EXECUTE FUNCTION public.follow_text_lead_decision();

-- The last closed inquiries, so a wrong close can be found again.
CREATE FUNCTION public.list_closed_intake(p_shop uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS (
  SELECT 1 FROM public.shop_memberships m JOIN public.shops s ON s.id=m.shop_id
  WHERE m.shop_id=p_shop AND m.user_id=auth.uid() AND m.active
  AND ((m.role='owner' AND s.owner_id=auth.uid()) OR (m.role='manager' AND 'crm.read'=ANY(m.capabilities)))
 ) THEN RAISE EXCEPTION 'Intake review unavailable' USING ERRCODE='42501'; END IF;
 RETURN (SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.closed_at DESC,q.id DESC),'[]'::jsonb) FROM (
  SELECT w.id,w.channel,t.received_at AS closed_at,t.decision->>'reason' AS reason,
   left(coalesce(e.payload->>'display_name',e.payload->>'phone',e.payload->>'email'),80) AS sender,left(e.payload->>'message',140) AS message
  FROM public.lead_workflows w
  JOIN public.lead_workflow_transitions t ON t.shop_id=w.shop_id AND t.workflow_id=w.id AND t.revision=w.revision
  JOIN public.lead_intake_envelopes e ON e.shop_id=w.shop_id AND e.id=w.last_envelope_id
  WHERE w.shop_id=p_shop AND w.state='closed' ORDER BY t.received_at DESC,w.id DESC LIMIT 20) q);
END $$;

-- Adds who this could be, the contact details a new customer would be saved with,
-- whether it can be closed or reopened, and why it was closed.
CREATE OR REPLACE FUNCTION public.read_intake_pipeline(p_shop uuid,p_workflow uuid,p_revision integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
 w public.lead_workflows; filed public.leads; latest public.lead_intake_envelopes; owner boolean; test boolean;
 approval jsonb; sent_phone text; sent_email text; matches jsonb:='[]'::jsonb; person text:='unavailable';
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS (
  SELECT 1 FROM public.shop_memberships m JOIN public.shops s ON s.id=m.shop_id
  WHERE m.shop_id=p_shop AND m.user_id=auth.uid() AND m.active
  AND ((m.role='owner' AND s.owner_id=auth.uid()) OR (m.role='manager' AND 'crm.read'=ANY(m.capabilities)))
 ) THEN RAISE EXCEPTION 'Intake pipeline unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO w FROM public.lead_workflows WHERE shop_id=p_shop AND id=p_workflow;
 IF w.id IS NULL THEN RAISE EXCEPTION 'Intake pipeline unavailable' USING ERRCODE='42501'; END IF;
 IF p_revision IS NULL OR w.revision<>p_revision THEN RAISE EXCEPTION 'Review changed' USING ERRCODE='PT409'; END IF;
 SELECT * INTO filed FROM public.leads WHERE shop_id=p_shop AND id=w.lead_id AND customer_id=w.customer_id;
 owner:=public.team_is_owner(p_shop);
 test:=public.intake_is_form_test(p_shop,w.id);
 approval:=public.intake_text_lead_approval(p_shop,w.id);
 -- Same evidence and comparison accept_public_intake_lead uses, so the choices
 -- shown here are the ones it will allow. A match is offered, never selected.
 IF owner AND w.state='identity_review' AND NOT test THEN
  SELECT * INTO latest FROM public.lead_intake_envelopes WHERE shop_id=p_shop AND workflow_id=w.id AND id=w.last_envelope_id;
  sent_phone:=public.intake_contact_phone(latest.payload->>'phone');
  sent_email:=public.canonical_contact_destination('email',latest.payload->>'email');
  SELECT coalesce(jsonb_agg(to_jsonb(c)),'[]'::jsonb) INTO matches FROM (
   SELECT x.id,x.name,x.phone,x.email,x.updated_at FROM public.customers x WHERE x.shop_id=p_shop
    AND ((sent_phone IS NOT NULL AND x.phone_canonical=sent_phone) OR (sent_email IS NOT NULL AND x.email_canonical=sent_email))
   ORDER BY x.updated_at DESC,x.id DESC LIMIT 10) c;
  IF w.customer_id IS NULL AND w.lead_id IS NULL AND coalesce(approval->>'status','rejected')='rejected'
   AND (w.channel,w.provider) IN (('website_form','public_website_form'),('meta','meta_lead_ads'),('sms','twilio')) THEN
   person:=CASE WHEN sent_phone IS NULL AND sent_email IS NULL THEN 'no_contact' WHEN matches<>'[]'::jsonb THEN 'on_file' ELSE 'ready' END;
  END IF;
 END IF;
 RETURN jsonb_build_object(
  'workflow_id',w.id,'revision',w.revision,'state',w.state,'channel',w.channel,'customer_id',w.customer_id,
  'is_test',test,'new_person',person,'contact_matches',matches,
  'contact',jsonb_build_object('phone',sent_phone,'email',sent_email),
  'can_close',owner AND NOT test AND w.state<>'closed' AND filed.id IS NULL AND coalesce(approval->>'status','')<>'waiting',
  'can_reopen',owner AND w.state<>'identity_review',
  'closed_reason',(SELECT t.decision->>'reason' FROM public.lead_workflow_transitions t
   WHERE w.state='closed' AND t.shop_id=p_shop AND t.workflow_id=w.id AND t.revision=w.revision),
  'can_file',owner AND w.state='identity_linked' AND w.customer_id IS NOT NULL
   AND w.channel<>'synthetic' AND filed.id IS NULL,
  'lead',CASE WHEN filed.id IS NULL THEN NULL ELSE jsonb_build_object('id',filed.id,'stage',filed.stage,
   'status',filed.status,'car_info',filed.car_info,'created_at',filed.created_at,'has_quote',filed.quote_id IS NOT NULL) END,
  'text_approval',approval,
  'submitted_vehicle',(SELECT e.payload->>'vehicle_text' FROM public.lead_intake_envelopes e
   WHERE e.shop_id=p_shop AND e.workflow_id=w.id AND e.payload ? 'vehicle_text' ORDER BY e.received_at DESC,e.id DESC LIMIT 1),
  'open_leads',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'stage',l.stage,'status',l.status,
    'car_info',l.car_info,'created_at',l.created_at,'has_quote',l.quote_id IS NOT NULL) ORDER BY l.created_at DESC,l.id DESC),'[]'::jsonb)
   FROM public.leads l WHERE l.shop_id=p_shop AND l.customer_id=w.customer_id
    AND coalesce(l.stage::text,l.status::text) NOT IN ('booked','lost'))
 );
END $$;

-- Also accepts a text from a new person when no lead approval exists for it, and a
-- number typed without +1. It used to refuse that number, or drop it when an email
-- came with it and then miss the customer who already had it.
CREATE OR REPLACE FUNCTION public.accept_public_intake_lead(
 p_shop uuid,p_workflow uuid,p_revision integer,p_command uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 w public.lead_workflows;
 e public.lead_intake_envelopes;
 previous public.lead_workflow_transitions;
 v_customer_id uuid;
 v_lead_id uuid;
 clean_name text;
 clean_phone text;
 clean_email text;
 notes text;
 binding jsonb;
 matching_customers integer;
BEGIN
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) OR NOT EXISTS(
  SELECT 1 FROM public.shop_memberships
  WHERE shop_id=p_shop AND user_id=auth.uid() AND role='owner' AND active
 ) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 IF p_command IS NULL OR p_revision IS NULL OR p_revision<1 THEN
  RAISE EXCEPTION 'Invalid review' USING ERRCODE='22023';
 END IF;

 SELECT * INTO previous FROM public.lead_workflow_transitions WHERE command_id=p_command;
 IF previous.id IS NOT NULL THEN
  IF previous.reason<>'lead_created' OR previous.shop_id IS DISTINCT FROM p_shop
   OR previous.workflow_id IS DISTINCT FROM p_workflow OR previous.actor_id IS DISTINCT FROM auth.uid()
  THEN RAISE EXCEPTION 'Command conflict' USING ERRCODE='PT409'; END IF;
  RETURN jsonb_build_object('status','already_recorded','workflow_id',p_workflow,
   'customer_id',previous.decision->>'customer_id','lead_id',previous.decision->>'lead_id');
 END IF;

 SELECT * INTO w FROM public.lead_workflows
 WHERE shop_id=p_shop AND id=p_workflow FOR UPDATE;
 IF w.id IS NULL THEN RAISE EXCEPTION 'Workflow unavailable' USING ERRCODE='42501'; END IF;
 IF w.revision<>p_revision OR w.state<>'identity_review' OR NOT w.handoff_pending
  OR w.customer_id IS NOT NULL OR w.lead_id IS NOT NULL
  OR (w.channel,w.provider) NOT IN (('website_form','public_website_form'),('meta','meta_lead_ads'),('sms','twilio'))
 THEN RAISE EXCEPTION 'Review changed; refresh required' USING ERRCODE='PT409'; END IF;

 -- A text proposes its own lead in Approvals. That proposal is the only way to one,
 -- unless there is none (Gradia could not read the text) or the owner dismissed it.
 IF coalesce(public.intake_text_lead_approval(p_shop,w.id)->>'status','rejected')<>'rejected' THEN
  RAISE EXCEPTION 'This text already has a lead proposal' USING ERRCODE='PT409'; END IF;

 SELECT * INTO e FROM public.lead_intake_envelopes
 WHERE shop_id=p_shop AND workflow_id=w.id AND id=w.last_envelope_id FOR SHARE;
 IF e.id IS NULL THEN RAISE EXCEPTION 'Intake evidence unavailable' USING ERRCODE='42501'; END IF;
 clean_phone:=public.intake_contact_phone(e.payload->>'phone');
 clean_name:=coalesce(nullif(btrim(e.payload->>'display_name'),''),
  CASE w.channel WHEN 'meta' THEN 'Facebook lead' WHEN 'sms' THEN clean_phone ELSE 'Website inquiry' END);
 clean_email:=public.canonical_contact_destination('email',e.payload->>'email');
 IF clean_phone IS NULL AND clean_email IS NULL THEN
  RAISE EXCEPTION 'Contact details require review' USING ERRCODE='22023';
 END IF;

 SELECT count(*) INTO matching_customers FROM public.customers c
 WHERE c.shop_id=p_shop AND (
  (clean_phone IS NOT NULL AND c.phone_canonical=clean_phone)
  OR (clean_email IS NOT NULL AND c.email_canonical=clean_email));
 IF matching_customers>0 THEN
  RAISE EXCEPTION 'Existing customer requires explicit linking' USING ERRCODE='PT409';
 END IF;

 v_customer_id:=pg_catalog.gen_random_uuid();
 v_lead_id:=pg_catalog.gen_random_uuid();
 notes:=nullif(left(concat_ws(E'\n',
  CASE WHEN e.payload ? 'service_text' THEN 'Requested service: '||(e.payload->>'service_text') END,
  CASE WHEN e.payload ? 'message' THEN e.payload->>'message' END
 ),2000),'');
 INSERT INTO public.customers(id,shop_id,name,phone,email)
 VALUES(v_customer_id,p_shop,clean_name,clean_phone,clean_email);
 INSERT INTO public.leads(id,shop_id,customer_id,customer_name,phone,car_info,pin_notes,status,stage,source,next_action_at)
 VALUES(v_lead_id,p_shop,v_customer_id,clean_name,coalesce(clean_phone,''),nullif(e.payload->>'vehicle_text',''),notes,'new','new',CASE w.channel WHEN 'meta' THEN 'meta_lead_ads' ELSE w.channel END,clock_timestamp());

 binding:=jsonb_build_object(
  'customer_id',v_customer_id,'lead_id',v_lead_id,'reviewed_revision',p_revision,
  'evidence_id',e.id,'evidence_digest',encode(sha256(convert_to(e.payload::text,'UTF8')),'hex'));
 INSERT INTO public.lead_workflow_transitions(
  shop_id,workflow_id,envelope_id,from_state,to_state,revision,reason,received_at,actor_id,command_id,decision
 ) VALUES(
  p_shop,w.id,NULL,w.state,'identity_linked',w.revision+1,'lead_created',clock_timestamp(),auth.uid(),p_command,binding);
 UPDATE public.lead_workflows SET
  customer_id=v_customer_id,lead_id=v_lead_id,state='identity_linked',revision=w.revision+1,
  handoff_pending=false,handoff_reason='identity_confirmed',updated_at=clock_timestamp()
 WHERE shop_id=p_shop AND id=w.id;

 RETURN jsonb_build_object('status','created','workflow_id',w.id,'customer_id',v_customer_id,'lead_id',v_lead_id);
END $$;
COMMENT ON FUNCTION public.accept_public_intake_lead(uuid,uuid,integer,uuid) IS
 'Owner-reviewed website, Meta or text intake to one customer and one lead; no consent or transport effect.';

-- A closed inquiry is no longer qualification work.
CREATE OR REPLACE FUNCTION public.list_lead_qualifications(p_shop uuid,p_offset integer DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE items jsonb;
BEGIN
 IF auth.uid() IS NULL OR public.lead_qualification_role(p_shop,false) IS NULL THEN RAISE EXCEPTION 'Qualification unavailable' USING ERRCODE='42501'; END IF;
 IF p_offset IS NULL OR p_offset<0 OR p_offset>100000 THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
 SELECT coalesce(jsonb_agg(s.snapshot - 'fields' - 'open_questions' ORDER BY s.activity DESC,s.id DESC),'[]'::jsonb) INTO items FROM (
  SELECT w.id,greatest(w.updated_at,coalesce(q.updated_at,w.updated_at)) AS activity,public.lead_qualification_snapshot(p_shop,w.id) AS snapshot
  FROM public.lead_workflows w LEFT JOIN public.lead_qualifications q ON q.shop_id=w.shop_id AND q.workflow_id=w.id
  WHERE w.shop_id=p_shop AND w.state<>'closed' AND (w.state='identity_linked' OR q.workflow_id IS NOT NULL)
  ORDER BY activity DESC,w.id DESC LIMIT 21 OFFSET p_offset
 ) s;
 RETURN jsonb_build_object('items',items,'can_update',public.lead_qualification_role(p_shop,true) IS NOT NULL);
END $$;

-- Adds linked inquiries that never reached the pipeline. They used to leave every
-- list at the link. Only callers that ask for them get the extra rows and the step.
DROP FUNCTION public.list_operations_queue(uuid,timestamptz,text,uuid,integer);
CREATE FUNCTION public.list_operations_queue(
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
     a.action_type::text IN ('send_sms','send_email')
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
     )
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
REVOKE ALL ON FUNCTION public.list_operations_queue(uuid,timestamptz,text,uuid,integer,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_operations_queue(uuid,timestamptz,text,uuid,integer,boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.close_intake(uuid,uuid,integer,text,uuid),public.reopen_intake(uuid,uuid,integer,uuid),
 public.list_closed_intake(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.close_intake(uuid,uuid,integer,text,uuid),public.reopen_intake(uuid,uuid,integer,uuid),
 public.list_closed_intake(uuid) TO authenticated;

COMMIT;
