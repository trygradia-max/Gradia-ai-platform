BEGIN;

-- A reviewed inquiry has to be able to become work. Until now only a brand-new
-- website or Meta contact reached the pipeline: an inquiry linked to an existing
-- customer stopped at the link, and a customer with no vehicle on file could not
-- finish the vehicle step. These commands are owner decisions recorded in the same
-- append-only history. They grant no consent, send nothing and call no provider.
ALTER TABLE public.lead_workflow_transitions
 DROP CONSTRAINT lead_workflow_transitions_reason_check,
 DROP CONSTRAINT lead_workflow_transitions_check,
 ADD CONSTRAINT lead_workflow_transitions_reason_check
  CHECK(reason IN ('identity_unresolved','additional_evidence','identity_confirmed','vehicle_confirmed','lead_created','lead_linked')),
 ADD CONSTRAINT lead_workflow_transitions_check CHECK(
  (reason IN ('identity_confirmed','vehicle_confirmed','lead_created','lead_linked') AND envelope_id IS NULL AND command_id IS NOT NULL AND decision IS NOT NULL)
  OR (reason IN ('identity_unresolved','additional_evidence') AND envelope_id IS NOT NULL AND command_id IS NULL AND decision IS NULL));

-- The number a visitor typed, read the way a US or Canadian shop reads it: ten digits,
-- or eleven starting with 1, are +1. Any other number must carry its country code.
-- The submitted text itself is never changed. Internal.
CREATE FUNCTION public.intake_contact_phone(p_value text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT coalesce(public.canonical_contact_destination('sms',p_value),
  CASE WHEN btrim(p_value,E' \t\r\n') ~ '^[0-9 ().-]+$' AND d.digits ~ '^1?[2-9][0-9]{2}[2-9][0-9]{6}$' THEN '+1'||right(d.digits,10) END)
 FROM (SELECT regexp_replace(p_value,'[^0-9]','','g') AS digits) d
$$;
REVOKE ALL ON FUNCTION public.intake_contact_phone(text) FROM PUBLIC,anon,authenticated,service_role;

-- The text channel also stages its own create_lead approval, which keeps the
-- provider message id of the same event. That id is the only link used here.
CREATE INDEX pending_actions_shop_text_message_idx ON public.pending_actions(shop_id,(payload->>'twilio_message_sid'))
 WHERE payload ? 'twilio_message_sid';

-- The lead approval staged by this inquiry's own text, if there is one. Internal:
-- callers below have already authorized the shop.
CREATE FUNCTION public.intake_text_lead_approval(p_shop uuid,p_workflow uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT jsonb_build_object('action_id',a.id,
   'status',CASE WHEN a.status::text IN ('pending','edit_requested') THEN 'waiting'
    WHEN a.status::text='rejected' THEN 'rejected'
    WHEN l.id IS NULL THEN 'unconfirmed' ELSE 'approved' END,
   'lead_id',l.id,'customer_id',l.customer_id)
 FROM public.lead_intake_envelopes e
 JOIN public.pending_actions a ON a.shop_id=e.shop_id AND a.payload ? 'twilio_message_sid'
  AND a.payload->>'twilio_message_sid'=e.provider_event_id AND a.action_type::text='create_lead'
 LEFT JOIN public.leads l ON l.shop_id=a.shop_id AND l.id=a.result_id
 WHERE e.shop_id=p_shop AND e.workflow_id=p_workflow AND e.channel='sms' AND e.provider='twilio'
 ORDER BY (a.status::text IN ('pending','edit_requested')) DESC,(l.id IS NOT NULL) DESC,a.created_at DESC,a.id DESC
 LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.intake_text_lead_approval(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Where this inquiry stands in the pipeline, and what the owner can choose from.
-- A lead counts only while it belongs to the inquiry's current customer.
CREATE FUNCTION public.read_intake_pipeline(p_shop uuid,p_workflow uuid,p_revision integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE w public.lead_workflows; filed public.leads;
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
 RETURN jsonb_build_object(
  'workflow_id',w.id,'revision',w.revision,'state',w.state,'customer_id',w.customer_id,
  'can_file',public.team_is_owner(p_shop) AND w.state='identity_linked' AND w.customer_id IS NOT NULL
   AND w.channel<>'synthetic' AND filed.id IS NULL,
  'lead',CASE WHEN filed.id IS NULL THEN NULL ELSE jsonb_build_object('id',filed.id,'stage',filed.stage,
   'status',filed.status,'car_info',filed.car_info,'created_at',filed.created_at,'has_quote',filed.quote_id IS NOT NULL) END,
  'text_approval',public.intake_text_lead_approval(p_shop,w.id),
  'submitted_vehicle',(SELECT e.payload->>'vehicle_text' FROM public.lead_intake_envelopes e
   WHERE e.shop_id=p_shop AND e.workflow_id=w.id AND e.payload ? 'vehicle_text' ORDER BY e.received_at DESC,e.id DESC LIMIT 1),
  'open_leads',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'stage',l.stage,'status',l.status,
    'car_info',l.car_info,'created_at',l.created_at,'has_quote',l.quote_id IS NOT NULL) ORDER BY l.created_at DESC,l.id DESC),'[]'::jsonb)
   FROM public.leads l WHERE l.shop_id=p_shop AND l.customer_id=w.customer_id
    AND coalesce(l.stage::text,l.status::text) NOT IN ('booked','lost'))
 );
