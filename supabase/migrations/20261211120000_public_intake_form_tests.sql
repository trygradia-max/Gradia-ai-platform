BEGIN;

-- Bounded website-intake acceptance. An owner registers one synthetic
-- submission id for their own enabled form, the ordinary public endpoint
-- accepts it, and the owner removes it again. Registration, not the submitted
-- text, is what marks a test: a visitor cannot make an inquiry removable and an
-- owner cannot remove a real one. A test can never become a customer or a lead.
CREATE TABLE public.public_intake_form_tests (
 -- Also the public submission id, so the envelope key is form id : test id.
 id uuid PRIMARY KEY,
 shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
 form_id uuid NOT NULL REFERENCES public.public_intake_forms(id) ON DELETE CASCADE,
 created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 passed_at timestamptz,
 removed_at timestamptz
);
ALTER TABLE public.public_intake_form_tests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.public_intake_form_tests FROM PUBLIC,anon,authenticated,service_role;
CREATE UNIQUE INDEX public_intake_form_tests_one_open ON public.public_intake_form_tests(shop_id) WHERE removed_at IS NULL;
CREATE INDEX public_intake_form_tests_form ON public.public_intake_form_tests(form_id,created_at DESC);

CREATE FUNCTION public.public_intake_test_owner(p_shop uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) OR NOT EXISTS(
  SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND role='owner' AND active
 ) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION public.start_public_intake_test(p_shop uuid,p_form uuid,p_test uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE f public.public_intake_forms;
BEGIN
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 PERFORM public.public_intake_test_owner(p_shop);
 IF p_form IS NULL OR p_test IS NULL THEN RAISE EXCEPTION 'Invalid test' USING ERRCODE='22023'; END IF;
 SELECT * INTO f FROM public.public_intake_forms WHERE id=p_form AND shop_id=p_shop FOR SHARE;
 IF f.id IS NULL THEN RAISE EXCEPTION 'Form unavailable' USING ERRCODE='42501'; END IF;
 IF NOT f.enabled THEN RAISE EXCEPTION 'Enable the form first' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM public.public_intake_form_tests WHERE shop_id=p_shop AND removed_at IS NULL) THEN
  RAISE EXCEPTION 'Remove the current test first' USING ERRCODE='PT409'; END IF;
 -- An inquiry that already arrived can never be registered as a test afterwards.
 IF EXISTS(SELECT 1 FROM public.lead_intake_envelopes WHERE shop_id=p_shop AND provider='public_website_form'
   AND provider_event_id=p_form::text||':'||p_test::text) THEN
  RAISE EXCEPTION 'Inquiry already received' USING ERRCODE='PT409'; END IF;
 IF (SELECT count(*) FROM public.public_intake_form_tests WHERE shop_id=p_shop AND created_at>clock_timestamp()-interval '24 hours')>=20 THEN
  RAISE EXCEPTION 'Test limit reached' USING ERRCODE='PT429'; END IF;
 INSERT INTO public.public_intake_form_tests(id,shop_id,form_id,created_by) VALUES(p_test,p_shop,p_form,auth.uid());
 RETURN jsonb_build_object('id',p_test,'form_id',f.id,'allowed_origin',f.allowed_origin);
END $$;

