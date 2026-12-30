-- Every package includes the whole team; nobody pays per person (founder, 2026-12-29). The one number left stops a
-- shop from adding people without end. Same rule as before otherwise: people already in are never removed.
BEGIN;
CREATE OR REPLACE FUNCTION public.shop_seat_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_used integer;
BEGIN
 IF NOT NEW.active OR NEW.role='owner' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.active AND OLD.shop_id=NEW.shop_id THEN RETURN NEW; END IF;
 -- One person joins a shop at a time, so two can't both take the last place.
 PERFORM 1 FROM public.shops WHERE id=NEW.shop_id FOR UPDATE;
 SELECT count(*) INTO v_used FROM public.shop_memberships WHERE shop_id=NEW.shop_id AND active AND id IS DISTINCT FROM NEW.id;
 IF v_used >= 100 THEN RAISE EXCEPTION 'This team is at the limit' USING ERRCODE='P0001', DETAIL='seat_limit'; END IF;
 RETURN NEW;
END $$;
COMMIT;
