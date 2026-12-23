BEGIN;

-- 1. Marketing opt-in -------------------------------------------------------
-- A person can say yes on the shop's website form, and an owner can record a yes
-- or a no they were given. Either way it is bound to one channel and one exact
-- destination. STOP, suppression and do-not-contact always win over a yes.

-- What a visitor ticked, kept apart from the inquiry so the inquiry payload and
-- its replay rules do not change. It is permission for nobody until the owner has
-- said who the inquiry is from.
CREATE TABLE public.marketing_opt_ins (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
 workflow_id uuid NOT NULL,
 envelope_id uuid NOT NULL UNIQUE,
 form_id uuid NOT NULL,
 wording_version text NOT NULL CHECK(wording_version ~ '^[a-z0-9-]{1,32}$'),
 phone text,
 email text,
 given_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(phone IS NOT NULL OR email IS NOT NULL),
 FOREIGN KEY(shop_id,workflow_id) REFERENCES public.lead_workflows(shop_id,id) ON DELETE CASCADE
);
CREATE INDEX marketing_opt_ins_workflow ON public.marketing_opt_ins(shop_id,workflow_id);

-- Append-only: what the owner recorded, how they were told, and when.
CREATE TABLE public.marketing_choice_events (
 id uuid PRIMARY KEY,
 shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
 customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
 channel text NOT NULL CHECK(channel IN ('sms','email')),
 destination text NOT NULL,
 agreed boolean NOT NULL,
 method text CHECK(method IN ('signed_form','online_form','their_message','in_person')),
 actor_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(agreed = (method IS NOT NULL)),
 -- A spoken yes is not enough for marketing texts.
 CHECK(NOT(channel='sms' AND method='in_person'))
);
CREATE INDEX marketing_choice_events_customer ON public.marketing_choice_events(shop_id,customer_id,channel,created_at DESC);

ALTER TABLE public.marketing_opt_ins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_choice_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.marketing_opt_ins,public.marketing_choice_events FROM PUBLIC,anon,authenticated,service_role;

-- The public form's opt-in. Same acceptance, limits and replay as an ordinary
-- submission, in one transaction. Only the first acceptance can carry a yes, so
-- replaying an old inquiry with a box ticked records nothing.
CREATE FUNCTION public.submit_public_intake_form_opt_in(p_form uuid,p_origin text,p_submission uuid,p_payload jsonb,p_wording text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb; e public.lead_intake_envelopes; event_key text:=p_form::text||':'||p_submission::text; seen boolean; v_phone text; v_email text;
BEGIN
 IF p_wording IS NULL OR p_wording !~ '^[a-z0-9-]{1,32}$' THEN RAISE EXCEPTION 'Invalid opt-in' USING ERRCODE='22023'; END IF;
 -- Serialize with a concurrent first delivery of the same submission.
 PERFORM pg_catalog.pg_advisory_xact_lock(48102,pg_catalog.hashtext(event_key));
 seen:=EXISTS(SELECT 1 FROM public.lead_intake_envelopes WHERE provider='public_website_form' AND provider_event_id=event_key);
 result:=public.submit_public_intake_form(p_form,p_origin,p_submission,p_payload);
 IF seen OR result->>'accepted' IS DISTINCT FROM 'true' THEN RETURN result; END IF;
 SELECT * INTO e FROM public.lead_intake_envelopes WHERE provider='public_website_form' AND provider_event_id=event_key;
 v_phone:=public.canonical_contact_destination('sms',public.intake_contact_phone(e.payload->>'phone'));
 v_email:=public.canonical_contact_destination('email',e.payload->>'email');
 IF e.id IS NOT NULL AND (v_phone IS NOT NULL OR v_email IS NOT NULL)
  AND NOT EXISTS(SELECT 1 FROM public.public_intake_form_tests t WHERE t.id=p_submission AND t.form_id=p_form) THEN
  INSERT INTO public.marketing_opt_ins(shop_id,workflow_id,envelope_id,form_id,wording_version,phone,email,given_at)
  VALUES(e.shop_id,e.workflow_id,e.id,p_form,p_wording,v_phone,v_email,e.received_at);
 END IF;
 RETURN result;
END $$;

-- The owner's identity decision is what turns a ticked box into permission, for
-- that customer's own current phone or email only. Undoing the decision takes back
-- exactly what it granted.
CREATE FUNCTION public.apply_marketing_opt_in() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.marketing_opt_ins; c public.customers; ch text; dest text; origin text;
BEGIN
 SELECT * INTO o FROM public.marketing_opt_ins WHERE shop_id=NEW.shop_id AND workflow_id=NEW.id ORDER BY given_at,id LIMIT 1;
 IF o.id IS NULL THEN RETURN NULL; END IF;
 origin:='website_form:'||o.id::text;
 IF OLD.customer_id IS NOT NULL THEN
  UPDATE public.customer_channel_permissions SET marketing_consent_at=NULL,consent_source=NULL
  WHERE shop_id=NEW.shop_id AND customer_id=OLD.customer_id AND consent_source=origin;
 END IF;
 IF NEW.customer_id IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO c FROM public.customers WHERE shop_id=NEW.shop_id AND id=NEW.customer_id;
 IF c.id IS NULL OR c.do_not_contact IS DISTINCT FROM false THEN RETURN NULL; END IF;
 FOREACH ch IN ARRAY ARRAY['sms','email'] LOOP
  dest:=CASE ch WHEN 'sms' THEN o.phone ELSE o.email END;
  CONTINUE WHEN dest IS NULL OR dest IS DISTINCT FROM public.canonical_contact_destination(ch,CASE ch WHEN 'sms' THEN c.phone ELSE c.email END);
  CONTINUE WHEN ch='sms' AND c.sms_opted_out_at IS NOT NULL;
  -- A no recorded after the box was ticked is newer than the yes.
  CONTINUE WHEN EXISTS(SELECT 1 FROM public.marketing_choice_events m WHERE m.shop_id=NEW.shop_id AND m.customer_id=c.id
   AND m.channel=ch AND m.destination=dest AND NOT m.agreed AND m.created_at>=o.given_at);
  INSERT INTO public.customer_channel_permissions(shop_id,customer_id,channel,destination,marketing_consent_at,consent_source)
  VALUES(NEW.shop_id,c.id,ch,dest,o.given_at,origin)
  ON CONFLICT(shop_id,customer_id,channel,destination) DO UPDATE SET marketing_consent_at=EXCLUDED.marketing_consent_at,consent_source=EXCLUDED.consent_source
  WHERE customer_channel_permissions.suppressed_at IS NULL AND customer_channel_permissions.marketing_consent_at IS NULL;
 END LOOP;
 RETURN NULL;
END $$;
CREATE TRIGGER apply_marketing_opt_in AFTER UPDATE OF customer_id ON public.lead_workflows
 FOR EACH ROW WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id) EXECUTE FUNCTION public.apply_marketing_opt_in();