END $$;

-- The owner files a linked inquiry: one new lead, or one the customer already has.
CREATE FUNCTION public.file_intake_lead(
 p_shop uuid,p_workflow uuid,p_revision integer,p_customer uuid,p_lead uuid,p_open_leads uuid[],p_command uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 w public.lead_workflows; c public.customers; e public.lead_intake_envelopes; chosen public.leads;
 previous public.lead_workflow_transitions; approval jsonb; reviewed uuid[]; current_open uuid[];
 request jsonb; v_lead uuid; v_reason text; v_notes text;
BEGIN
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) OR NOT EXISTS(SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND role='owner' AND active) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 IF p_command IS NULL OR p_customer IS NULL OR p_revision IS NULL OR p_revision<1 OR p_open_leads IS NULL OR array_position(p_open_leads,NULL) IS NOT NULL THEN
  RAISE EXCEPTION 'Invalid review' USING ERRCODE='22023'; END IF;
 reviewed:=ARRAY(SELECT DISTINCT x FROM unnest(p_open_leads) x ORDER BY x);
 request:=jsonb_build_object('customer_id',p_customer,'requested_lead',p_lead,'reviewed_revision',p_revision,'open_leads',to_jsonb(reviewed));

 SELECT * INTO previous FROM public.lead_workflow_transitions WHERE command_id=p_command;
 IF previous.id IS NOT NULL THEN
  IF previous.reason NOT IN ('lead_created','lead_linked') OR previous.shop_id IS DISTINCT FROM p_shop
   OR previous.workflow_id IS DISTINCT FROM p_workflow OR previous.actor_id IS DISTINCT FROM auth.uid()
   OR previous.decision-ARRAY['lead_id','evidence_id','evidence_digest'] IS DISTINCT FROM request
  THEN RAISE EXCEPTION 'Command conflict' USING ERRCODE='PT409'; END IF;
  RETURN jsonb_build_object('status','already_recorded','workflow_id',p_workflow,
   'customer_id',previous.decision->>'customer_id','lead_id',previous.decision->>'lead_id');
 END IF;

 SELECT * INTO w FROM public.lead_workflows WHERE shop_id=p_shop AND id=p_workflow FOR UPDATE;
 IF w.id IS NULL THEN RAISE EXCEPTION 'Workflow unavailable' USING ERRCODE='42501'; END IF;
 IF w.revision<>p_revision OR w.state<>'identity_linked' OR w.customer_id IS NULL OR w.customer_id IS DISTINCT FROM p_customer THEN
  RAISE EXCEPTION 'Review changed' USING ERRCODE='PT409'; END IF;
 IF w.channel='synthetic' THEN RAISE EXCEPTION 'A test inquiry cannot become a lead' USING ERRCODE='22023'; END IF;
 -- FOR UPDATE also waits for anything inserting a lead for this customer.
 SELECT * INTO c FROM public.customers WHERE shop_id=p_shop AND id=p_customer FOR UPDATE;
 IF c.id IS NULL THEN RAISE EXCEPTION 'Customer unavailable' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM public.leads WHERE shop_id=p_shop AND id=w.lead_id AND customer_id=c.id) THEN
  RAISE EXCEPTION 'Already in the pipeline' USING ERRCODE='PT409'; END IF;

 current_open:=ARRAY(SELECT l.id FROM public.leads l WHERE l.shop_id=p_shop AND l.customer_id=c.id
  AND coalesce(l.stage::text,l.status::text) NOT IN ('booked','lost') ORDER BY l.id);
 IF current_open IS DISTINCT FROM reviewed THEN RAISE EXCEPTION 'Customer leads changed' USING ERRCODE='PT409'; END IF;

 -- This text may already have a lead of its own. Never file a second one.
 approval:=public.intake_text_lead_approval(p_shop,w.id);
 IF approval->>'status'='waiting' THEN RAISE EXCEPTION 'Lead approval is waiting' USING ERRCODE='PT409'; END IF;
 IF approval->>'status'='approved' AND (approval->>'customer_id')::uuid IS NOT DISTINCT FROM c.id
  AND p_lead IS DISTINCT FROM (approval->>'lead_id')::uuid THEN
  RAISE EXCEPTION 'This text already has a lead' USING ERRCODE='PT409'; END IF;

 SELECT * INTO e FROM public.lead_intake_envelopes WHERE shop_id=p_shop AND workflow_id=w.id AND id=w.last_envelope_id;
 IF e.id IS NULL THEN RAISE EXCEPTION 'Intake evidence unavailable' USING ERRCODE='42501'; END IF;

 IF p_lead IS NOT NULL THEN
  SELECT * INTO chosen FROM public.leads WHERE shop_id=p_shop AND id=p_lead AND customer_id=c.id FOR UPDATE;
  IF chosen.id IS NULL OR NOT (chosen.id=ANY(current_open) OR chosen.id IS NOT DISTINCT FROM (approval->>'lead_id')::uuid) THEN
   RAISE EXCEPTION 'Lead unavailable' USING ERRCODE='42501'; END IF;
  v_lead:=chosen.id; v_reason:='lead_linked';
 ELSE
  v_lead:=pg_catalog.gen_random_uuid(); v_reason:='lead_created';
  v_notes:=nullif(left(concat_ws(E'\n',
   CASE WHEN e.payload ? 'service_text' THEN 'Requested service: '||(e.payload->>'service_text') END,
   CASE WHEN e.payload ? 'message' THEN e.payload->>'message' END),2000),'');
  -- The number on the customer's file wins over an unverified submitted one.
  INSERT INTO public.leads(id,shop_id,customer_id,customer_name,phone,car_info,pin_notes,status,stage,source,next_action_at)
  VALUES(v_lead,p_shop,c.id,
   coalesce(nullif(btrim(c.name),''),nullif(btrim(e.payload->>'display_name'),''),'Returning customer'),
   coalesce(nullif(btrim(c.phone),''),public.intake_contact_phone(e.payload->>'phone'),''),
   nullif(e.payload->>'vehicle_text',''),v_notes,'new','new',
   CASE w.channel WHEN 'meta' THEN 'meta_lead_ads' ELSE w.channel END,clock_timestamp());
 END IF;

 INSERT INTO public.lead_workflow_transitions(shop_id,workflow_id,envelope_id,from_state,to_state,revision,reason,received_at,actor_id,command_id,decision)
 VALUES(p_shop,w.id,NULL,w.state,w.state,w.revision+1,v_reason,clock_timestamp(),auth.uid(),p_command,
  request||jsonb_build_object('lead_id',v_lead,'evidence_id',e.id,'evidence_digest',encode(sha256(convert_to(e.payload::text,'UTF8')),'hex')));
 UPDATE public.lead_workflows SET lead_id=v_lead,revision=w.revision+1,updated_at=clock_timestamp() WHERE shop_id=p_shop AND id=w.id;
 RETURN jsonb_build_object('status',CASE v_reason WHEN 'lead_created' THEN 'created' ELSE 'linked' END,
  'workflow_id',w.id,'customer_id',c.id,'lead_id',v_lead);
