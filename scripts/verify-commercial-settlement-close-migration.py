"""Non-destructive upgrade probe for the automatic commercial period close migration.

Everything runs inside ONE transaction on the unlinked gradia-isolated-tests stack and ends with ROLLBACK, so no database
state is ever changed. Inside it the probe
  1. removes exactly what 20261130190000 added or replaced and RESTORES the PR E1 `commercial_settlement_begin` from the E1
     migration's own text (or, on a stack without the migration, skips the removal),
  2. seeds a fictional legacy owner-requested settlement with a line and fingerprints it (content, xmin, physical position),
  3. applies the migration's REAL SQL text and proves: no legacy row rewritten and the legacy row reads as `owner`; the lease
     table gains exactly one idle row; ACLs; the owner entry point still needs a live owner; the system entry point needs a
     verified period of that shop, a confirmed renewal, the evidence delay and the deadline; the requester check,
  4. rolls everything back and confirms the ledger is as before.
`--mutate owner|renewal|early|deadline|grant|requester` weakens the migration text on purpose: the probe MUST then FAIL.
"""
from pathlib import Path
import os
import re
import subprocess
import sys

root = Path(__file__).resolve().parent.parent
project = 'gradia-isolated-tests'
config = root / 'tests/supabase/config.toml'
assert f'project_id = "{project}"' in config.read_text() and 'env(' not in config.read_text()
assert not (root / '.local-tools/supabase-test/supabase/.temp/project-ref').exists(), 'remote links forbidden'

NEW = '20261130190000'
E1 = '20261116140000'
mutation = sys.argv[sys.argv.index('--mutate') + 1] if '--mutate' in sys.argv else None


def migration_text(version):
    return next((root / 'supabase/migrations').glob(f'{version}_*.sql')).read_text()


text = migration_text(NEW).strip()
assert text.startswith('BEGIN;') and text.endswith('COMMIT;'), 'migration must be one BEGIN..COMMIT block'
body = text[len('BEGIN;'):-len('COMMIT;')]
MUTATIONS = {
    'owner': ('IF NOT public.commercial_billing_actor_is_owner(p_shop, p_actor) THEN', 'IF false THEN'),
    'renewal': ('IF NOT public.commercial_settlement_close_renewal_confirmed(p_shop, p_period) THEN', 'IF false THEN'),
    'early': ('IF p_as_of IS NULL OR p_as_of < b.not_before THEN', 'IF p_as_of IS NULL THEN'),
    'deadline': ('AND clock_timestamp() > b.deadline', 'AND false'),
    'grant': ('GRANT EXECUTE ON FUNCTION\n', 'GRANT EXECUTE ON FUNCTION\n  public.commercial_settlement_begin_core(text, uuid, uuid, text, text, timestamptz, timestamptz, timestamptz, text, jsonb, text, text, jsonb, text),\n'),
    'requester': ("CHECK ((requested_by_kind = 'owner') = (requested_by IS NOT NULL))", 'CHECK (true)'),
}
if mutation is not None:
    old, new = MUTATIONS[mutation]
    assert body.count(old) == 1, 'the mutation target must exist exactly once'
    body = body.replace(old, new)


def top_level(sql):
    assert re.search(r'\$[A-Za-z_]\w*\$', sql) is None, 'named dollar quotes are not handled'
    return re.sub(r'\$\$.*?\$\$', '$$$$', sql, flags=re.S)


assert not re.search(r'(?im)^\s*(commit|rollback|begin|start\s+transaction|savepoint|release|abort|end)\b', top_level(body)), \
    'unexpected transaction control inside the migration'


