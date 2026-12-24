BEGIN;
-- Gradia does the work (founder, 2026-12-24): one switch per shop instead of a choice on every follow-up.
-- run_mode NULL: not released to this shop, everything behaves as before. 'run': Gradia finishes routine work by
-- itself and asks about the rest. 'paused': it still prepares everything, and a person approves each one.
-- Only Gradia releases it to a shop; after that the owner starts and pauses it.
ALTER TABLE public.shops
 ADD COLUMN run_mode text CHECK (run_mode IN ('run','paused')),
 -- Nothing prepared before this moment is ever sent by itself.
 ADD COLUMN run_since timestamptz,
 -- A demonstration shop. Its messages are recorded in the shop and never handed to a carrier or mailbox.
 ADD COLUMN is_demo boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT shops_run_since CHECK (run_mode IS DISTINCT FROM 'run' OR run_since IS NOT NULL);
-- What stopped Gradia from finishing one by itself, in words for the owner, and how many times it tried.
ALTER TABLE public.pending_actions
 ADD COLUMN run_attempts integer NOT NULL DEFAULT 0 CHECK (run_attempts>=0),
 ADD COLUMN run_note text CHECK (length(run_note)<=500);

-- The existing guard, carried over in full, plus the three new columns.
CREATE OR REPLACE FUNCTION public.shops_protected_columns_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
 v_col text;