-- The owner records what a customer told them. A yes names how it was given.
CREATE FUNCTION public.record_marketing_choice(p_shop uuid,p_customer uuid,p_channel text,p_destination text,p_agreed boolean,p_method text,p_command uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.customers; dest text; previous public.marketing_choice_events; blocked boolean;
BEGIN
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) OR NOT EXISTS(
  SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND role='owner' AND active
 ) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 IF p_command IS NULL OR p_agreed IS NULL OR p_channel IS NULL OR p_channel NOT IN ('sms','email') OR p_agreed<>(p_method IS NOT NULL)
  OR (p_method IS NOT NULL AND p_method NOT IN ('signed_form','online_form','their_message','in_person'))
  OR (p_channel='sms' AND p_method IS NOT DISTINCT FROM 'in_person')
 THEN RAISE EXCEPTION 'Invalid choice' USING ERRCODE='22023'; END IF;
 SELECT * INTO previous FROM public.marketing_choice_events WHERE id=p_command;
 IF previous.id IS NOT NULL THEN
  IF (previous.shop_id,previous.customer_id,previous.channel,previous.agreed,previous.actor_id) IS DISTINCT FROM (p_shop,p_customer,p_channel,p_agreed,auth.uid())
  THEN RAISE EXCEPTION 'Command conflict' USING ERRCODE='PT409'; END IF;
  RETURN jsonb_build_object('status','already_recorded');
 END IF;
 SELECT * INTO c FROM public.customers WHERE shop_id=p_shop AND id=p_customer FOR UPDATE;
 IF c.id IS NULL THEN RAISE EXCEPTION 'Customer unavailable' USING ERRCODE='42501'; END IF;
 dest:=public.canonical_contact_destination(p_channel,CASE p_channel WHEN 'sms' THEN c.phone ELSE c.email END);
 -- Bound to the number or address the owner was looking at.
 IF dest IS NULL OR dest IS DISTINCT FROM p_destination THEN RAISE EXCEPTION 'Contact details changed' USING ERRCODE='PT409'; END IF;
 blocked:=c.do_not_contact IS DISTINCT FROM false OR (p_channel='sms' AND c.sms_opted_out_at IS NOT NULL) OR EXISTS(
  SELECT 1 FROM public.customer_channel_permissions p WHERE p.shop_id=p_shop AND p.customer_id=c.id AND p.channel=p_channel AND p.destination=dest AND p.suppressed_at IS NOT NULL);
 IF p_agreed AND blocked THEN RAISE EXCEPTION 'Customer asked to stop' USING ERRCODE='PT403'; END IF;
 INSERT INTO public.marketing_choice_events(id,shop_id,customer_id,channel,destination,agreed,method,actor_id)
 VALUES(p_command,p_shop,c.id,p_channel,dest,p_agreed,p_method,auth.uid());
 INSERT INTO public.customer_channel_permissions(shop_id,customer_id,channel,destination,marketing_consent_at,consent_source)
 VALUES(p_shop,c.id,p_channel,dest,CASE WHEN p_agreed THEN clock_timestamp() END,CASE WHEN p_agreed THEN 'owner_recorded:'||p_command::text END)
 ON CONFLICT(shop_id,customer_id,channel,destination) DO UPDATE SET marketing_consent_at=EXCLUDED.marketing_consent_at,consent_source=EXCLUDED.consent_source;
 RETURN jsonb_build_object('status','recorded');