def run(sql):
    result = subprocess.run(
        ['docker', 'exec', '-i', f'supabase_db_{project}', 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'],
        input=sql, text=True, capture_output=True)
    if result.returncode:
        errors = [line for line in result.stderr.splitlines() if 'ERROR:' in line]
        detail = errors[0].split('ERROR:', 1)[1].strip()[:240] if errors else 'no detail'
        extra = ('\n' + result.stderr[-1500:]) if os.environ.get('VERIFY_DEBUG') == '1' else ''
        raise SystemExit(f'FAIL: probe failed ({detail}); the transaction was rolled back; raw output withheld' + extra)
    return result.stdout.strip()


LEDGER = "SELECT count(*) || ':' || max(version) FROM supabase_migrations.schema_migrations"
PRESENT = "SELECT to_regprocedure('public.commercial_settlement_close_overview(uuid)') IS NOT NULL"
ledger_before, present_before = run(LEDGER), run(PRESENT)

e1 = migration_text(E1)
start = e1.index('CREATE OR REPLACE FUNCTION public.commercial_settlement_begin(')
E1_BEGIN = e1[start:e1.index('END $$;', start) + len('END $$;')]
CORE = 'public.commercial_settlement_begin_core(text,uuid,uuid,text,text,timestamptz,timestamptz,timestamptz,text,jsonb,text,text,jsonb,text)'
BEGIN_OWNER = 'public.commercial_settlement_begin(uuid,uuid,text,text,timestamptz,timestamptz,timestamptz,text,jsonb,text,text,jsonb,text)'
CLOSE = 'public.commercial_settlement_close_begin(uuid,uuid,text,text,timestamptz,text,jsonb,text,text,jsonb,text)'
OLD_WORKERS = "('settlement_dispatch', 'delivery_reconcile', 'adjustment_apply', 'subscription_poll')"

REMOVE_NEW = '' if present_before != 't' else f"""
{E1_BEGIN}
DROP FUNCTION {CLOSE};
DROP FUNCTION public.commercial_settlement_close_due(integer, uuid);
DROP FUNCTION public.commercial_settlement_close_record(uuid, uuid, text, text);
DROP FUNCTION public.commercial_settlement_close_overview(uuid);
DROP FUNCTION public.commercial_settlement_close_renewal_confirmed(uuid, uuid);
DROP FUNCTION {CORE};
DROP FUNCTION public.commercial_settlement_close_bounds(timestamptz);
DROP TABLE public.commercial_settlement_close_attempts;
ALTER TABLE public.commercial_settlements DISABLE TRIGGER commercial_settlements_append_only;
DELETE FROM public.commercial_settlements WHERE requested_by IS NULL AND NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = shop_id);
ALTER TABLE public.commercial_settlements ENABLE TRIGGER commercial_settlements_append_only;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM public.commercial_settlements WHERE requested_by IS NULL) THEN
  RAISE EXCEPTION 'clean up system settlements left by a test run first'; END IF;
END $$;
ALTER TABLE public.commercial_settlements DROP CONSTRAINT commercial_settlements_requester_check,
  DROP COLUMN requested_by_kind, ALTER COLUMN requested_by SET NOT NULL;
ALTER TABLE public.commercial_worker_leases DISABLE TRIGGER commercial_worker_leases_guard;
DELETE FROM public.commercial_worker_leases WHERE worker = 'settlement_close';
ALTER TABLE public.commercial_worker_leases ENABLE TRIGGER commercial_worker_leases_guard;
ALTER TABLE public.commercial_worker_leases DROP CONSTRAINT commercial_worker_leases_worker_check;
ALTER TABLE public.commercial_worker_leases ADD CONSTRAINT commercial_worker_leases_worker_check CHECK (worker IN {OLD_WORKERS});
"""


def U(n):
    return f'00000000-0000-4000-8000-0000000d{n:04d}'


def S(n):
    return f'00000000-0000-4000-8000-0000000c{n:04d}'


LEGACY = '00000000-0000-4000-8000-0000000a4001'
SERVICE = """SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true) IS NOT NULL;"""
FP = f"""SELECT 'settlement' AS tbl, id::text AS pk, (to_jsonb(s) - 'requested_by_kind')::text AS content, s.xmin::text AS x, s.ctid::text AS p
  FROM public.commercial_settlements s WHERE id = '{LEGACY}'
 UNION ALL SELECT 'line', id::text, to_jsonb(l)::text, l.xmin::text, l.ctid::text FROM public.commercial_settlement_lines l WHERE settlement_id = '{LEGACY}'
 UNION ALL SELECT 'lease', worker, to_jsonb(w)::text, w.xmin::text, w.ctid::text FROM public.commercial_worker_leases w WHERE worker <> 'settlement_close'"""

# Shops 1..4: closed 15 min ago; renewed (1), not renewed (2); closed 2 h ago, renewed (3); closed 3 min ago, renewed (4).
SHOPS = {1: ('15 minutes', True), 2: ('15 minutes', False), 3: ('2 hours', True), 4: ('3 minutes', True)}
SEED = f"""
CREATE FUNCTION pg_temp.fails(q text, code text, msg text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 EXECUTE q;
 RAISE EXCEPTION 'expected % from: %', code, left(q, 120) USING ERRCODE = 'P0099';
EXCEPTION WHEN others THEN
 IF SQLSTATE = 'P0099' THEN RAISE; END IF;
 IF SQLSTATE <> code OR (msg IS NOT NULL AND SQLERRM <> msg) THEN
  RAISE EXCEPTION 'expected % % but got % (%) from: %', code, coalesce(msg, ''), SQLSTATE, SQLERRM, left(q, 120) USING ERRCODE = 'P0099'; END IF;
END $$;
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES {','.join(f"('{U(n)}','close{n}@example.test',now())" for n in SHOPS)};
INSERT INTO public.shops(id,owner_id,name) VALUES {','.join(f"('{S(n)}','{U(n)}','Fictional close shop {n}')" for n in SHOPS)};
ALTER TABLE public.commercial_membership_events DISABLE TRIGGER commercial_membership_events_append_only;
ALTER TABLE public.commercial_membership_coverage DISABLE TRIGGER commercial_membership_coverage_append_only;
UPDATE public.commercial_membership_events SET effective_at = now() - interval '60 days', recorded_at = now() - interval '60 days' WHERE shop_id IN ({','.join(f"'{S(n)}'" for n in SHOPS)});
UPDATE public.commercial_membership_coverage SET covered_from = now() - interval '60 days', recorded_at = now() - interval '60 days' WHERE shop_id IN ({','.join(f"'{S(n)}'" for n in SHOPS)});
ALTER TABLE public.commercial_membership_events ENABLE TRIGGER commercial_membership_events_append_only;
ALTER TABLE public.commercial_membership_coverage ENABLE TRIGGER commercial_membership_coverage_append_only;
{SERVICE}
""" + '\n'.join(f"""
DO $$
DECLARE r jsonb; e timestamptz := date_trunc('second', clock_timestamp()) - interval '{ago}';
BEGIN
 r := public.commercial_checkout_begin('{S(n)}', '{U(n)}', '2026-11-03.v1', 'founder-pilot', 'gradia_founder_pilot_2026_11_monthly', 'agents', repeat('a', 64));
 PERFORM public.commercial_checkout_bind_customer('{S(n)}', '{U(n)}', (r->>'attempt_id')::uuid, 'cus_VerifyClose{n:04d}');
 PERFORM public.commercial_subscription_apply_evidence('{S(n)}', 'sub_VerifyClose{n:04d}', 'cus_VerifyClose{n:04d}', 'active', '2026-11-03.v1', 'founder-pilot',
   'gradia_founder_pilot_2026_11_monthly', 'reviewed_reconciliation', 'evt_close_a{n:04d}', e - interval '30 days', false, NULL,
   e - interval '30 days', e, e - interval '30 days');
 {f"PERFORM public.commercial_subscription_apply_evidence('{S(n)}', 'sub_VerifyClose{n:04d}', 'cus_VerifyClose{n:04d}', 'active', '2026-11-03.v1', 'founder-pilot', 'gradia_founder_pilot_2026_11_monthly', 'reviewed_reconciliation', 'evt_close_b{n:04d}', e + interval '1 second', false, NULL, e, e + interval '30 days', e - interval '30 days');" if renewed else ''}
END $$;""" for n, (ago, renewed) in SHOPS.items()) + f"""
INSERT INTO public.commercial_settlements (id, shop_id, catalog_version, plan_key, window_start, window_end, as_of, evidence_digest, document_digest,
  document, base_cents, seat_cents, usage_cents, usage_cap_cents, total_cents, mapping_version, stripe_customer_id, account_version, requested_by, idempotency_key)
VALUES ('{LEGACY}', '{S(1)}', '2026-11-03.v1', 'founder-pilot', '2026-01-01Z', '2026-02-01Z', '2026-02-02Z',
  repeat('a',64), repeat('b',64), '{{}}'::jsonb, 19900, 0, 0, 10000, 19900, 'verify-fixture', 'cus_VerifyClose0001', 1, '{U(1)}', 'cset.v1.legacyverifyfixture0004');
INSERT INTO public.commercial_settlement_lines (settlement_id, shop_id, component, billed_quantity, charge_cents, delivery_status)
VALUES ('{LEGACY}', '{S(1)}', 'qualified_lead', '0', 0, 'not_required');
CREATE TEMP TABLE legacy_fp AS {FP};
"""

PROBES = f"""
DO $$
DECLARE n integer; f text; r text;
BEGIN
 SELECT count(*) INTO n FROM legacy_fp a JOIN ({FP}) c USING (tbl, pk) WHERE (a.content, a.x, a.p) IS DISTINCT FROM (c.content, c.x, c.p);
 IF n <> 0 OR (SELECT count(*) FROM legacy_fp) <> (SELECT count(*) FROM ({FP}) c) THEN RAISE EXCEPTION 'legacy rows were rewritten'; END IF;
 IF (SELECT requested_by_kind FROM public.commercial_settlements WHERE id = '{LEGACY}') <> 'owner' THEN RAISE EXCEPTION 'a legacy settlement must read as owner'; END IF;
 IF (SELECT count(*) FROM public.commercial_worker_leases WHERE worker = 'settlement_close' AND holder_token IS NULL AND generation = 0) <> 1 THEN
  RAISE EXCEPTION 'exactly one idle settlement_close lease row expected'; END IF;
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  FOREACH f IN ARRAY ARRAY['{CORE}', 'public.commercial_settlement_close_bounds(timestamptz)', 'public.commercial_settlement_close_renewal_confirmed(uuid,uuid)'] LOOP
   IF has_function_privilege(r, f, 'EXECUTE') THEN RAISE EXCEPTION '% must not be executable by %', f, r; END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['{CLOSE}', '{BEGIN_OWNER}', 'public.commercial_settlement_close_due(integer,uuid)',
    'public.commercial_settlement_close_record(uuid,uuid,text,text)', 'public.commercial_settlement_close_overview(uuid)'] LOOP
   IF has_function_privilege(r, f, 'EXECUTE') IS DISTINCT FROM (r = 'service_role') THEN RAISE EXCEPTION 'wrong ACL on % for %', f, r; END IF;
  END LOOP;
  IF has_table_privilege(r, 'public.commercial_settlement_close_attempts', 'INSERT') OR has_table_privilege(r, 'public.commercial_settlement_close_attempts', 'UPDATE')
   OR has_table_privilege(r, 'public.commercial_settlement_close_attempts', 'DELETE') OR has_table_privilege(r, 'public.commercial_settlement_close_attempts', 'TRUNCATE')
   OR has_table_privilege(r, 'public.commercial_settlement_close_attempts', 'SELECT') IS DISTINCT FROM (r = 'service_role') THEN
   RAISE EXCEPTION 'wrong table privilege for %', r; END IF;
 END LOOP;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.commercial_settlement_close_attempts'::regclass) THEN RAISE EXCEPTION 'RLS off'; END IF;
END $$;

-- Requests are built by the real evidence reader; documents here are hand-built base-only (or one $5 lead delivery).
CREATE FUNCTION pg_temp.doc(p public.commercial_subscription_periods, cents integer) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('document_version','settlement.v1','state','ok','catalog_version','2026-11-03.v1','plan_key','founder-pilot','currency','usd',
  'window_start', p.period_start, 'window_end', p.period_end, 'base_cents', 19900, 'seat_cents', 0, 'usage_cents', cents, 'usage_cap_cents', 10000,
  'total_cents', 19900 + cents, 'components', (SELECT jsonb_agg(jsonb_build_object('component', c, 'included_quantity', NULL, 'recognized_quantity', NULL,
    'billed_quantity', CASE WHEN c = 'qualified_lead' AND cents > 0 THEN '1' ELSE '0' END, 'charge_cents', CASE WHEN c = 'qualified_lead' THEN cents ELSE 0 END) ORDER BY c)
   FROM unnest(ARRAY['standard_digital_outcome','qualified_lead','confirmed_appointment','inbound_voice_agent_minute','sms_segment','extra_operator_seat_proration']) c))
$$;
CREATE FUNCTION pg_temp.close(p_shop uuid, cents integer) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE p public.commercial_subscription_periods; e jsonb;
BEGIN
 SELECT * INTO p FROM public.commercial_subscription_periods WHERE shop_id = p_shop ORDER BY period_start LIMIT 1;
 e := public.commercial_settlement_evidence(p_shop, p.period_start, p.period_end);
 RETURN public.commercial_settlement_close_begin(p_shop, p.id, '2026-11-03.v1', 'founder-pilot', (e->>'as_of')::timestamptz, e->>'evidence_digest',
  pg_temp.doc(p, cents), repeat(md5(pg_temp.doc(p, cents)::text), 2), 'verify-mapping.v1',
  CASE WHEN cents = 0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('component','qualified_lead','value_basis','billed_quantity','event_name','verify_lead',
   'event_value','1','provider_identifier','gradia-cb-settle-' || replace(p_shop::text,'-',''),'event_timestamp', p.period_end - interval '1 second')) END,
  'cset.v1.verifyclose.' || p_shop::text);
END $$;

-- Browser roles are refused by the function itself, not only by the ACL.
SELECT set_config('request.jwt.claims', '{{"role":"authenticated","sub":"{U(1)}"}}', true) IS NOT NULL;
SELECT pg_temp.fails($q$SELECT public.commercial_settlement_close_due(10, NULL)$q$, '42501');
SELECT pg_temp.fails($q$SELECT public.commercial_settlement_close_overview(NULL)$q$, '42501');
SELECT pg_temp.fails($q$SELECT public.commercial_settlement_close_record('{S(1)}', '{U(1)}', 'blocked', 'usage_cap_exceeded')$q$, '42501');
{SERVICE}

-- Only shops 1 and 3 are due: renewal confirmed, past the evidence delay.
DO $$ BEGIN
 IF (SELECT coalesce(string_agg(d->>'shop_id', ',' ORDER BY d->>'shop_id'), '') FROM jsonb_array_elements(public.commercial_settlement_close_due(100, NULL)) d
      WHERE (d->>'shop_id') LIKE '00000000-0000-4000-8000-0000000c%') <> '{S(1)},{S(3)}' THEN RAISE EXCEPTION 'worklist is wrong'; END IF;
END $$;
SELECT pg_temp.fails($q$SELECT pg_temp.close('{S(2)}', 0)$q$, 'CB422', 'Renewal is not confirmed');
SELECT pg_temp.fails($q$SELECT pg_temp.close('{S(4)}', 0)$q$, 'CB422', 'Period close is too early');
SELECT pg_temp.fails($q$SELECT pg_temp.close('{S(3)}', 500)$q$, 'CB422', 'Period close deadline has passed');
DO $$
DECLARE a jsonb; b jsonb;
BEGIN
 a := pg_temp.close('{S(1)}', 500);
 b := pg_temp.close('{S(1)}', 500);
 IF a->>'action' <> 'created' OR b->>'action' <> 'replay' OR a->>'settlement_id' <> b->>'settlement_id' THEN RAISE EXCEPTION 'close/replay: % %', a, b; END IF;
 IF (SELECT requested_by_kind || coalesce(requested_by::text, '') FROM public.commercial_settlements WHERE id = (a->>'settlement_id')::uuid) <> 'system_period_close' THEN
  RAISE EXCEPTION 'the system requester must be recorded and name nobody'; END IF;
 -- late but nothing to send
 IF pg_temp.close('{S(3)}', 0)->>'action' <> 'created' THEN RAISE EXCEPTION 'a late zero-send period must close'; END IF;
END $$;
SELECT pg_temp.fails($q$SELECT pg_temp.close('{S(1)}', 0)$q$, 'CB409');

-- The owner entry point still needs a live owner of that exact shop; the system cannot be impersonated through it.
SELECT pg_temp.fails($q$SELECT public.commercial_settlement_begin('{S(2)}', NULL, '2026-11-03.v1', 'founder-pilot', now() - interval '30 days', now() - interval '15 minutes', now(), repeat('a',64), '{{}}', repeat('b',64), 'verify-mapping.v1', '[]', 'cset.v1.verifyowner0000001')$q$, '42501', 'Owner authority required');
SELECT pg_temp.fails($q$SELECT public.commercial_settlement_begin('{S(2)}', '{U(1)}', '2026-11-03.v1', 'founder-pilot', now() - interval '30 days', now() - interval '15 minutes', now(), repeat('a',64), '{{}}', repeat('b',64), 'verify-mapping.v1', '[]', 'cset.v1.verifyowner0000001')$q$, '42501', 'Owner authority required');
-- Kind and person always agree.
SELECT pg_temp.fails($q$INSERT INTO public.commercial_settlements (shop_id, catalog_version, plan_key, window_start, window_end, as_of, evidence_digest, document_digest, document, base_cents, seat_cents, usage_cents, usage_cap_cents, total_cents, mapping_version, stripe_customer_id, account_version, requested_by, requested_by_kind, idempotency_key)
 VALUES ('{S(2)}', '2026-11-03.v1', 'founder-pilot', '2026-01-01Z', '2026-02-01Z', '2026-02-02Z', repeat('a',64), repeat('b',64), '{{}}', 0, 0, 0, 0, 0, 'verify-fixture', 'cus_VerifyClose0002', 1, NULL, 'owner', 'cset.v1.verifyrequester0001')$q$, '23514');
SELECT public.commercial_settlement_close_record('{S(2)}', (SELECT id FROM public.commercial_subscription_periods WHERE shop_id = '{S(2)}'), 'blocked', 'usage_cap_exceeded') IS NOT NULL;
SELECT pg_temp.fails($q$UPDATE public.commercial_settlement_close_attempts SET code = 'x_code' WHERE shop_id = '{S(2)}'$q$, '42501');
SELECT pg_temp.fails($q$DELETE FROM public.commercial_settlement_close_attempts WHERE shop_id = '{S(2)}'$q$, '42501');
SELECT pg_temp.fails($q$TRUNCATE public.commercial_settlement_close_attempts$q$, '42501');
DO $$ BEGIN
 DELETE FROM public.shops WHERE id = '{S(2)}';
 IF EXISTS (SELECT 1 FROM public.commercial_settlement_close_attempts WHERE shop_id = '{S(2)}') THEN RAISE EXCEPTION 'attempts must cascade with the shop'; END IF;
END $$;
"""

run('\n'.join(['BEGIN;', REMOVE_NEW, SEED, body, PROBES, 'ROLLBACK;']))
assert run(LEDGER) == ledger_before, 'ledger changed'
assert run(PRESENT) == present_before, 'the probe must leave the stack exactly as it found it'
if mutation is not None:
    raise SystemExit(f'UNEXPECTED PASS: the probe did not detect the {mutation} mutation')
print('PASS: commercial period close upgrade, authority, window, renewal, replay, immutability (rolled back)')