-- Reads back what intake actually stored. "Passed" means the evidence exists
-- for this shop and is waiting for identity review; nothing else counts.
CREATE FUNCTION public.confirm_public_intake_test(p_shop uuid,p_test uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.public_intake_form_tests; workflow uuid;
BEGIN
 PERFORM public.public_intake_test_owner(p_shop);
 SELECT * INTO t FROM public.public_intake_form_tests WHERE id=p_test AND shop_id=p_shop AND removed_at IS NULL FOR UPDATE;
 IF t.id IS NULL THEN RAISE EXCEPTION 'Test unavailable' USING ERRCODE='42501'; END IF;
 SELECT w.id INTO workflow FROM public.lead_intake_envelopes e
  JOIN public.lead_workflows w ON w.shop_id=e.shop_id AND w.id=e.workflow_id
  WHERE e.shop_id=p_shop AND e.provider='public_website_form' AND e.provider_event_id=t.form_id::text||':'||t.id::text
   AND w.state='identity_review' AND w.handoff_pending;
 IF workflow IS NULL THEN RETURN jsonb_build_object('passed',false); END IF;
 UPDATE public.public_intake_form_tests SET passed_at=coalesce(passed_at,clock_timestamp()) WHERE id=t.id;
 RETURN jsonb_build_object('passed',true,'workflow_id',workflow);
END $$;

-- Deletes only the workflow opened by this registered test. Safe to repeat.
CREATE FUNCTION public.remove_public_intake_test(p_shop uuid,p_test uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.public_intake_form_tests; removed integer;
BEGIN
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 PERFORM public.public_intake_test_owner(p_shop);
 SELECT * INTO t FROM public.public_intake_form_tests WHERE id=p_test AND shop_id=p_shop FOR UPDATE;
 IF t.id IS NULL THEN RAISE EXCEPTION 'Test unavailable' USING ERRCODE='42501'; END IF;
 DELETE FROM public.lead_workflows w USING public.lead_intake_envelopes e
  WHERE e.shop_id=p_shop AND e.provider='public_website_form' AND e.provider_event_id=t.form_id::text||':'||t.id::text
   AND w.shop_id=e.shop_id AND w.id=e.workflow_id AND w.customer_id IS NULL AND w.lead_id IS NULL;
 GET DIAGNOSTICS removed=ROW_COUNT;
 UPDATE public.public_intake_form_tests SET removed_at=coalesce(removed_at,clock_timestamp()) WHERE id=t.id;
 RETURN jsonb_build_object('removed',removed);
END $$;

-- Per form: the newest real inquiry, the newest passed test and the open test.
CREATE FUNCTION public.public_intake_form_evidence(p_shop uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM public.public_intake_test_owner(p_shop);
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
  'form_id',f.id,
  'last_inquiry_at',(SELECT max(e.received_at) FROM public.lead_intake_envelopes e
    WHERE e.shop_id=p_shop AND e.provider='public_website_form' AND e.provider_event_id LIKE f.id::text||':%'
     AND NOT EXISTS(SELECT 1 FROM public.public_intake_form_tests x WHERE x.form_id=f.id AND e.provider_event_id=f.id::text||':'||x.id::text)),
  'last_test_passed_at',(SELECT max(x.passed_at) FROM public.public_intake_form_tests x WHERE x.form_id=f.id),
  'open_test_id',(SELECT x.id FROM public.public_intake_form_tests x WHERE x.form_id=f.id AND x.removed_at IS NULL)
 ) ORDER BY f.created_at,f.id),'[]'::jsonb) FROM public.public_intake_forms f WHERE f.shop_id=p_shop);
END $$;

-- One guard for every path that could turn evidence into a person.
CREATE FUNCTION public.refuse_intake_test_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF (NEW.customer_id IS NOT NULL OR NEW.lead_id IS NOT NULL OR NEW.state<>'identity_review') AND EXISTS(
  SELECT 1 FROM public.lead_intake_envelopes e JOIN public.public_intake_form_tests t
   ON t.shop_id=e.shop_id AND e.provider_event_id=t.form_id::text||':'||t.id::text
  WHERE e.shop_id=NEW.shop_id AND e.workflow_id=NEW.id AND e.provider='public_website_form'
 ) THEN RAISE EXCEPTION 'A test inquiry cannot become a customer or lead' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER refuse_intake_test_identity BEFORE UPDATE ON public.lead_workflows
 FOR EACH ROW WHEN (NEW.provider='public_website_form') EXECUTE FUNCTION public.refuse_intake_test_identity();

REVOKE ALL ON FUNCTION public.public_intake_test_owner(uuid),public.refuse_intake_test_identity() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.start_public_intake_test(uuid,uuid,uuid),public.confirm_public_intake_test(uuid,uuid),
 public.remove_public_intake_test(uuid,uuid),public.public_intake_form_evidence(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.start_public_intake_test(uuid,uuid,uuid),public.confirm_public_intake_test(uuid,uuid),
 public.remove_public_intake_test(uuid,uuid),public.public_intake_form_evidence(uuid) TO authenticated;

COMMENT ON TABLE public.public_intake_form_tests IS
 'Owner-registered synthetic website submissions. Removable; never a customer, lead, consent or delivery.';
COMMIT;
