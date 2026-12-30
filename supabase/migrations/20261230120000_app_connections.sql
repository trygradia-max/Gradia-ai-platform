BEGIN;

-- A shop's other software, connected through Zapier. The owner taps Allow once; Zapier then holds one key that opens
-- this shop only. Keys and sign-in codes are stored as SHA-256 digests and are never readable from a browser.
CREATE TABLE public.app_connections (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
 provider text NOT NULL CHECK (provider='zapier'),
 token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
 created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 last_received_at timestamptz,
 revoked_at timestamptz
);
CREATE INDEX app_connections_live ON public.app_connections(shop_id) WHERE revoked_at IS NULL;

CREATE TABLE public.app_connection_codes (
 code_hash text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
 shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 provider text NOT NULL CHECK (provider='zapier'),
 redirect_uri text NOT NULL CHECK (length(redirect_uri)<=300),
 code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
 expires_at timestamptz NOT NULL
);
CREATE INDEX app_connection_codes_shop ON public.app_connection_codes(shop_id);

ALTER TABLE public.app_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_connection_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_connections,public.app_connection_codes FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.app_connections TO service_role;

-- The owner's tap on Allow. Their own session, their own shop.
CREATE FUNCTION public.allow_app_connection(p_shop uuid,p_provider text,p_code_hash text,p_challenge text,p_redirect text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM public.shops WHERE id=p_shop FOR UPDATE;
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) OR NOT EXISTS(
  SELECT 1 FROM public.shop_memberships WHERE shop_id=p_shop AND user_id=auth.uid() AND role='owner' AND active
 ) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 -- One open sign-in per shop, and nothing old is kept.
 DELETE FROM public.app_connection_codes WHERE shop_id=p_shop OR expires_at<clock_timestamp();
 INSERT INTO public.app_connection_codes(code_hash,shop_id,user_id,provider,redirect_uri,code_challenge,expires_at)
 VALUES(p_code_hash,p_shop,auth.uid(),p_provider,p_redirect,p_challenge,clock_timestamp()+interval '5 minutes');
END $$;

-- Zapier trades the code for a key, once. A wrong verifier or address uses the code up.
CREATE FUNCTION public.redeem_app_connection(p_code_hash text,p_challenge text,p_redirect text,p_token_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.app_connection_codes;
BEGIN
 DELETE FROM public.app_connection_codes WHERE code_hash=p_code_hash RETURNING * INTO c;
 IF c.code_hash IS NULL OR c.expires_at<=clock_timestamp() OR c.code_challenge IS DISTINCT FROM p_challenge
  OR c.redirect_uri IS DISTINCT FROM p_redirect THEN RETURN NULL; END IF;
 -- Still the owner at the moment the key is made.
 IF NOT EXISTS(SELECT 1 FROM public.shops s JOIN public.shop_memberships m ON m.shop_id=s.id AND m.user_id=s.owner_id AND m.role='owner' AND m.active
  WHERE s.id=c.shop_id AND s.owner_id=c.user_id) THEN RETURN NULL; END IF;
 INSERT INTO public.app_connections(shop_id,provider,token_hash,created_by) VALUES(c.shop_id,c.provider,p_token_hash,c.user_id);
 RETURN c.shop_id;
END $$;

CREATE FUNCTION public.touch_app_connection(p_connection uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 UPDATE public.app_connections SET last_received_at=clock_timestamp() WHERE id=p_connection AND revoked_at IS NULL;
$$;

CREATE FUNCTION public.app_connection_status(p_shop uuid,p_provider text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 RETURN (SELECT jsonb_build_object('connected',count(*)>0,'last_received_at',max(last_received_at))
  FROM public.app_connections WHERE shop_id=p_shop AND provider=p_provider AND revoked_at IS NULL);
END $$;

-- Every key at once: "Disconnect" must mean nothing can still write to the shop.
CREATE FUNCTION public.disconnect_app(p_shop uuid,p_provider text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.team_is_owner(p_shop) THEN RAISE EXCEPTION 'Owner required' USING ERRCODE='42501'; END IF;
 DELETE FROM public.app_connection_codes WHERE shop_id=p_shop AND provider=p_provider;
 UPDATE public.app_connections SET revoked_at=clock_timestamp() WHERE shop_id=p_shop AND provider=p_provider AND revoked_at IS NULL;
END $$;

REVOKE ALL ON FUNCTION public.allow_app_connection(uuid,text,text,text,text),public.app_connection_status(uuid,text),public.disconnect_app(uuid,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.allow_app_connection(uuid,text,text,text,text),public.app_connection_status(uuid,text),public.disconnect_app(uuid,text) TO authenticated;
REVOKE ALL ON FUNCTION public.redeem_app_connection(text,text,text,text),public.touch_app_connection(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_app_connection(text,text,text,text),public.touch_app_connection(uuid) TO service_role;

-- A job booked in the shop's other software. The same job sent twice is one row, and Gradia never messages the
-- customer about it: the software that booked it does that.
ALTER TABLE public.appointments
 ADD COLUMN external_source text CHECK (external_source IS NULL OR length(external_source) BETWEEN 1 AND 60),
 ADD COLUMN external_id text CHECK (external_id IS NULL OR length(external_id) BETWEEN 1 AND 200),
 ADD CONSTRAINT appointments_external_pair CHECK ((external_source IS NULL)=(external_id IS NULL)),
 ADD CONSTRAINT appointments_external_unique UNIQUE (shop_id,external_source,external_id);

COMMIT;
