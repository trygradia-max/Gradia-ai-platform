BEGIN;
-- The Shop Playbook (founder, 2026-12-24): what Gradia knows about a shop, filled in for the owner where it can be,
-- and never used with a customer until the owner has said it's right.

-- One thing Gradia noticed, waiting for a yes or no. It never changes the shop by itself.
CREATE TABLE public.shop_suggestions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK (kind IN ('hours','bays','days_off','service_length','service_price','new_service')),
 key text NOT NULL CHECK (length(key) BETWEEN 1 AND 120),
 value jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(value)<=4000),
 source text NOT NULL CHECK (source IN ('calendar','leads')),
 -- How many calendar entries or inquiries it rests on. Never whose they were.
 seen integer NOT NULL DEFAULT 1 CHECK (seen>0),
 status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','dismissed')),
 created_at timestamptz NOT NULL DEFAULT now(),
 decided_at timestamptz,
 decided_by uuid,
 UNIQUE (shop_id,kind,key),
 CHECK ((status='open')=(decided_at IS NULL))
);
ALTER TABLE public.shop_suggestions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_suggestions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.shop_suggestions TO authenticated;
GRANT SELECT,DELETE ON public.shop_suggestions TO service_role;
CREATE POLICY shop_suggestions_owner ON public.shop_suggestions FOR SELECT TO authenticated USING (public.team_is_owner(shop_id));

-- When Gradia last read the shop's calendar, and when the weekly note last went out.
CREATE TABLE public.shop_learning (
 shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
 learned_at timestamptz,
 entries integer NOT NULL DEFAULT 0,
 weekly_sent_for date
);
ALTER TABLE public.shop_learning ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_learning FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.shop_learning TO authenticated;
GRANT SELECT,INSERT,UPDATE ON public.shop_learning TO service_role;
CREATE POLICY shop_learning_owner ON public.shop_learning FOR SELECT TO authenticated USING (public.team_is_owner(shop_id));

-- Offers the owner is running. Always with a last day, so an old one can't be quoted.
CREATE TABLE public.shop_offers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
 title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 80),
 service_id uuid REFERENCES public.services(id) ON DELETE CASCADE,
 amount_cents integer CHECK (amount_cents BETWEEN 100 AND 10000000),
 percent integer CHECK (percent BETWEEN 1 AND 75),
 starts_on date NOT NULL,
 ends_on date NOT NULL,
 created_by uuid NOT NULL DEFAULT auth.uid(),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((amount_cents IS NULL)<>(percent IS NULL)),
 CHECK (ends_on>=starts_on AND ends_on<=starts_on+366)
);
CREATE INDEX shop_offers_shop ON public.shop_offers(shop_id,ends_on DESC);
ALTER TABLE public.shop_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_offers FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,DELETE ON public.shop_offers TO authenticated;
GRANT INSERT (shop_id,title,service_id,amount_cents,percent,starts_on,ends_on) ON public.shop_offers TO authenticated;
GRANT SELECT ON public.shop_offers TO service_role;
CREATE POLICY shop_offers_owner ON public.shop_offers FOR ALL TO authenticated USING (public.team_is_owner(shop_id))
 WITH CHECK (public.team_is_owner(shop_id) AND created_by=auth.uid() AND (service_id IS NULL OR EXISTS(SELECT 1 FROM public.services s WHERE s.id=service_id AND s.shop_id=shop_offers.shop_id)));

-- Notes something once. A no is remembered: the same idea never comes back, and a different one waits 30 days.
CREATE FUNCTION public.put_shop_suggestion(p_shop uuid,p_kind text,p_key text,p_value jsonb,p_source text,p_seen integer) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 INSERT INTO public.shop_suggestions AS s(shop_id,kind,key,value,source,seen) VALUES(p_shop,p_kind,p_key,p_value,p_source,greatest(p_seen,1))
 ON CONFLICT (shop_id,kind,key) DO UPDATE SET value=excluded.value,source=excluded.source,
  seen=CASE WHEN s.status='open' AND excluded.source='leads' THEN s.seen+1 ELSE excluded.seen END,
  status='open',decided_at=NULL,decided_by=NULL
 WHERE s.status='open' OR (s.value IS DISTINCT FROM excluded.value AND s.decided_at<now()-interval '30 days');