END $$;

-- The owner adds a vehicle that is not on file and confirms it for this inquiry.
CREATE FUNCTION public.add_intake_vehicle(
 p_shop uuid,p_workflow uuid,p_revision integer,p_customer uuid,p_customer_updated_at timestamptz,p_vehicle jsonb,p_command uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 w public.lead_workflows; c public.customers; v public.vehicles; previous public.lead_workflow_transitions;
 clean jsonb; request jsonb; snapshot jsonb;
BEGIN
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) OR NOT EXISTS(SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND role='owner' AND active) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 IF p_command IS NULL OR p_customer IS NULL OR p_revision IS NULL OR p_revision<1 OR p_customer_updated_at IS NULL
  OR p_vehicle IS NULL OR jsonb_typeof(p_vehicle)<>'object' THEN RAISE EXCEPTION 'Invalid review' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_each(p_vehicle) f WHERE f.key NOT IN ('year','make','model','color','plate')
   OR CASE WHEN jsonb_typeof(f.value)='null' THEN false
    WHEN f.key<>'year' THEN jsonb_typeof(f.value)<>'string' OR length(f.value#>>'{}')>100 OR f.value#>>'{}' ~ '[[:cntrl:]]'
    WHEN f.value::text !~ '^[0-9]{4}$' THEN true
    ELSE f.value::text::integer NOT BETWEEN 1886 AND 2100 END)
  OR nullif(btrim(p_vehicle->>'make'),'') IS NULL THEN RAISE EXCEPTION 'Vehicle details are not accepted' USING ERRCODE='22023'; END IF;
 clean:=jsonb_build_object('year',(p_vehicle->>'year')::integer,'make',btrim(p_vehicle->>'make'),'model',nullif(btrim(p_vehicle->>'model'),''),
  'color',nullif(btrim(p_vehicle->>'color'),''),'plate',nullif(btrim(p_vehicle->>'plate'),''));
 request:=jsonb_build_object('customer_id',p_customer,'customer_updated_at',p_customer_updated_at,'reviewed_revision',p_revision,'added_vehicle',clean);

 SELECT * INTO previous FROM public.lead_workflow_transitions WHERE command_id=p_command;
 IF previous.id IS NOT NULL THEN
  IF previous.reason<>'vehicle_confirmed' OR previous.shop_id IS DISTINCT FROM p_shop OR previous.workflow_id IS DISTINCT FROM p_workflow
   OR previous.actor_id IS DISTINCT FROM auth.uid() OR previous.decision-ARRAY['vehicle_id','snapshot'] IS DISTINCT FROM request THEN RAISE EXCEPTION 'Command conflict' USING ERRCODE='PT409'; END IF;
  RETURN jsonb_build_object('status','already_recorded','workflow_id',p_workflow,'vehicle_id',previous.decision->>'vehicle_id');
 END IF;

 SELECT * INTO w FROM public.lead_workflows WHERE shop_id=p_shop AND id=p_workflow FOR UPDATE;
 IF w.id IS NULL THEN RAISE EXCEPTION 'Workflow unavailable' USING ERRCODE='42501'; END IF;
 IF w.revision<>p_revision OR w.state<>'identity_linked' OR w.customer_id IS NULL OR w.customer_id IS DISTINCT FROM p_customer THEN RAISE EXCEPTION 'Review changed' USING ERRCODE='PT409'; END IF;
 SELECT * INTO c FROM public.customers WHERE shop_id=p_shop AND id=p_customer FOR UPDATE;
 IF c.id IS NULL OR c.updated_at IS DISTINCT FROM p_customer_updated_at THEN RAISE EXCEPTION 'Customer changed' USING ERRCODE='PT409'; END IF;
 -- Same make, model and year is the same vehicle unless a new plate says otherwise.
 IF EXISTS(SELECT 1 FROM public.vehicles x WHERE x.shop_id=p_shop AND x.customer_id=c.id
   AND lower(btrim(x.make))=lower(clean->>'make') AND lower(coalesce(btrim(x.model),''))=lower(coalesce(clean->>'model',''))
   AND x.year IS NOT DISTINCT FROM (clean->>'year')::integer
   AND (clean->>'plate' IS NULL OR upper(regexp_replace(x.plate,'[^A-Za-z0-9]','','g'))=upper(regexp_replace(clean->>'plate','[^A-Za-z0-9]','','g'))))
 THEN RAISE EXCEPTION 'Vehicle is already on file' USING ERRCODE='PT409'; END IF;

 INSERT INTO public.vehicles(shop_id,customer_id,year,make,model,color,plate)
 VALUES(p_shop,c.id,(clean->>'year')::integer,clean->>'make',clean->>'model',clean->>'color',clean->>'plate') RETURNING * INTO v;
 snapshot:=jsonb_build_object('id',v.id,'customer_id',v.customer_id,'year',v.year,'make',v.make,'model',v.model,'color',v.color,'plate',v.plate,'updated_at',v.updated_at);
 INSERT INTO public.lead_workflow_transitions(shop_id,workflow_id,envelope_id,from_state,to_state,revision,reason,received_at,actor_id,command_id,decision)
 VALUES(p_shop,w.id,NULL,w.state,w.state,w.revision+1,'vehicle_confirmed',clock_timestamp(),auth.uid(),p_command,request||jsonb_build_object('vehicle_id',v.id,'snapshot',snapshot));
 UPDATE public.lead_workflows SET vehicle_id=v.id,vehicle_snapshot=snapshot,revision=w.revision+1,updated_at=clock_timestamp() WHERE shop_id=p_shop AND id=w.id;
 RETURN jsonb_build_object('status','added','workflow_id',w.id,'vehicle_id',v.id);
