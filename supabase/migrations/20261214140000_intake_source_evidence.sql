BEGIN;

-- What has really arrived from each place an inquiry can come from, for Setup. A
-- registered website test and synthetic intake never count. A form's test or inquiry
-- counts only since the form last changed: a new address, or a switch off and on, can
-- stop the copy installed on the shop's website from working.
CREATE FUNCTION public.intake_source_evidence(p_shop uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM public.public_intake_test_owner(p_shop);
 RETURN (
  WITH forms AS (
   SELECT f.enabled,f.updated_at,
    (SELECT max(e.received_at) FROM public.lead_intake_envelopes e
      WHERE e.shop_id=p_shop AND e.provider='public_website_form' AND e.provider_event_id LIKE f.id::text||':%'
       AND NOT EXISTS(SELECT 1 FROM public.public_intake_form_tests x WHERE x.form_id=f.id AND e.provider_event_id=f.id::text||':'||x.id::text)) AS inquiry_at,
    (SELECT max(x.passed_at) FROM public.public_intake_form_tests x WHERE x.form_id=f.id) AS test_at
   FROM public.public_intake_forms f WHERE f.shop_id=p_shop
  ), waiting AS (
   -- Real inquiries that are not in the pipeline and were not closed.
   SELECT w.id,w.last_received_at FROM public.lead_workflows w
   WHERE w.shop_id=p_shop AND w.state<>'closed' AND w.channel<>'synthetic' AND NOT public.intake_is_form_test(p_shop,w.id)
    AND NOT EXISTS(SELECT 1 FROM public.leads l WHERE l.shop_id=p_shop AND l.id=w.lead_id AND l.customer_id=w.customer_id)
  )
  SELECT jsonb_build_object(
   'website',(SELECT jsonb_build_object('forms',count(*),'enabled',count(*) FILTER (WHERE enabled),
     'tested',count(*) FILTER (WHERE enabled AND test_at>=updated_at),
     'received',count(*) FILTER (WHERE enabled AND inquiry_at>=updated_at),
     'last_inquiry_at',max(inquiry_at)) FROM forms),
   'last_text_at',(SELECT max(e.received_at) FROM public.lead_intake_envelopes e WHERE e.shop_id=p_shop AND e.channel='sms' AND e.provider='twilio'),
   'waiting',(SELECT count(*) FROM waiting),
   'next_inquiry_id',(SELECT id FROM waiting ORDER BY last_received_at DESC,id DESC LIMIT 1))
 );
END $$;
REVOKE ALL ON FUNCTION public.intake_source_evidence(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.intake_source_evidence(uuid) TO authenticated;

COMMIT;
