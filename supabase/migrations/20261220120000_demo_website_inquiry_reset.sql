BEGIN;

-- Demo hygiene for website inquiries.
--
-- "Clear demo data" removes seeded customers, leads and jobs. A demo can also
-- send one real inquiry through the shop's public form, and the tables that hold
-- it (`lead_workflows`, `lead_intake_envelopes`) deny deletes to every role, so
-- the next run of the demo would open on the last run's inquiry.
--
-- This removes only inquiries that are demo by their own content, and only while
-- nothing real hangs off them. An inquiry is a demo inquiry when every contact it
-- carries is reserved and fictional: a US 555-0000-xxxx phone number (the range
-- the seed uses) or an @example.com address. A real person cannot have either.
-- Then it must not be Gradia's own registered form test (that has its own
-- removal), its customer must be absent or a demo customer, and its lead must be
-- absent or a demo lead. An inquiry that fails any of those is kept and counted.
--
-- Owner only, scoped to one shop, no table access granted to anyone. It never
-- creates a customer, lead, consent, approval or message.
CREATE FUNCTION public.clear_demo_website_inquiries(p_shop uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE removed integer; kept integer;
BEGIN
 PERFORM public.public_intake_test_owner(p_shop);
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 WITH marked AS (
  SELECT w.id,
   (w.customer_id IS NULL OR EXISTS(
     SELECT 1 FROM public.customers c WHERE c.shop_id=p_shop AND c.id=w.customer_id
      AND (c.source='demo' OR c.name LIKE 'SMOKE:%'))) AS customer_is_demo,
   -- Only positive evidence makes a linked lead removable. A NULL source
   -- must not be treated as a demo when the lead has no other demo marker.
   (w.lead_id IS NULL OR EXISTS(
     SELECT 1 FROM public.leads l WHERE l.shop_id=p_shop AND l.id=w.lead_id
      AND (l.source='demo' OR l.customer_name LIKE 'SMOKE:%' OR EXISTS(
       SELECT 1 FROM public.customers c WHERE c.shop_id=p_shop AND c.id=l.customer_id
        AND (c.source='demo' OR c.name LIKE 'SMOKE:%'))))) AS lead_is_demo
  FROM public.lead_workflows w
  WHERE w.shop_id=p_shop AND w.channel='website_form' AND w.provider='public_website_form'
   AND NOT public.intake_is_form_test(p_shop,w.id)
   AND EXISTS(SELECT 1 FROM public.lead_intake_envelopes e WHERE e.shop_id=w.shop_id AND e.workflow_id=w.id)
   AND NOT EXISTS(
    SELECT 1 FROM public.lead_intake_envelopes e WHERE e.shop_id=w.shop_id AND e.workflow_id=w.id AND NOT (
     (e.payload->>'phone' IS NOT NULL OR e.payload->>'email' IS NOT NULL)
     AND (e.payload->>'phone' IS NULL OR regexp_replace(e.payload->>'phone','[^0-9]','','g') ~ '^1?555000[0-9]{4}$')
     AND (e.payload->>'email' IS NULL OR lower(e.payload->>'email') ~ '@example\.com$')))
 ), gone AS (
  DELETE FROM public.lead_workflows w USING marked m
   WHERE w.shop_id=p_shop AND w.id=m.id AND m.customer_is_demo AND m.lead_is_demo
  RETURNING w.id
 )
 SELECT (SELECT count(*) FROM gone),
        (SELECT count(*) FROM marked WHERE NOT (customer_is_demo AND lead_is_demo))
  INTO removed, kept;
 RETURN jsonb_build_object('removed',removed,'kept',kept);
END $$;

REVOKE ALL ON FUNCTION public.clear_demo_website_inquiries(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.clear_demo_website_inquiries(uuid) TO authenticated;

COMMIT;
