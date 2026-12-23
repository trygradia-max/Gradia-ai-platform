BEGIN;

-- 1. A job finished from the Team page counts the same as one finished from the calendar.
-- The thank-you, the review request and the next-service date all start from this timeline
-- event, which only the calendar path wrote.
CREATE OR REPLACE FUNCTION public.team_job_progress(p_shop uuid,p_appointment uuid,p_expected text,p_status text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE previous text; v_customer uuid;
BEGIN
 PERFORM public.team_lock(p_shop);
 IF NOT public.team_can_read(p_shop,NULL,p_appointment) OR NOT (public.team_has(p_shop,'jobs.progress') OR EXISTS(SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND active AND role='staff')) THEN
  RAISE EXCEPTION 'Job progress permission required' USING ERRCODE='42501'; END IF;
 SELECT status::text,customer_id INTO previous,v_customer FROM public.appointments WHERE shop_id=p_shop AND id=p_appointment FOR UPDATE;
 IF NOT FOUND OR previous IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Job changed; refresh before updating'; END IF;
 IF NOT ((previous IN ('booked','confirmed') AND p_status='checked_in') OR (previous IN ('checked_in','on_hold') AND p_status='in_progress') OR (previous='in_progress' AND p_status IN ('on_hold','completed'))) THEN
  RAISE EXCEPTION 'This progress transition is not permitted'; END IF;
 UPDATE public.appointments SET status=p_status::public.job_status,updated_at=now() WHERE shop_id=p_shop AND id=p_appointment;
 INSERT INTO public.shop_team_audit(shop_id,actor_id,event,subject_id,details) VALUES(p_shop,auth.uid(),'job_progress',p_appointment,jsonb_build_object('before',previous,'after',p_status));
 INSERT INTO public.interactions(shop_id,customer_id,channel,role,content,metadata)
 VALUES(p_shop,v_customer,'note','system',
  CASE p_status WHEN 'checked_in' THEN 'Vehicle checked in.' WHEN 'in_progress' THEN 'Work started.' WHEN 'on_hold' THEN 'Job put on hold.' ELSE 'Job completed.' END,
  jsonb_build_object('kind','job_status','appointment_id',p_appointment,'from',previous,'to',p_status,'hold_reason',NULL));
END $$;

-- 2. Unsubscribing from a shop's follow-up and offer emails.
-- Kept by address, not by customer: merging or deleting a customer must not forget it.
-- It stops follow-ups and offers only. Quotes, bookings, reminders and answers still send.
CREATE TABLE public.marketing_email_stops (
 shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
 destination text NOT NULL,
 action_id uuid,
 stopped_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(shop_id,destination)
);
ALTER TABLE public.marketing_email_stops ENABLE ROW LEVEL SECURITY;
CREATE POLICY marketing_email_stops_owner ON public.marketing_email_stops FOR SELECT TO authenticated
 USING (shop_id IN (SELECT id FROM public.shops WHERE owner_id=(SELECT auth.uid())));
REVOKE ALL ON public.marketing_email_stops FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.marketing_email_stops TO authenticated,service_role;

-- The link in the email names the message it came in, so nobody can stop an address
-- they were not sent mail at. Only a message that was approved can be named.
CREATE FUNCTION public.stop_marketing_email(p_action uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_shop uuid; dest text;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unavailable' USING ERRCODE='42501'; END IF;
 SELECT shop_id,public.canonical_contact_destination('email',payload->>'to_email') INTO v_shop,dest
 FROM public.pending_actions WHERE id=p_action AND action_type='send_email' AND status='approved';
 IF v_shop IS NULL OR dest IS NULL THEN RETURN false; END IF;
 INSERT INTO public.marketing_email_stops(shop_id,destination,action_id) VALUES(v_shop,dest,p_action)
 ON CONFLICT(shop_id,destination) DO UPDATE SET stopped_at=EXCLUDED.stopped_at,action_id=EXCLUDED.action_id;
 UPDATE public.customer_channel_permissions SET marketing_consent_at=NULL,consent_source=NULL
 WHERE shop_id=v_shop AND channel='email' AND destination=dest;
 RETURN true;
END $$;

-- The newest answer wins. An older yes (a merged record, a form ticked before they
-- unsubscribed) never comes back; a yes given afterwards lifts the stop.
CREATE FUNCTION public.respect_marketing_email_stop() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE stopped timestamptz;
BEGIN
 IF NEW.channel<>'email' OR NEW.marketing_consent_at IS NULL THEN RETURN NEW; END IF;
 SELECT stopped_at INTO stopped FROM public.marketing_email_stops WHERE shop_id=NEW.shop_id AND destination=NEW.destination FOR UPDATE;
 IF stopped IS NULL THEN RETURN NEW; END IF;
 IF NEW.marketing_consent_at>stopped THEN
  DELETE FROM public.marketing_email_stops WHERE shop_id=NEW.shop_id AND destination=NEW.destination;
 ELSE
  NEW.marketing_consent_at:=NULL; NEW.consent_source:=NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER respect_marketing_email_stop BEFORE INSERT OR UPDATE ON public.customer_channel_permissions
 FOR EACH ROW EXECUTE FUNCTION public.respect_marketing_email_stop();

-- Same read as before, plus an unsubscribe shown as a no.
CREATE OR REPLACE FUNCTION public.read_marketing_choices(p_shop uuid,p_customer uuid) RETURNS jsonb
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
   IF ch='email' THEN
    SELECT greatest(last_no,s.stopped_at) INTO last_no FROM (SELECT 1) one LEFT JOIN public.marketing_email_stops s ON s.shop_id=p_shop AND s.destination=dest;
   END IF;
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

REVOKE ALL ON FUNCTION public.stop_marketing_email(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.stop_marketing_email(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.respect_marketing_email_stop() FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
