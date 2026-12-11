BEGIN;

-- Owner-connected Meta Lead Ads pages. The binding stays the only tenant key:
-- one page, one shop. The page token is stored encrypted by the application and
-- is readable only by the service role. Timestamps are evidence, not settings:
--   subscription_verified_at  Meta itself listed this app on the page's leadgen feed
--   last_details_at           a lead's contact details were read and stored
--   last_details_error_at     the newest attempt to read them failed
ALTER TABLE public.meta_lead_page_bindings
 ADD COLUMN page_name text CHECK (page_name IS NULL OR length(page_name) BETWEEN 1 AND 200),
 ADD COLUMN page_token_enc text CHECK (page_token_enc IS NULL OR length(page_token_enc) BETWEEN 1 AND 4096),
 ADD COLUMN connected_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 ADD COLUMN subscription_verified_at timestamptz,
 ADD COLUMN last_details_at timestamptz,
 ADD COLUMN last_details_error_at timestamptz;

-- page_id and shop_id stay immutable: a page moves shops only by disconnecting.
-- The table-wide UPDATE that default privileges may have left is taken away first.
REVOKE UPDATE ON public.meta_lead_page_bindings FROM service_role;
GRANT UPDATE (page_name,page_token_enc,connected_by,subscription_verified_at,last_details_at,last_details_error_at)
 ON public.meta_lead_page_bindings TO service_role;

-- The same owner-reviewed acceptance now also takes a Meta lead whose contact
-- details were retrieved. Identifiers alone still fail "Contact details require
-- review". No consent, message or provider effect is added.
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
  OR (w.channel,w.provider) NOT IN (('website_form','public_website_form'),('meta','meta_lead_ads'))
 THEN RAISE EXCEPTION 'Review changed; refresh required' USING ERRCODE='PT409'; END IF;

 SELECT * INTO e FROM public.lead_intake_envelopes
 WHERE shop_id=p_shop AND workflow_id=w.id AND id=w.last_envelope_id FOR SHARE;
 IF e.id IS NULL THEN RAISE EXCEPTION 'Intake evidence unavailable' USING ERRCODE='42501'; END IF;
 clean_name:=coalesce(nullif(btrim(e.payload->>'display_name'),''),CASE w.channel WHEN 'meta' THEN 'Facebook lead' ELSE 'Website inquiry' END);
 clean_phone:=public.canonical_contact_destination('sms',e.payload->>'phone');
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
 VALUES(v_lead_id,p_shop,v_customer_id,clean_name,coalesce(clean_phone,''),nullif(e.payload->>'vehicle_text',''),notes,'new','new',CASE w.channel WHEN 'meta' THEN 'meta_lead_ads' ELSE 'website_form' END,clock_timestamp());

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
 'Owner-reviewed website or Meta intake to one customer and one lead; no consent or transport effect.';

COMMIT;