$$;
REVOKE ALL ON FUNCTION public.put_shop_suggestion(uuid,text,text,jsonb,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.put_shop_suggestion(uuid,text,text,jsonb,text,integer) TO service_role;

-- The owner's answer. Returns the suggestion so the app can make the change under the owner's own access.
CREATE FUNCTION public.decide_shop_suggestion(p_id uuid,p_accept boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s public.shop_suggestions;
BEGIN
 SELECT * INTO s FROM public.shop_suggestions WHERE id=p_id FOR UPDATE;
 IF s.id IS NULL OR auth.uid() IS NULL OR NOT public.team_is_owner(s.shop_id) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 IF s.status<>'open' OR p_accept IS NULL THEN RETURN NULL; END IF;
 UPDATE public.shop_suggestions SET status=CASE WHEN p_accept THEN 'accepted' ELSE 'dismissed' END,decided_at=now(),decided_by=auth.uid() WHERE id=p_id;
 RETURN jsonb_build_object('kind',s.kind,'key',s.key,'value',s.value);
END $$;
REVOKE ALL ON FUNCTION public.decide_shop_suggestion(uuid,boolean) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.decide_shop_suggestion(uuid,boolean) TO authenticated;

-- What Gradia still needs before it may work by itself. Empty means ready. A demo shop has no outside calendar.
CREATE FUNCTION public.playbook_missing(p_shop uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT array_remove(ARRAY[
  CASE WHEN nullif(s.settings#>>'{playbook,hours_confirmed_at}','') IS NULL THEN 'hours' END,
  CASE WHEN NOT s.is_demo AND (s.aurinko_access_token_enc IS NULL OR s.aurinko_account_id IS NULL) AND coalesce(s.settings#>>'{calendar,only_gradia}','false')<>'true' THEN 'calendar' END,
  CASE WHEN nullif(s.settings#>>'{playbook,menu_confirmed_at}','') IS NULL OR NOT EXISTS(
   SELECT 1 FROM public.services v WHERE v.shop_id=s.id AND v.active AND v.duration_minutes>0 AND (v.price_cents>0 OR v.base_price_by_size IS NOT NULL)) THEN 'menu' END
 ],NULL) FROM public.shops s WHERE s.id=p_shop;
$$;
REVOKE ALL ON FUNCTION public.playbook_missing(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- As before, plus: it can't be started until the basics are confirmed. Pausing always works.
CREATE OR REPLACE FUNCTION public.set_run_mode(p_shop uuid,p_mode text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE current_mode text;
BEGIN
 IF p_mode IS NULL OR p_mode NOT IN ('run','paused') THEN RAISE EXCEPTION 'Invalid mode' USING ERRCODE='22023'; END IF;
 SELECT run_mode INTO current_mode FROM public.shops WHERE id=p_shop FOR UPDATE;
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 IF current_mode IS NULL THEN RAISE EXCEPTION 'Not available for this shop yet' USING ERRCODE='42501'; END IF;
 IF current_mode=p_mode THEN RETURN p_mode; END IF;
 IF p_mode='run' AND cardinality(public.playbook_missing(p_shop))>0 THEN RAISE EXCEPTION 'The Playbook needs a few things first' USING ERRCODE='P0001',DETAIL='playbook'; END IF;
 UPDATE public.shops SET run_mode=p_mode,run_since=CASE WHEN p_mode='run' THEN clock_timestamp() ELSE run_since END WHERE id=p_shop;
 INSERT INTO public.shop_run_changes(shop_id,mode,actor_id) VALUES(p_shop,p_mode,auth.uid());
 RETURN p_mode;
END $$;

COMMIT;
