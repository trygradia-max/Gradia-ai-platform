BEGIN;

-- The inquiry a pipeline lead came from, so its panel can lead back to the original
-- request and to what is still unknown. The newest one when the person asked again.
-- Null means the lead did not come from an inquiry.
CREATE FUNCTION public.lead_inquiry(p_shop uuid,p_lead uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM public.public_intake_test_owner(p_shop);
 RETURN (SELECT jsonb_build_object('workflow_id',w.id,'channel',w.channel,'last_received_at',w.last_received_at)
  FROM public.lead_workflows w WHERE w.shop_id=p_shop AND w.lead_id=p_lead
  ORDER BY w.last_received_at DESC,w.id DESC LIMIT 1);
END $$;
REVOKE ALL ON FUNCTION public.lead_inquiry(uuid,uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.lead_inquiry(uuid,uuid) TO authenticated;

-- Read once each time a lead's panel opens.
CREATE INDEX lead_workflows_lead_idx ON public.lead_workflows(shop_id,lead_id) WHERE lead_id IS NOT NULL;

COMMIT;
