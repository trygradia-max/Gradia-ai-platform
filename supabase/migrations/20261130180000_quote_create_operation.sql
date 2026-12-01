BEGIN;

-- quote.create is a separate money capability. Creating a draft never grants
-- send, discount or booking authority. Historical policy snapshots stay valid.
CREATE OR REPLACE FUNCTION public.control_validate_draft(p_definition jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE k text; v jsonb; entry record; allowed text[];
BEGIN
 IF p_definition IS NULL OR jsonb_typeof(p_definition)<>'object' THEN RETURN false; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(p_definition))<>9 OR NOT p_definition ?& ARRAY['enabled','workspaceDefault','workspaceCeiling','locationCeiling','connectorCeilings','actionGrants','roleCeilings','riskCeilings','exceptionCeilings'] THEN RETURN false; END IF;
 IF jsonb_typeof(p_definition->'enabled')<>'boolean' THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['workspaceDefault','workspaceCeiling','locationCeiling'] LOOP
  v:=p_definition->k;
  IF v='null'::jsonb AND k<>'workspaceCeiling' THEN CONTINUE; END IF;
  IF jsonb_typeof(v)<>'string' OR NOT (v #>> '{}')=ANY(ARRAY['off','read','suggest','approval','autonomous']) THEN RETURN false; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['connectorCeilings','actionGrants','roleCeilings','riskCeilings','exceptionCeilings'] LOOP
  v:=p_definition->k;
  IF jsonb_typeof(v)<>'object' THEN RETURN false; END IF;
  allowed:=CASE k
   WHEN 'connectorCeilings' THEN ARRAY['crm','sms','email','voice','calendar','memory','internal','website','meta']
   WHEN 'actionGrants' THEN ARRAY['crm.read','history.read','menu.read','availability.read','draft.private','memory.propose','intake.capture','identity.deduplicate','identity.review','customer.merge','sms.reply','sms.qualify','sms.nurture','email.reply','email.qualify','email.nurture','voice.inbound','voice.outbound','quote.create','quote.send','booking.create','quote.discount','booking.reschedule','booking.cancel','sms.confirm','sms.remind','sms.followup','email.confirm','email.remind','email.followup','crm.edit','assignment.change','pipeline.change','pipeline.mechanical','evidence.record','memory.publish.customer','memory.publish.shop','manager.notify','campaign.send']
   WHEN 'roleCeilings' THEN ARRAY['owner','manager','staff']
   WHEN 'riskCeilings' THEN ARRAY['routine','elevated','high']
   WHEN 'exceptionCeilings' THEN ARRAY['unknown_identity','stale_calendar','outside_hours','price_exception'] END;
  FOR entry IN SELECT * FROM jsonb_each(v) LOOP
   IF NOT entry.key=ANY(allowed) THEN RETURN false; END IF;
   IF entry.value='null'::jsonb THEN CONTINUE; END IF;
   IF jsonb_typeof(entry.value)<>'string' OR NOT (entry.value #>> '{}')=ANY(ARRAY['off','read','suggest','approval','autonomous']) THEN RETURN false; END IF;
  END LOOP;
 END LOOP;
 RETURN true;
END $$;

CREATE OR REPLACE FUNCTION public.control_pending_mode(p_definition jsonb,p_type text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE operations text[]; connector text; op text; selected text; cap text; ceiling text;
 rank integer:=5; r integer; modes text[]:=ARRAY['off','read','suggest','approval','autonomous'];
BEGIN
 IF NOT public.control_validate_draft(p_definition) THEN RETURN 'off'; END IF;
 IF p_definition->'enabled'<>'true'::jsonb THEN RETURN 'off'; END IF;
 CASE p_type
 WHEN 'update_customer' THEN connector:='crm';operations:=ARRAY['crm.edit'];
 WHEN 'resolve_customer' THEN connector:='crm';operations:=ARRAY['identity.review'];
 WHEN 'record_interaction' THEN connector:='memory';operations:=ARRAY['memory.publish.customer','memory.publish.shop'];
 WHEN 'create_lead' THEN connector:='crm';operations:=ARRAY['intake.capture'];
 WHEN 'add_note' THEN connector:='crm';operations:=ARRAY['crm.edit'];
 WHEN 'send_sms' THEN connector:='sms';operations:=ARRAY['sms.reply','sms.qualify','sms.nurture','sms.confirm','sms.remind','sms.followup'];
 WHEN 'send_email' THEN connector:='email';operations:=ARRAY['email.reply','email.qualify','email.nurture','email.confirm','email.remind','email.followup'];
 WHEN 'book_appointment' THEN connector:='calendar';operations:=ARRAY['booking.create'];
 WHEN 'reschedule_appointment' THEN connector:='calendar';operations:=ARRAY['booking.reschedule'];
 WHEN 'cancel_appointment' THEN connector:='calendar';operations:=ARRAY['booking.cancel'];
 WHEN 'create_quote' THEN
  connector:='crm';
  -- Old snapshots had no quote.create key. Preserve their exact old effective
  -- rule until the owner publishes the new distinct grant.
  IF p_definition->'actionGrants' ? 'quote.create' THEN
   operations:=ARRAY['quote.create'];
  ELSE
   operations:=ARRAY['quote.send','quote.discount'];
  END IF;
 ELSE RETURN 'off'; END CASE;
 FOREACH op IN ARRAY operations LOOP
  selected:=coalesce(p_definition->'actionGrants'->>op,p_definition->>'workspaceDefault','approval');
  IF selected='autonomous' AND (p_definition->'actionGrants'->>op) IS DISTINCT FROM 'autonomous' THEN selected:='approval'; END IF;
  rank:=least(rank,array_position(modes,selected));
 END LOOP;
 FOREACH ceiling IN ARRAY ARRAY[p_definition->>'workspaceCeiling',p_definition->>'locationCeiling',p_definition->'connectorCeilings'->>connector,p_definition->'roleCeilings'->>'owner'] LOOP
  IF ceiling IS NOT NULL THEN rank:=least(rank,array_position(modes,ceiling)); END IF;
 END LOOP;
 FOR cap IN SELECT value #>> '{}' FROM jsonb_each(p_definition->'riskCeilings') UNION ALL SELECT value #>> '{}' FROM jsonb_each(p_definition->'exceptionCeilings') LOOP
  IF cap IS NOT NULL THEN r:=array_position(modes,cap);rank:=least(rank,r); END IF;
 END LOOP;
 IF p_type IN ('book_appointment','reschedule_appointment','cancel_appointment','create_quote','create_lead','update_customer','resolve_customer','record_interaction') THEN rank:=least(rank,4); END IF;
 RETURN coalesce(modes[rank],'off');
END $$;

REVOKE ALL ON FUNCTION public.control_validate_draft(jsonb), public.control_pending_mode(jsonb,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.control_pending_mode(jsonb,text) TO authenticated,service_role;

COMMIT;
