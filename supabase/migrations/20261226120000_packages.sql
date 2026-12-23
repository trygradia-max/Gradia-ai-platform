-- Packages (founder, 2026-12-23): core, growth, scale. Additive: one tier and one Stripe customer id per shop,
-- both server-written, a seat limit held by the database, a platform-wide spending stop, and one usage read.
BEGIN;

ALTER TABLE public.shops
  ADD COLUMN tier text NOT NULL DEFAULT 'core' CHECK (tier IN ('core','growth','scale')),
  ADD COLUMN stripe_customer_id text;
-- Shops that were already active keep everything they have today.
UPDATE public.shops SET tier='scale' WHERE plan::text='active';

-- The existing guard, carried over in full, plus the two new columns: an owner can't give themselves a package.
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
  END;
 END IF;

 IF v_col IS NOT NULL THEN
  RAISE EXCEPTION 'This shop field is set by Gradia' USING ERRCODE='42501', DETAIL='server_written', HINT=v_col;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.shops_protected_columns_guard() FROM PUBLIC, anon, authenticated, service_role;

-- Seats. Holds for every way a person can join or be switched back on. People already in are never removed.
CREATE FUNCTION public.shop_seat_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_tier text; v_used integer; v_max integer;
BEGIN
 IF NOT NEW.active OR NEW.role='owner' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.active AND OLD.shop_id=NEW.shop_id THEN RETURN NEW; END IF;
 SELECT tier INTO v_tier FROM public.shops WHERE id=NEW.shop_id FOR UPDATE;
 v_max := CASE v_tier WHEN 'scale' THEN 20 WHEN 'growth' THEN 8 ELSE 3 END;
 SELECT count(*) INTO v_used FROM public.shop_memberships WHERE shop_id=NEW.shop_id AND active AND id IS DISTINCT FROM NEW.id;
 IF v_used >= v_max THEN RAISE EXCEPTION 'Every seat in this package is taken' USING ERRCODE='P0001', DETAIL='seat_limit'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.shop_seat_limit() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER shop_memberships_seat_limit BEFORE INSERT OR UPDATE ON public.shop_memberships FOR EACH ROW EXECUTE FUNCTION public.shop_seat_limit();

-- One row per limit, level and day, so the founder is told once. daily_spend at 100 stops new work for the day.
CREATE TABLE public.platform_limit_events (
 day date NOT NULL,
 kind text NOT NULL CHECK (kind IN ('daily_spend','ai_month','database','voice_lines')),
 level integer NOT NULL CHECK (level IN (70,100)),
 used numeric NOT NULL,
 allowed numeric NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (day, kind, level)
);
ALTER TABLE public.platform_limit_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_limit_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON public.platform_limit_events TO service_role;

-- What the whole platform has used, for the limit checks. No shop's data leaves it.
CREATE FUNCTION public.platform_usage_snapshot() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object(
  'today_cents', (SELECT coalesce(sum(wholesale_cost),0) FROM public.usage_events WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),
  'month_ai_cents', (SELECT coalesce(sum(wholesale_cost),0) FROM public.usage_events WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND kind::text NOT IN ('sms_segment','number_monthly','voice_minute','email_send')),
  'database_bytes', pg_database_size(current_database()))
$$;
REVOKE ALL ON FUNCTION public.platform_usage_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_usage_snapshot() TO service_role;

-- A drafted message costs two model calls (the writer and the checker). Price it from that.
UPDATE public.pricing_config SET wholesale_cents=0.8, retail_cents=3 WHERE key='outreach_draft';
COMMIT;
