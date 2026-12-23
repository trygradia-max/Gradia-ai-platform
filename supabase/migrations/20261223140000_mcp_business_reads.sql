-- Five more reads an owner can grant to their own assistant. Read-only names in the grant
-- vocabulary: no existing token gains anything, and no table, policy or write changes.
BEGIN;
ALTER TABLE public.mcp_tokens DROP CONSTRAINT mcp_capabilities_known;
ALTER TABLE public.mcp_tokens ADD CONSTRAINT mcp_capabilities_known CHECK (
 array_position(capabilities,NULL) IS NULL AND capabilities <@ ARRAY['find_customer_by_channel','search_customer_memory','search_shop_knowledge','recent_channel_activity','list_services','shop_snapshot','recent_customers','active_leads','customer_detail','customer_timeline','propose_lead','find_or_create_customer','record_interaction','propose_booking','propose_sms','propose_email','daily_brief','find_person','customer_file','list_leads','job_results']::text[]);
COMMIT;