END $$;

-- Once an inquiry has both a lead and a confirmed vehicle, the lead names that
-- vehicle, whichever came first. A vehicle set on the lead some other way is kept.
CREATE FUNCTION public.carry_intake_vehicle_to_lead() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 UPDATE public.leads l SET vehicle_id=NEW.vehicle_id,updated_at=clock_timestamp()
 WHERE l.shop_id=NEW.shop_id AND l.id=NEW.lead_id AND l.customer_id=NEW.customer_id AND l.vehicle_id IS DISTINCT FROM NEW.vehicle_id
  AND (l.vehicle_id IS NULL OR EXISTS(SELECT 1 FROM public.lead_workflow_transitions t
   WHERE t.shop_id=NEW.shop_id AND t.workflow_id=NEW.id AND t.reason='vehicle_confirmed' AND t.decision->>'vehicle_id'=l.vehicle_id::text));
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.carry_intake_vehicle_to_lead() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER carry_intake_vehicle_to_lead AFTER UPDATE OF vehicle_id,lead_id ON public.lead_workflows
 FOR EACH ROW WHEN (NEW.vehicle_id IS NOT NULL AND NEW.lead_id IS NOT NULL) EXECUTE FUNCTION public.carry_intake_vehicle_to_lead();

REVOKE ALL ON FUNCTION public.read_intake_pipeline(uuid,uuid,integer),
 public.file_intake_lead(uuid,uuid,integer,uuid,uuid,uuid[],uuid),
 public.add_intake_vehicle(uuid,uuid,integer,uuid,timestamptz,jsonb,uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.read_intake_pipeline(uuid,uuid,integer),
 public.file_intake_lead(uuid,uuid,integer,uuid,uuid,uuid[],uuid),
 public.add_intake_vehicle(uuid,uuid,integer,uuid,timestamptz,jsonb,uuid) TO authenticated;

COMMENT ON FUNCTION public.file_intake_lead(uuid,uuid,integer,uuid,uuid,uuid[],uuid) IS
 'Owner files a linked inquiry as one lead or connects one the customer already has; no consent or transport effect.';

COMMIT;
