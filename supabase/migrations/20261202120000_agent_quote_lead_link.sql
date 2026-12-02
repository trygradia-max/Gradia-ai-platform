BEGIN;

-- Lead-to-draft-quote continuity. When an approved create_quote proposal names
-- its lead explicitly (the lead itself, or the create_lead proposal that saved
-- it), the draft is created already linked both ways in one transaction:
-- quotes.lead_id and leads.quote_id point at each other, inside one shop, for
-- the same customer. The executor prices the draft from the menu at approval;
-- this function only checks and writes. It never sends, discounts, books, moves
-- a pipeline stage or changes a quote that already exists. Anything that does
-- not check out returns a refusal and writes nothing.
CREATE OR REPLACE FUNCTION public.create_agent_lead_quote(p_shop uuid, p_action uuid, p_lead uuid, p_quote jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 shop_owner uuid; a public.pending_actions; l public.leads; named text; by_lead boolean; by_action boolean;
 c uuid; v uuid; q uuid; sub integer; dis integer; tot integer;
BEGIN
 -- Lock order matches the approval claim (shop first) and a customer merge
 -- (customer, then lead), so a double-click or a merge waits instead of deadlocking.
 SELECT s.owner_id INTO shop_owner FROM public.shops s WHERE s.id=p_shop FOR KEY SHARE;
 IF auth.role() IS DISTINCT FROM 'service_role' AND (shop_owner IS NULL OR shop_owner IS DISTINCT FROM auth.uid()) THEN
  RAISE EXCEPTION 'Quote link not authorized' USING ERRCODE='42501';
 END IF;
 IF shop_owner IS NULL OR p_action IS NULL OR p_lead IS NULL OR jsonb_typeof(p_quote) IS DISTINCT FROM 'object'
  OR jsonb_typeof(p_quote->'customer_id') IS DISTINCT FROM 'string'
  OR coalesce(jsonb_typeof(p_quote->'vehicle_id'),'null') NOT IN ('string','null')
  OR jsonb_typeof(p_quote->'line_items') IS DISTINCT FROM 'array'
  OR jsonb_typeof(p_quote->'subtotal_cents') IS DISTINCT FROM 'number'
  OR jsonb_typeof(p_quote->'discount_cents') IS DISTINCT FROM 'number'
  OR jsonb_typeof(p_quote->'total_cents') IS DISTINCT FROM 'number'
  OR coalesce(jsonb_typeof(p_quote->'internal_note'),'null') NOT IN ('string','null') THEN
  RAISE EXCEPTION 'Invalid draft quote' USING ERRCODE='22023';
 END IF;
 c:=(p_quote->>'customer_id')::uuid;
 v:=(p_quote->>'vehicle_id')::uuid;
 sub:=(p_quote->>'subtotal_cents')::integer;
 dis:=(p_quote->>'discount_cents')::integer;
 tot:=(p_quote->>'total_cents')::integer;
 -- An agent draft is never discounted: a discount is a separate owner capability.
 IF sub<0 OR dis<>0 OR tot<>sub THEN RAISE EXCEPTION 'Invalid draft quote' USING ERRCODE='22023'; END IF;

 PERFORM 1 FROM public.customers WHERE shop_id=p_shop AND id=c FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','refused','reason','customer'); END IF;
 SELECT * INTO l FROM public.leads WHERE shop_id=p_shop AND id=p_lead FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','refused','reason','lead_missing'); END IF;
 SELECT * INTO a FROM public.pending_actions WHERE shop_id=p_shop AND id=p_action FOR UPDATE;
 IF NOT FOUND OR a.action_type::text<>'create_quote' OR a.status::text<>'approved' THEN
  RETURN jsonb_build_object('status','refused','reason','action');
 END IF;

 -- The lead must be the one this approved proposal named, one way only. Never
 -- inferred from a name, a phone number or the customer's other leads.
 by_lead:=coalesce(jsonb_typeof(a.payload->'lead_id'),'null')<>'null';
 by_action:=coalesce(jsonb_typeof(a.payload->'lead_action_id'),'null')<>'null';
 IF by_lead AND NOT by_action AND jsonb_typeof(a.payload->'lead_id')='string' THEN
  named:=a.payload->>'lead_id';
 ELSIF by_action AND NOT by_lead AND jsonb_typeof(a.payload->'lead_action_id')='string' THEN
  SELECT la.result_id::text INTO named FROM public.pending_actions la
  WHERE la.shop_id=p_shop AND la.id::text=a.payload->>'lead_action_id'
   AND la.action_type::text='create_lead' AND la.status::text='approved';
 END IF;
 IF named IS DISTINCT FROM p_lead::text THEN RETURN jsonb_build_object('status','refused','reason','reference'); END IF;

 -- Replay: this approval already produced its draft. Report it; write nothing.
 IF a.result_id IS NOT NULL THEN
  RETURN jsonb_build_object('status','replayed','quote_id',a.result_id,'linked',
   l.quote_id IS NOT DISTINCT FROM a.result_id
   AND EXISTS(SELECT 1 FROM public.quotes x WHERE x.shop_id=p_shop AND x.id=a.result_id AND x.lead_id=p_lead));
 END IF;
 IF l.customer_id IS NULL OR l.customer_id<>c THEN RETURN jsonb_build_object('status','refused','reason','customer_mismatch'); END IF;
 IF l.quote_id IS NOT NULL THEN RETURN jsonb_build_object('status','refused','reason','lead_quoted'); END IF;
 IF v IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.vehicles WHERE shop_id=p_shop AND id=v AND customer_id=c) THEN
  RAISE EXCEPTION 'Invalid draft quote' USING ERRCODE='22023';
 END IF;

 INSERT INTO public.quotes(shop_id,customer_id,vehicle_id,lead_id,status,line_items,subtotal_cents,discount_cents,total_cents,internal_note,created_by)
 VALUES(p_shop,c,v,p_lead,'draft',p_quote->'line_items',sub,dis,tot,p_quote->>'internal_note','agent')
 RETURNING id INTO q;
 UPDATE public.leads SET quote_id=q WHERE shop_id=p_shop AND id=p_lead;
 UPDATE public.pending_actions SET result_id=q WHERE shop_id=p_shop AND id=p_action;
 RETURN jsonb_build_object('status','linked','quote_id',q,'lead_id',p_lead);
END $$;

REVOKE ALL ON FUNCTION public.create_agent_lead_quote(uuid,uuid,uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_agent_lead_quote(uuid,uuid,uuid,jsonb) TO authenticated, service_role;

COMMIT;
