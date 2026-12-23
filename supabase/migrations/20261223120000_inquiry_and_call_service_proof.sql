-- Two more reasons a service message may be sent: the person asked through the shop's
-- website form or a Facebook lead ad, or they called and nobody answered. Each is bound
-- to recorded evidence, the same customer and the same phone or email, for 48 hours.
-- Neither is marketing consent. STOP, do not contact and approval are unchanged.
BEGIN;

/** The inquiry that lets a shop answer this customer at this exact destination, or null. */
CREATE FUNCTION public.inquiry_reply_evidence(p_shop uuid,p_customer uuid,p_channel text,p_destination text,p_workflow uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE found uuid;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' AND NOT (
  public.team_is_owner(p_shop) AND EXISTS(SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND active)
 ) THEN RAISE EXCEPTION 'Inquiry evidence unavailable' USING ERRCODE='42501'; END IF;
 IF p_customer IS NULL OR p_destination IS NULL OR p_channel IS NULL OR p_channel NOT IN ('sms','email') THEN RETURN NULL; END IF;
 -- A registered test can never be linked to a customer, so it can never match.
 SELECT w.id INTO found FROM public.lead_workflows w
 JOIN public.lead_intake_envelopes e ON e.shop_id=w.shop_id AND e.workflow_id=w.id
 WHERE w.shop_id=p_shop AND w.customer_id=p_customer AND w.state='identity_linked'
  AND (w.channel,w.provider) IN (('website_form','public_website_form'),('meta','meta_lead_ads'))
  AND (p_workflow IS NULL OR w.id=p_workflow)
  AND e.received_at<=clock_timestamp() AND e.received_at>clock_timestamp()-interval '48 hours'
  AND p_destination=CASE p_channel WHEN 'sms' THEN public.intake_contact_phone(e.payload->>'phone')
   ELSE public.canonical_contact_destination('email',e.payload->>'email') END
 ORDER BY e.received_at DESC,w.id LIMIT 1;
 RETURN found;
END $$;
REVOKE ALL ON FUNCTION public.inquiry_reply_evidence(uuid,uuid,text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.inquiry_reply_evidence(uuid,uuid,text,text,uuid) TO authenticated,service_role;

-- Same claim as before, plus the two new kinds, each rechecked here at the moment of sending.
CREATE OR REPLACE FUNCTION public.claim_service_execution(p_shop uuid,p_action uuid,p_pending boolean,p_claims jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE nonce uuid; inserted uuid; previous public.service_proof_consumptions; event_name text; kind text:=p_claims->'context'->>'kind';
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' AND NOT EXISTS(SELECT 1 FROM public.shops WHERE id=p_shop AND owner_id=auth.uid()) THEN
  RAISE EXCEPTION 'Proof claim not authorized' USING ERRCODE='42501';
 END IF;
 nonce=(p_claims->>'nonce')::uuid;
 IF nonce IS NULL OR p_action IS NULL OR p_pending IS NULL OR
    (p_claims->>'version') IS DISTINCT FROM '2' OR (p_claims->>'shopId') IS DISTINCT FROM p_shop::text OR
    COALESCE(p_claims->>'channel','') NOT IN ('sms','email') OR
    (p_claims->>'purpose') IS DISTINCT FROM ('service:' || kind) OR
    COALESCE(kind,'') NOT IN ('reply','quote','appointment','payment','inquiry','call') OR
    p_claims->'context'->>'id' IS NULL OR
    COALESCE(p_claims->>'contentHash','') !~ '^[0-9a-f]{64}$' OR
    COALESCE((p_claims->>'expires')::numeric,0) <= extract(epoch FROM clock_timestamp())*1000 OR
    ((p_claims->>'actionId') IS NOT NULL AND (p_claims->>'actionId') IS DISTINCT FROM p_action::text) OR
    NOT EXISTS(SELECT 1 FROM public.customers WHERE shop_id=p_shop AND id=(p_claims->>'customerId')::uuid AND do_not_contact=false AND CASE p_claims->>'channel' WHEN 'sms' THEN phone_canonical=p_claims->>'destination' AND sms_opted_out_at IS NULL ELSE email_canonical=p_claims->>'destination' END) THEN
  RAISE EXCEPTION 'Invalid proof claim';
 END IF;
 IF kind='inquiry' AND public.inquiry_reply_evidence(p_shop,(p_claims->>'customerId')::uuid,p_claims->>'channel',p_claims->>'destination',(p_claims->'context'->>'id')::uuid) IS NULL THEN
  RAISE EXCEPTION 'Invalid proof claim';
 END IF;
 IF kind='call' AND (p_claims->>'channel'<>'sms' OR NOT EXISTS(SELECT 1 FROM public.call_records WHERE shop_id=p_shop AND id=(p_claims->'context'->>'id')::uuid
   AND customer_id=(p_claims->>'customerId')::uuid AND started_at<=clock_timestamp() AND started_at>clock_timestamp()-interval '48 hours')) THEN
  RAISE EXCEPTION 'Invalid proof claim';
 END IF;
 IF public.canonical_contact_destination(p_claims->>'channel',p_claims->>'destination') IS DISTINCT FROM p_claims->>'destination' OR p_claims->>'destination' IS NULL THEN RAISE EXCEPTION 'Invalid proof destination'; END IF;
 IF p_pending AND NOT EXISTS(SELECT 1 FROM public.pending_actions WHERE shop_id=p_shop AND id=p_action AND status='approved' AND action_type::text=CASE p_claims->>'channel' WHEN 'sms' THEN 'send_sms' ELSE 'send_email' END) THEN RAISE EXCEPTION 'Action cannot claim proof'; END IF;
 INSERT INTO public.service_proof_consumptions(proof_id,shop_id,action_id,claims)
 VALUES(nonce,p_shop,p_action,p_claims) ON CONFLICT DO NOTHING RETURNING proof_id INTO inserted;
 IF inserted IS NOT NULL THEN
  INSERT INTO public.service_proof_audit(shop_id,proof_id,action_id,event) VALUES(p_shop,nonce,p_action,'execution_claimed');
  RETURN 'claimed';
 END IF;
 -- Unique-index conflict waits for concurrent transactions. The subsequent read
 -- sees the durable winner; neither a new process nor a retry can reopen it.
 SELECT * INTO previous FROM public.service_proof_consumptions WHERE proof_id=nonce OR (shop_id=p_shop AND action_id=p_action) ORDER BY (proof_id=nonce) DESC LIMIT 1;
 event_name=CASE WHEN previous.shop_id=p_shop AND previous.action_id=p_action AND previous.proof_id=nonce THEN 'same_action_retry' ELSE 'cross_action_replay_denied' END;
 INSERT INTO public.service_proof_audit(shop_id,proof_id,action_id,event) VALUES(p_shop,nonce,p_action,event_name);
 RETURN event_name;
END $$;
COMMIT;