BEGIN
 IF current_user NOT IN ('authenticated','anon') THEN
  RETURN NEW;
 END IF;

 IF TG_OP='INSERT' THEN
  -- credit_period_start defaults to now(), which is the transaction timestamp the default
  -- was just evaluated with; any other value was supplied by the caller.
  v_col := CASE
   WHEN NEW.plan IS DISTINCT FROM 'free' THEN 'plan'
   WHEN NEW.tier IS DISTINCT FROM 'core' THEN 'tier'
   WHEN NEW.stripe_customer_id IS NOT NULL THEN 'stripe_customer_id'
   WHEN NEW.voice_addon IS DISTINCT FROM false THEN 'voice_addon'
   WHEN NEW.voice_addon_ended_at IS NOT NULL THEN 'voice_addon_ended_at'
   WHEN NEW.stripe_subscription_id IS NOT NULL THEN 'stripe_subscription_id'
   WHEN NEW.credit_period_start IS DISTINCT FROM now() THEN 'credit_period_start'
   WHEN NEW.stripe_account_id IS NOT NULL THEN 'stripe_account_id'
   WHEN NEW.stripe_charges_enabled IS DISTINCT FROM false THEN 'stripe_charges_enabled'
   WHEN NEW.vapi_stale IS DISTINCT FROM false THEN 'vapi_stale'
   WHEN NEW.voice_minutes_budget IS NOT NULL THEN 'voice_minutes_budget'
   WHEN NEW.gradia_number_e164 IS NOT NULL THEN 'gradia_number_e164'
   WHEN NEW.gradia_number_sid IS NOT NULL THEN 'gradia_number_sid'
   WHEN NEW.twilio_subaccount_sid IS NOT NULL THEN 'twilio_subaccount_sid'
   WHEN NEW.twilio_subaccount_token_enc IS NOT NULL THEN 'twilio_subaccount_token_enc'
   WHEN NEW.number_purchase_claim IS NOT NULL THEN 'number_purchase_claim'
   WHEN NEW.number_purchase_claimed_at IS NOT NULL THEN 'number_purchase_claimed_at'
   WHEN NEW.vapi_assistant_id IS NOT NULL THEN 'vapi_assistant_id'
   WHEN NEW.vapi_phone_number_id IS NOT NULL THEN 'vapi_phone_number_id'
   WHEN NEW.voice_live IS DISTINCT FROM false THEN 'voice_live'
   WHEN NEW.voice_test_called_at IS NOT NULL THEN 'voice_test_called_at'
   WHEN NEW.vapi_server_secret_enc IS NOT NULL THEN 'vapi_server_secret_enc'
   WHEN NEW.run_mode IS NOT NULL THEN 'run_mode'
   WHEN NEW.run_since IS NOT NULL THEN 'run_since'
   WHEN NEW.is_demo IS DISTINCT FROM false THEN 'is_demo'
  END;
 ELSE
  v_col := CASE
   WHEN NEW.plan IS DISTINCT FROM OLD.plan THEN 'plan'
   WHEN NEW.tier IS DISTINCT FROM OLD.tier THEN 'tier'
   WHEN NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id THEN 'stripe_customer_id'
   WHEN NEW.voice_addon IS DISTINCT FROM OLD.voice_addon THEN 'voice_addon'
   WHEN NEW.voice_addon_ended_at IS DISTINCT FROM OLD.voice_addon_ended_at THEN 'voice_addon_ended_at'
   WHEN NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id THEN 'stripe_subscription_id'
   WHEN NEW.credit_period_start IS DISTINCT FROM OLD.credit_period_start THEN 'credit_period_start'
   WHEN NEW.stripe_account_id IS DISTINCT FROM OLD.stripe_account_id THEN 'stripe_account_id'
   WHEN NEW.stripe_charges_enabled IS DISTINCT FROM OLD.stripe_charges_enabled THEN 'stripe_charges_enabled'
   WHEN OLD.vapi_stale AND NOT NEW.vapi_stale THEN 'vapi_stale'
   WHEN NEW.voice_minutes_budget IS DISTINCT FROM OLD.voice_minutes_budget THEN 'voice_minutes_budget'
   WHEN NEW.gradia_number_e164 IS DISTINCT FROM OLD.gradia_number_e164 THEN 'gradia_number_e164'
   WHEN NEW.gradia_number_sid IS DISTINCT FROM OLD.gradia_number_sid THEN 'gradia_number_sid'
   WHEN NEW.twilio_subaccount_sid IS DISTINCT FROM OLD.twilio_subaccount_sid THEN 'twilio_subaccount_sid'
   WHEN NEW.twilio_subaccount_token_enc IS DISTINCT FROM OLD.twilio_subaccount_token_enc THEN 'twilio_subaccount_token_enc'
   WHEN NEW.number_purchase_claim IS DISTINCT FROM OLD.number_purchase_claim THEN 'number_purchase_claim'
   WHEN NEW.number_purchase_claimed_at IS DISTINCT FROM OLD.number_purchase_claimed_at THEN 'number_purchase_claimed_at'
   WHEN NEW.vapi_assistant_id IS DISTINCT FROM OLD.vapi_assistant_id THEN 'vapi_assistant_id'
   WHEN NEW.vapi_phone_number_id IS DISTINCT FROM OLD.vapi_phone_number_id THEN 'vapi_phone_number_id'
   WHEN NEW.voice_live IS DISTINCT FROM OLD.voice_live THEN 'voice_live'
   WHEN NEW.voice_test_called_at IS DISTINCT FROM OLD.voice_test_called_at THEN 'voice_test_called_at'
   WHEN NEW.vapi_server_secret_enc IS DISTINCT FROM OLD.vapi_server_secret_enc THEN 'vapi_server_secret_enc'
   WHEN NEW.run_mode IS DISTINCT FROM OLD.run_mode THEN 'run_mode'
   WHEN NEW.run_since IS DISTINCT FROM OLD.run_since THEN 'run_since'
   WHEN NEW.is_demo IS DISTINCT FROM OLD.is_demo THEN 'is_demo'
  END;
 END IF;

 IF v_col IS NOT NULL THEN
  RAISE EXCEPTION 'This shop field is set by Gradia' USING ERRCODE='42501', DETAIL='server_written', HINT=v_col;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.shops_protected_columns_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.shop_run_changes (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
 mode text NOT NULL CHECK (mode IN ('run','paused')),
 actor_id uuid NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX shop_run_changes_shop ON public.shop_run_changes(shop_id,changed_at DESC);
ALTER TABLE public.shop_run_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_run_changes FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.shop_run_changes TO authenticated,service_role;
CREATE POLICY shop_run_changes_owner ON public.shop_run_changes FOR SELECT TO authenticated USING (public.team_is_owner(shop_id));

-- The owner's one switch. Starting again never sends what piled up while it was paused.
CREATE FUNCTION public.set_run_mode(p_shop uuid,p_mode text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE current_mode text;
BEGIN
 IF p_mode IS NULL OR p_mode NOT IN ('run','paused') THEN RAISE EXCEPTION 'Invalid mode' USING ERRCODE='22023'; END IF;
 SELECT run_mode INTO current_mode FROM public.shops WHERE id=p_shop FOR UPDATE;
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 IF current_mode IS NULL THEN RAISE EXCEPTION 'Not available for this shop yet' USING ERRCODE='42501'; END IF;
 IF current_mode=p_mode THEN RETURN p_mode; END IF;
 UPDATE public.shops SET run_mode=p_mode,run_since=CASE WHEN p_mode='run' THEN clock_timestamp() ELSE run_since END WHERE id=p_shop;
 INSERT INTO public.shop_run_changes(shop_id,mode,actor_id) VALUES(p_shop,p_mode,auth.uid());
 RETURN p_mode;
END $$;
REVOKE ALL ON FUNCTION public.set_run_mode(uuid,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.set_run_mode(uuid,text) TO authenticated;

-- The floor under Gradia working by itself. The app decides case by case and can only be stricter than this.
CREATE FUNCTION public.gradia_may_run(p_type text,p_payload jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT p_type IN ('create_lead','send_sms','send_email','book_appointment','create_quote')
  AND coalesce(p_payload->>'source','') NOT IN ('','win_back','mcp','owner_agent','gradia_agent')
  AND coalesce(p_payload->>'needs_owner','false')<>'true'
  AND NOT p_payload ? 'purpose_review';
$$;
REVOKE ALL ON FUNCTION public.gradia_may_run(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.control_claim(p_shop uuid,p_action uuid,p_actor uuid,p_context text,p_expected text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE shop public.shops; action public.pending_actions; revision integer; definition jsonb; location uuid;
 record_id uuid; effective text:='approval'; reason text; allowed boolean:=false; actor_role text; ceiling text;
 modes text[]:=ARRAY['off','read','suggest','approval','autonomous']; call_reason text; grants text[]:='{}'; may boolean:=true; runs boolean:=false;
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
 -- The owner turned Gradia on. It may finish routine work it prepared since then, by itself. A policy that turned
 -- this kind of work off still wins, and moving, cancelling, merging and editing always wait for a person.
 -- An unset switch is a no, never an unknown.
 runs:=coalesce(p_context='automatic' AND shop.run_mode='run' AND public.gradia_may_run(action.action_type::text,action.payload)
  AND action.status::text='pending' AND action.created_at>=shop.run_since AND effective IN ('approval','autonomous'),false);
 IF runs THEN effective:='autonomous'; END IF;
 reason:=CASE
  WHEN call_reason IS NOT NULL THEN call_reason
  WHEN NOT may THEN 'owner_approval_required'
  WHEN effective IN ('off','read','suggest') THEN 'execution_not_permitted'
  WHEN p_context='automatic' AND shop.run_mode IS NOT NULL AND NOT runs THEN 'human_approval_required'
  WHEN runs AND shop.plan::text IS DISTINCT FROM 'active' THEN 'autonomy_entitlement_required'
  WHEN p_context='automatic' AND NOT runs AND revision IS NULL THEN 'explicit_activation_required'
  WHEN p_context='automatic' AND NOT runs AND effective<>'autonomous' THEN 'human_approval_required'
  WHEN p_context='automatic' AND NOT runs AND (shop.plan::text IS DISTINCT FROM 'active' OR shop.voice_addon IS DISTINCT FROM true) THEN 'autonomy_entitlement_required'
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

-- A website or Facebook lead, added by Gradia while it is on. Same checks, same records as the owner's own tap:
-- the existing function runs with the owner as the actor, for this one call only. Someone already on file, a
-- test, or anything from before Gradia was started is left for a person.
CREATE FUNCTION public.accept_intake_lead_running(p_shop uuid,p_workflow uuid,p_revision integer,p_command uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s public.shops; w public.lead_workflows; result jsonb;
 was_claims text:=coalesce(current_setting('request.jwt.claims',true),''); was_sub text:=coalesce(current_setting('request.jwt.claim.sub',true),'');
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Server only' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM public.shops WHERE id=p_shop FOR UPDATE;
 SELECT * INTO w FROM public.lead_workflows WHERE shop_id=p_shop AND id=p_workflow;
 IF s.id IS NULL OR w.id IS NULL OR s.run_mode IS DISTINCT FROM 'run' OR s.plan::text IS DISTINCT FROM 'active'
  OR (w.created_at<s.run_since) IS NOT FALSE OR w.channel NOT IN ('website_form','meta') OR public.intake_is_form_test(p_shop,p_workflow) THEN
  RAISE EXCEPTION 'A person handles this one' USING ERRCODE='PT409';
 END IF;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',s.owner_id,'role','authenticated')::text,true),
  set_config('request.jwt.claim.sub',s.owner_id::text,true);
 result:=public.accept_public_intake_lead(p_shop,p_workflow,p_revision,p_command);
 PERFORM set_config('request.jwt.claims',was_claims,true),set_config('request.jwt.claim.sub',was_sub,true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.accept_intake_lead_running(uuid,uuid,integer,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.accept_intake_lead_running(uuid,uuid,integer,uuid) TO service_role;

-- Which shop a form belongs to, so its lead can be answered right after the visitor has their reply.
CREATE FUNCTION public.public_intake_form_shop(p_form uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT shop_id FROM public.public_intake_forms WHERE id=p_form AND enabled;
$$;
REVOKE ALL ON FUNCTION public.public_intake_form_shop(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.public_intake_form_shop(uuid) TO service_role;

-- Checking in by email with someone who asked through the website or Facebook. Where Gradia runs, that inquiry is
-- good for 10 days, so days 3 and 7 can go out (with the address and unsubscribe link every follow-up carries).
-- Texts keep the 48-hour rule everywhere, and so do shops this isn't released to.
CREATE OR REPLACE FUNCTION public.inquiry_reply_evidence(p_shop uuid,p_customer uuid,p_channel text,p_destination text,p_workflow uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE found uuid; fresh interval:=interval '48 hours';
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' AND NOT (
  public.team_is_owner(p_shop) AND EXISTS(SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND active)
 ) THEN RAISE EXCEPTION 'Inquiry evidence unavailable' USING ERRCODE='42501'; END IF;
 IF p_customer IS NULL OR p_destination IS NULL OR p_channel IS NULL OR p_channel NOT IN ('sms','email') THEN RETURN NULL; END IF;
 IF p_channel='email' AND EXISTS(SELECT 1 FROM public.shops WHERE id=p_shop AND run_mode IS NOT NULL) THEN fresh:=interval '10 days'; END IF;
 -- A registered test can never be linked to a customer, so it can never match.
 SELECT w.id INTO found FROM public.lead_workflows w
 JOIN public.lead_intake_envelopes e ON e.shop_id=w.shop_id AND e.workflow_id=w.id
 WHERE w.shop_id=p_shop AND w.customer_id=p_customer AND w.state='identity_linked'
  AND (w.channel,w.provider) IN (('website_form','public_website_form'),('meta','meta_lead_ads'))
  AND (p_workflow IS NULL OR w.id=p_workflow)
  AND e.received_at<=clock_timestamp() AND e.received_at>clock_timestamp()-fresh
  AND p_destination=CASE p_channel WHEN 'sms' THEN public.intake_contact_phone(e.payload->>'phone')
   ELSE public.canonical_contact_destination('email',e.payload->>'email') END
 ORDER BY e.received_at DESC,w.id LIMIT 1;
 RETURN found;
END $$;

-- Two packages: small shops get 5 people, mid-size shops 20. The old largest one keeps its 20.
CREATE OR REPLACE FUNCTION public.shop_seat_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_tier text; v_used integer; v_max integer;
BEGIN
 IF NOT NEW.active OR NEW.role='owner' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.active AND OLD.shop_id=NEW.shop_id THEN RETURN NEW; END IF;
 SELECT tier INTO v_tier FROM public.shops WHERE id=NEW.shop_id FOR UPDATE;
 v_max := CASE WHEN v_tier IN ('growth','scale') THEN 20 ELSE 5 END;
 SELECT count(*) INTO v_used FROM public.shop_memberships WHERE shop_id=NEW.shop_id AND active AND id IS DISTINCT FROM NEW.id;
 IF v_used >= v_max THEN RAISE EXCEPTION 'Every seat in this package is taken' USING ERRCODE='P0001', DETAIL='seat_limit'; END IF;
 RETURN NEW;
END $$;

COMMIT;