END $$;

CREATE FUNCTION public.read_marketing_choices(p_shop uuid,p_customer uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.customers; ch text; dest text; p public.customer_channel_permissions; last_no timestamptz; out jsonb:='[]'::jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) OR NOT EXISTS(
  SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND role='owner' AND active
 ) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 SELECT * INTO c FROM public.customers WHERE shop_id=p_shop AND id=p_customer;
 IF c.id IS NULL THEN RAISE EXCEPTION 'Customer unavailable' USING ERRCODE='42501'; END IF;
 FOREACH ch IN ARRAY ARRAY['sms','email'] LOOP
  dest:=public.canonical_contact_destination(ch,CASE ch WHEN 'sms' THEN c.phone ELSE c.email END);
  p:=NULL; last_no:=NULL;
  IF dest IS NOT NULL THEN
   SELECT * INTO p FROM public.customer_channel_permissions q WHERE q.shop_id=p_shop AND q.customer_id=c.id AND q.channel=ch AND q.destination=dest;
   SELECT m.created_at INTO last_no FROM public.marketing_choice_events m WHERE m.shop_id=p_shop AND m.customer_id=c.id AND m.channel=ch AND m.destination=dest AND NOT m.agreed ORDER BY m.created_at DESC LIMIT 1;
  END IF;
  out:=out||jsonb_build_object('channel',ch,'destination',dest,
   'state',CASE WHEN dest IS NULL THEN 'no_contact'
    WHEN c.do_not_contact IS DISTINCT FROM false OR (ch='sms' AND c.sms_opted_out_at IS NOT NULL) OR p.suppressed_at IS NOT NULL THEN 'stopped'
    WHEN p.marketing_consent_at IS NOT NULL THEN 'yes' WHEN last_no IS NOT NULL THEN 'no' ELSE 'not_asked' END,
   'at',CASE WHEN p.marketing_consent_at IS NOT NULL THEN p.marketing_consent_at ELSE last_no END,
   'source',CASE split_part(coalesce(p.consent_source,''),':',1) WHEN 'website_form' THEN 'website_form' WHEN 'owner_recorded' THEN 'owner' WHEN 'sms_keyword' THEN 'their_text' ELSE NULL END);
 END LOOP;
 RETURN out;
END $$;

-- 2. New-lead alerts --------------------------------------------------------
-- One operational email to the owner for each new inquiry. It carries no customer
-- details. The runtime also requires a configured sender before claiming anything.
CREATE TABLE public.new_lead_alerts (
 workflow_id uuid PRIMARY KEY,
 shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
 recipient_email text NOT NULL,
 sender_email text NOT NULL,
 state text NOT NULL CHECK(state IN ('claimed','accepted','retry','unknown','failed')),
 attempts integer NOT NULL DEFAULT 1 CHECK(attempts BETWEEN 1 AND 3),
 claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 next_attempt_at timestamptz,
 provider_id text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(shop_id,workflow_id) REFERENCES public.lead_workflows(shop_id,id) ON DELETE CASCADE
);
CREATE INDEX new_lead_alerts_shop ON public.new_lead_alerts(shop_id,created_at DESC);
ALTER TABLE public.new_lead_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.new_lead_alerts FROM PUBLIC,anon,authenticated,service_role;

-- Claims the next due alert in any shop. Alerts are on unless the owner turned
-- notifications off, and wait out quiet hours in the shop's own zone.
CREATE FUNCTION public.claim_new_lead_alert(p_sender text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE pick record; job public.new_lead_alerts;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Worker unavailable' USING ERRCODE='42501'; END IF;
 IF p_sender IS NULL OR public.canonical_contact_destination('email',p_sender) IS DISTINCT FROM p_sender THEN RAISE EXCEPTION 'Sender unavailable' USING ERRCODE='22023'; END IF;
 -- An interrupted send may have gone out. It is never sent again.
 UPDATE public.new_lead_alerts SET state='unknown' WHERE state='claimed' AND claimed_at<clock_timestamp()-interval '10 minutes';
 SELECT w.id,w.shop_id,w.channel,s.name AS shop_name,public.canonical_contact_destination('email',u.email) AS recipient INTO pick
 FROM public.lead_workflows w
 JOIN public.shops s ON s.id=w.shop_id
 JOIN public.shop_memberships m ON m.shop_id=s.id AND m.user_id=s.owner_id AND m.role='owner' AND m.active
 JOIN auth.users u ON u.id=s.owner_id AND u.email_confirmed_at IS NOT NULL
 LEFT JOIN public.manager_notification_settings n ON n.shop_id=s.id
 LEFT JOIN public.new_lead_alerts a ON a.workflow_id=w.id
 CROSS JOIN LATERAL (SELECT
  extract(hour FROM clock_timestamp() AT TIME ZONE coalesce(n.timezone,(SELECT z.name FROM pg_catalog.pg_timezone_names z WHERE z.name=s.timezone),'UTC'))::integer AS hour,
  coalesce(n.quiet_start,21) AS qs,coalesce(n.quiet_end,8) AS qe) t
 WHERE w.state='identity_review' AND w.channel IN ('website_form','meta','sms')
  AND w.created_at>clock_timestamp()-interval '24 hours'
  AND (a.workflow_id IS NULL OR (a.state='retry' AND a.next_attempt_at<=clock_timestamp() AND a.sender_email=p_sender))
  AND coalesce(n.mode,'immediate')<>'off'
  AND NOT ((t.qs<t.qe AND t.hour>=t.qs AND t.hour<t.qe) OR (t.qs>t.qe AND (t.hour>=t.qs OR t.hour<t.qe)))
  AND public.canonical_contact_destination('email',u.email) IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM public.public_intake_form_tests x JOIN public.lead_intake_envelopes e
   ON e.provider='public_website_form' AND e.provider_event_id=x.form_id::text||':'||x.id::text
   WHERE x.shop_id=w.shop_id AND e.workflow_id=w.id)
  -- A flooded form must not flood the owner's inbox.
  AND (SELECT count(*) FROM public.new_lead_alerts r WHERE r.shop_id=w.shop_id AND r.created_at>clock_timestamp()-interval '1 hour')<20
 ORDER BY w.created_at,w.id LIMIT 1 FOR UPDATE OF w SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO public.new_lead_alerts(workflow_id,shop_id,recipient_email,sender_email,state)
 VALUES(pick.id,pick.shop_id,pick.recipient,p_sender,'claimed')
 ON CONFLICT(workflow_id) DO UPDATE SET state='claimed',attempts=new_lead_alerts.attempts+1,claimed_at=clock_timestamp(),next_attempt_at=NULL,recipient_email=EXCLUDED.recipient_email
 RETURNING * INTO job;
 RETURN jsonb_build_object('id',job.workflow_id,'shop_id',job.shop_id,'shop_name',pick.shop_name,'channel',pick.channel,
  'recipient_email',job.recipient_email,'sender_email',job.sender_email,'attempts',job.attempts);
END $$;

CREATE FUNCTION public.finish_new_lead_alert(p_id uuid,p_attempt integer,p_outcome text,p_provider_id text DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE job public.new_lead_alerts;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Worker unavailable' USING ERRCODE='42501'; END IF;
 IF p_outcome IS NULL OR p_outcome NOT IN ('accepted','retry','unknown','failed') THEN RAISE EXCEPTION 'Invalid result' USING ERRCODE='22023'; END IF;
 SELECT * INTO job FROM public.new_lead_alerts WHERE workflow_id=p_id FOR UPDATE;
 IF job.workflow_id IS NULL OR job.state<>'claimed' OR job.attempts IS DISTINCT FROM p_attempt THEN RETURN false; END IF;
 UPDATE public.new_lead_alerts SET
  state=CASE WHEN p_outcome='retry' AND attempts>=3 THEN 'failed' ELSE p_outcome END,
  provider_id=CASE WHEN p_outcome='accepted' THEN left(p_provider_id,200) END,
  next_attempt_at=CASE WHEN p_outcome='retry' AND attempts<3 THEN clock_timestamp()+interval '5 minutes'*attempts END
 WHERE workflow_id=p_id;
 RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.apply_marketing_opt_in() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.submit_public_intake_form_opt_in(uuid,text,uuid,jsonb,text),public.claim_new_lead_alert(text),public.finish_new_lead_alert(uuid,integer,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_public_intake_form_opt_in(uuid,text,uuid,jsonb,text),public.claim_new_lead_alert(text),public.finish_new_lead_alert(uuid,integer,text,text) TO service_role;
REVOKE ALL ON FUNCTION public.record_marketing_choice(uuid,uuid,text,text,boolean,text,uuid),public.read_marketing_choices(uuid,uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.record_marketing_choice(uuid,uuid,text,text,boolean,text,uuid),public.read_marketing_choices(uuid,uuid) TO authenticated;
COMMIT;
