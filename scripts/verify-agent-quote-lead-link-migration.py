"""Non-destructive upgrade probe for the lead-to-draft-quote link migration (20261202120000).

Everything runs inside ONE transaction on an unlinked disposable stack and ends with ROLLBACK, so no database state is
ever changed. Inside it the probe
  1. drops `create_agent_lead_quote` if this stack already has it (otherwise there is nothing to remove),
  2. seeds two fictional shops with owners, customers, vehicles, leads and approved or pending proposals,
  3. applies the migration's REAL SQL text and proves: SECURITY DEFINER with an empty search_path; EXECUTE for
     `authenticated` and `service_role` only; a caller who is not the shop's owner is refused; a proposal that is not an
     approved create_quote, a lead the approval did not name (or named two ways, or named through another shop's or
     another kind of proposal), a lead on another customer's record, a lead that already has a quote, another shop's
     lead or customer, and any discount are refused and write nothing; the named lead, directly or through its saved
     create_lead proposal, gets one draft linked both ways; a replay writes nothing,
  4. rolls everything back and confirms the migration ledger and the function's presence are as before.
`--mutate NAME` weakens the migration text on purpose and the probe MUST then FAIL; `--mutate all` runs every mutation
and reports how many were caught. `--acceptance` targets gradia-release-acceptance instead of gradia-isolated-tests.
No credential-bearing output is printed.
"""
from pathlib import Path
import os
import re
import subprocess
import sys

root = Path(__file__).resolve().parent.parent
project = 'gradia-release-acceptance' if '--acceptance' in sys.argv else 'gradia-isolated-tests'
assert project in ('gradia-isolated-tests', 'gradia-release-acceptance')
config = root / 'tests/supabase/config.toml'
assert 'project_id = "gradia-isolated-tests"' in config.read_text() and 'env(' not in config.read_text()
for link in ('.local-tools/supabase-test/supabase/.temp/project-ref', '.local-tools/supabase-acceptance/supabase/.temp/project-ref'):
    assert not (root / link).exists(), 'remote links forbidden'

VERSION = '20261202120000'
FN = 'public.create_agent_lead_quote(uuid,uuid,uuid,jsonb)'
text = next((root / 'supabase/migrations').glob(f'{VERSION}_*.sql')).read_text().strip()
assert text.startswith('BEGIN;') and text.endswith('COMMIT;'), 'migration must be one BEGIN..COMMIT block'
BODY = text[len('BEGIN;'):-len('COMMIT;')]

MUTATIONS = {
    'owner': ("IF auth.role() IS DISTINCT FROM 'service_role' AND (shop_owner IS NULL OR shop_owner IS DISTINCT FROM auth.uid()) THEN", 'IF false THEN'),
    'grant': ('TO authenticated, service_role;', 'TO anon, authenticated, service_role;'),
    'definer': ('SECURITY DEFINER', 'SECURITY INVOKER'),
    'approved': ("OR a.status::text<>'approved'", ''),
    'reference': ('IF named IS DISTINCT FROM p_lead::text THEN', 'IF false THEN'),
    'customer': ('IF l.customer_id IS NULL OR l.customer_id<>c THEN', 'IF false THEN'),
    'quoted': ('IF l.quote_id IS NOT NULL THEN', 'IF false THEN'),
    'discount': ('IF sub<0 OR dis<>0 OR tot<>sub THEN', 'IF sub<0 THEN'),
    'shoplead': ('FROM public.leads WHERE shop_id=p_shop AND id=p_lead FOR UPDATE', 'FROM public.leads WHERE id=p_lead FOR UPDATE'),
    'shopaction': ("WHERE la.shop_id=p_shop AND la.id::text=a.payload->>'lead_action_id'", "WHERE la.id::text=a.payload->>'lead_action_id'"),
    'leadtype': ("AND la.action_type::text='create_lead' AND la.status::text='approved'", "AND la.status::text='approved'"),
}


def top_level(sql):
    assert re.search(r'\$[A-Za-z_]\w*\$', sql) is None, 'named dollar quotes are not handled'
    return re.sub(r'\$\$.*?\$\$', '$$$$', sql, flags=re.S)


assert not re.search(r'(?im)^\s*(commit|rollback|begin|start\s+transaction|savepoint|release|abort|end)\b', top_level(BODY)), \
    'unexpected transaction control inside the migration'


def run(sql):
    return subprocess.run(
        ['docker', 'exec', '-i', f'supabase_db_{project}', 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'],
        input=sql, text=True, capture_output=True)


def scalar(sql):
    result = run(sql)
    if result.returncode:
        raise SystemExit('FAIL: could not read the stack state')
    return result.stdout.strip()


def ID(kind, n):
    return f'00000000-0000-4000-8000-{kind}11{n:09d}'


U1, U2 = ID('a', 1), ID('a', 2)
S1, S2 = ID('b', 1), ID('b', 2)
C1, C2, C3 = ID('c', 1), ID('c', 2), ID('c', 3)
V1, V2 = ID('d', 1), ID('d', 2)
L1, L2, L3, L4 = ID('e', 1), ID('e', 2), ID('e', 3), ID('e', 4)
# Lead proposals: saved (L2), still pending, another shop's crafted to name L2, another kind with L2 as its result.
LA2, LAP, LAX, NOTE = ID('f', 1), ID('f', 2), ID('f', 3), ID('f', 4)
# Quote proposals in shop 1 unless noted.
Q1, Q1B, Q2, Q3, Q4, Q5, Q6, Q7, Q8, QS2 = (ID('f', n) for n in range(11, 21))


def probe_sql(body):
    def claims(uid):
        return f"SELECT set_config('request.jwt.claims', '{{\"role\":\"authenticated\",\"sub\":\"{uid}\"}}', true) IS NOT NULL;"
    service = """SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true) IS NOT NULL;"""
    nobody = "SELECT set_config('request.jwt.claims', '', true) IS NOT NULL;"
    draft = f"""jsonb_build_object('customer_id','{C1}','vehicle_id','{V1}','line_items',jsonb_build_array(jsonb_build_object('name','Fictional Detail','price_cents',25000)),'subtotal_cents',25000,'discount_cents',0,'total_cents',25000,'internal_note','Fictional probe draft')"""
    remove = f"DROP FUNCTION IF EXISTS {FN};"
    return f"""
BEGIN;
{remove}
CREATE FUNCTION pg_temp.fails(q text, code text, msg text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 EXECUTE q;
 RAISE EXCEPTION 'expected % from: %', code, left(q, 160) USING ERRCODE = 'P0099';
EXCEPTION WHEN others THEN
 IF SQLSTATE = 'P0099' THEN RAISE; END IF;
 IF SQLSTATE <> code OR (msg IS NOT NULL AND SQLERRM <> msg) THEN
  RAISE EXCEPTION 'expected % % but got % (%) from: %', code, coalesce(msg, ''), SQLSTATE, SQLERRM, left(q, 160) USING ERRCODE = 'P0099'; END IF;
END $$;
CREATE FUNCTION pg_temp.ok(cond boolean, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF cond IS NOT TRUE THEN RAISE EXCEPTION 'probe: %', what USING ERRCODE = 'P0098'; END IF; END $$;
CREATE FUNCTION pg_temp.quotes(shop uuid) RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM public.quotes WHERE shop_id = shop $$;

INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ('{U1}','quote-link-1@example.test',now()),('{U2}','quote-link-2@example.test',now());
INSERT INTO public.shops(id,owner_id,name) VALUES ('{S1}','{U1}','Fictional link shop 1'),('{S2}','{U2}','Fictional link shop 2');
INSERT INTO public.customers(id,shop_id,name,phone) VALUES
 ('{C1}','{S1}','Fictional Ada','+15550001101'),('{C2}','{S1}','Fictional Bo','+15550001102'),('{C3}','{S2}','Fictional Cy','+15550001103');
INSERT INTO public.vehicles(id,shop_id,customer_id,year,make,model) VALUES ('{V1}','{S1}','{C1}',2022,'Tesla','Model Y'),('{V2}','{S1}','{C2}',2020,'Honda','Civic');
INSERT INTO public.leads(id,shop_id,customer_id,customer_name,phone,status,stage) VALUES
 ('{L1}','{S1}','{C1}','Fictional Ada','+15550001101','new','new'),('{L2}','{S1}','{C1}','Fictional Ada','+15550001101','new','new'),
 ('{L3}','{S1}','{C2}','Fictional Bo','+15550001102','new','new'),('{L4}','{S2}','{C3}','Fictional Cy','+15550001103','new','new');
{service}
INSERT INTO public.pending_actions(id,shop_id,action_type,payload,requested_by,status,result_id,decided_at) VALUES
 ('{LA2}','{S1}','create_lead','{{}}','{U1}','approved','{L2}',now()),
 ('{LAP}','{S1}','create_lead','{{}}','{U1}','pending',NULL,NULL),
 ('{LAX}','{S2}','create_lead','{{}}','{U2}','approved','{L2}',now()),
 ('{NOTE}','{S1}','add_note','{{}}','{U1}','approved','{L2}',now()),
 ('{Q1}','{S1}','create_quote','{{"lead_id":"{L1}"}}','{U1}','approved',NULL,now()),
 ('{Q1B}','{S1}','create_quote','{{"lead_id":"{L1}"}}','{U1}','approved',NULL,now()),
 ('{Q2}','{S1}','create_quote','{{"lead_action_id":"{LA2}"}}','{U1}','approved',NULL,now()),
 ('{Q3}','{S1}','create_quote','{{"lead_id":"{L1}"}}','{U1}','pending',NULL,NULL),
 ('{Q4}','{S1}','create_quote','{{"lead_action_id":"{LAP}"}}','{U1}','approved',NULL,now()),
 ('{Q5}','{S1}','create_quote','{{"lead_id":"{L1}","lead_action_id":"{LA2}"}}','{U1}','approved',NULL,now()),
 ('{Q6}','{S1}','create_quote','{{"lead_id":null}}','{U1}','approved',NULL,now()),
 ('{Q7}','{S1}','create_quote','{{"lead_action_id":"{LAX}"}}','{U1}','approved',NULL,now()),
 ('{Q8}','{S1}','create_quote','{{"lead_action_id":"{NOTE}"}}','{U1}','approved',NULL,now()),
 ('{QS2}','{S2}','create_quote','{{"lead_id":"{L4}"}}','{U2}','approved',NULL,now());

{body}

CREATE FUNCTION pg_temp.link(shop uuid, act uuid, lead uuid, quote jsonb) RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.create_agent_lead_quote(shop, act, lead, quote) $$;

-- Structure and grants.
SELECT pg_temp.ok((SELECT prosecdef FROM pg_proc WHERE oid = '{FN}'::regprocedure), 'SECURITY DEFINER');
SELECT pg_temp.ok((SELECT proconfig = ARRAY['search_path=""'] FROM pg_proc WHERE oid = '{FN}'::regprocedure), 'empty search_path');
SELECT pg_temp.ok(NOT has_function_privilege('anon', '{FN}', 'EXECUTE'), 'anon cannot execute');
SELECT pg_temp.ok(has_function_privilege('authenticated', '{FN}', 'EXECUTE') AND has_function_privilege('service_role', '{FN}', 'EXECUTE'), 'owner sessions and the service role can execute');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) x WHERE p.oid = '{FN}'::regprocedure AND x.grantee = 0), 'no PUBLIC grant');

-- Not the shop's owner, or no identity at all: refused before anything is read.
{claims(U2)}
SELECT pg_temp.fails($q$SELECT pg_temp.link('{S1}','{Q1}','{L1}',{draft})$q$, '42501', 'Quote link not authorized');
{nobody}
SELECT pg_temp.fails($q$SELECT pg_temp.link('{S1}','{Q1}','{L1}',{draft})$q$, '42501', 'Quote link not authorized');
{claims(U1)}
SELECT pg_temp.fails($q$SELECT pg_temp.link('{S2}','{QS2}','{L4}',{draft})$q$, '42501', 'Quote link not authorized');

-- Refusals: the right shape, written nowhere.
SELECT pg_temp.ok(pg_temp.link('{S1}','{Q3}','{L1}',{draft}) = '{{"status":"refused","reason":"action"}}', 'a pending proposal is refused');
SELECT pg_temp.ok(pg_temp.link('{S1}','{LA2}','{L1}',{draft}) = '{{"status":"refused","reason":"action"}}', 'another kind of proposal is refused');
SELECT pg_temp.ok(pg_temp.link('{S1}','{QS2}','{L1}',{draft}) = '{{"status":"refused","reason":"action"}}', 'another shop''s proposal is refused');
SELECT pg_temp.ok(pg_temp.link('{S1}','{Q1}','{L2}',{draft}) = '{{"status":"refused","reason":"reference"}}', 'a lead the approval did not name is refused');
SELECT pg_temp.ok(pg_temp.link('{S1}','{Q4}','{L2}',{draft}) = '{{"status":"refused","reason":"reference"}}', 'a lead proposal that is still pending names no lead');
SELECT pg_temp.ok(pg_temp.link('{S1}','{Q5}','{L1}',{draft}) = '{{"status":"refused","reason":"reference"}}', 'a lead named two ways is refused');
SELECT pg_temp.ok(pg_temp.link('{S1}','{Q6}','{L1}',{draft}) = '{{"status":"refused","reason":"reference"}}', 'a proposal that names no lead is refused');
SELECT pg_temp.ok(pg_temp.link('{S1}','{Q7}','{L2}',{draft}) = '{{"status":"refused","reason":"reference"}}', 'another shop''s lead proposal names no lead here');
SELECT pg_temp.ok(pg_temp.link('{S1}','{Q8}','{L2}',{draft}) = '{{"status":"refused","reason":"reference"}}', 'a proposal of another kind names no lead');
SELECT pg_temp.ok(pg_temp.link('{S1}','{Q1}','{L4}',{draft}) = '{{"status":"refused","reason":"lead_missing"}}', 'another shop''s lead is not found');
SELECT pg_temp.ok(pg_temp.link('{S1}','{Q1}','{L1}',{draft} || '{{"customer_id":"{C3}","vehicle_id":null}}') = '{{"status":"refused","reason":"customer"}}', 'another shop''s customer is not found');
SELECT pg_temp.ok(pg_temp.link('{S1}','{Q1}','{L1}',{draft} || '{{"customer_id":"{C2}","vehicle_id":"{V2}"}}') = '{{"status":"refused","reason":"customer_mismatch"}}', 'a lead on another customer''s record is refused');
SELECT pg_temp.fails($q$SELECT pg_temp.link('{S1}','{Q1}','{L1}',{draft} || '{{"discount_cents":100,"total_cents":24900}}')$q$, '22023');
SELECT pg_temp.fails($q$SELECT pg_temp.link('{S1}','{Q1}','{L1}',{draft} || '{{"total_cents":1}}')$q$, '22023');
SELECT pg_temp.fails($q$SELECT pg_temp.link('{S1}','{Q1}','{L1}',{draft} || '{{"subtotal_cents":-5,"total_cents":-5}}')$q$, '22023');
SELECT pg_temp.fails($q$SELECT pg_temp.link('{S1}','{Q1}','{L1}',{draft} || '{{"vehicle_id":"{V2}"}}')$q$, '22023');
SELECT pg_temp.fails($q$SELECT pg_temp.link('{S1}','{Q1}','{L1}',{draft} - 'line_items')$q$, '22023');
SELECT pg_temp.ok(pg_temp.quotes('{S1}') = 0 AND pg_temp.quotes('{S2}') = 0, 'refusals wrote no quote');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.leads WHERE id IN ('{L1}','{L2}','{L3}','{L4}') AND quote_id IS NOT NULL), 'refusals linked no lead');
SELECT pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.pending_actions WHERE shop_id IN ('{S1}','{S2}') AND action_type = 'create_quote' AND result_id IS NOT NULL), 'refusals recorded no result');

-- The named lead gets one draft, linked both ways; a replay writes nothing; a second proposal for it is refused.
DO $$
DECLARE r jsonb; q uuid; again jsonb;
BEGIN
 r := pg_temp.link('{S1}','{Q1}','{L1}',{draft});
 PERFORM pg_temp.ok(r->>'status' = 'linked' AND r->>'lead_id' = '{L1}', 'the named lead is linked: ' || r::text);
 q := (r->>'quote_id')::uuid;
 PERFORM pg_temp.ok(EXISTS (SELECT 1 FROM public.quotes WHERE id = q AND shop_id = '{S1}' AND customer_id = '{C1}' AND vehicle_id = '{V1}' AND lead_id = '{L1}'
  AND status = 'draft' AND created_by = 'agent' AND sent_at IS NULL AND sent_via IS NULL AND subtotal_cents = 25000 AND discount_cents = 0 AND total_cents = 25000
  AND jsonb_array_length(line_items) = 1 AND internal_note = 'Fictional probe draft'), 'one unsent agent draft for the lead''s customer');
 PERFORM pg_temp.ok((SELECT quote_id = q AND stage = 'new' AND status = 'new' FROM public.leads WHERE id = '{L1}'), 'the lead points back and keeps its stage');
 PERFORM pg_temp.ok((SELECT result_id = q AND status = 'approved' FROM public.pending_actions WHERE id = '{Q1}'), 'the approval records its draft');
 again := pg_temp.link('{S1}','{Q1}','{L1}',{draft});
 PERFORM pg_temp.ok(again = jsonb_build_object('status','replayed','quote_id',q,'linked',true), 'a replay reports the same draft: ' || again::text);
 PERFORM pg_temp.ok(pg_temp.link('{S1}','{Q1B}','{L1}',{draft}) = '{{"status":"refused","reason":"lead_quoted"}}', 'a second proposal for a quoted lead is refused');
 PERFORM pg_temp.ok(pg_temp.quotes('{S1}') = 1 AND (SELECT quote_id FROM public.leads WHERE id = '{L1}') = q, 'still exactly one draft for the lead');
 PERFORM pg_temp.ok((SELECT result_id IS NULL FROM public.pending_actions WHERE id = '{Q1B}'), 'the refused proposal records nothing');
 PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM public.appointments WHERE shop_id = '{S1}'), 'nothing is booked');
END $$;

-- Through the saved create_lead proposal, and for the service role (server-side approvals).
DO $$
DECLARE r jsonb;
BEGIN
 r := pg_temp.link('{S1}','{Q2}','{L2}',{draft});
 PERFORM pg_temp.ok(r->>'status' = 'linked' AND (SELECT quote_id::text FROM public.leads WHERE id = '{L2}') = r->>'quote_id', 'linked through the saved lead proposal: ' || r::text);
END $$;
{service}
DO $$
DECLARE r jsonb;
BEGIN
 r := pg_temp.link('{S2}','{QS2}','{L4}',{draft} || '{{"customer_id":"{C3}","vehicle_id":null}}');
 PERFORM pg_temp.ok(r->>'status' = 'linked' AND (SELECT shop_id FROM public.quotes WHERE id = (r->>'quote_id')::uuid) = '{S2}', 'the service role links in its shop: ' || r::text);
 PERFORM pg_temp.ok(pg_temp.quotes('{S1}') = 2 AND pg_temp.quotes('{S2}') = 1, 'one draft per linked approval');
END $$;
SELECT 'PROBE_OK';
ROLLBACK;
"""


def probe(mutation=None):
    body = BODY
    if mutation is not None:
        old, new = MUTATIONS[mutation]
        assert body.count(old) == 1, f'the mutation target for {mutation} must exist exactly once'
        body = body.replace(old, new)
    result = run(probe_sql(body))
    errors = [line for line in result.stderr.splitlines() if 'ERROR:' in line]
    detail = errors[0].split('ERROR:', 1)[1].strip()[:240] if errors else ''
    passed = result.returncode == 0 and result.stdout.strip().endswith('PROBE_OK')
    if not passed and os.environ.get('VERIFY_DEBUG') == '1':
        print(result.stderr[-2000:], file=sys.stderr)
    return passed, detail


LEDGER = "SELECT count(*) || ':' || max(version) FROM supabase_migrations.schema_migrations"
PRESENT = f"SELECT to_regprocedure('{FN}') IS NOT NULL"
ledger_before, present_before = scalar(LEDGER), scalar(PRESENT)
mutate = sys.argv[sys.argv.index('--mutate') + 1] if '--mutate' in sys.argv else None
if mutate == 'all':
    caught = []
    for name in MUTATIONS:
        passed, detail = probe(name)
        caught.append(not passed)
        print(f"{'caught' if not passed else 'MISSED'}: {name}" + (f' ({detail})' if detail and not passed else ''))
    outcome = f'{sum(caught)}/{len(caught)} mutations caught'
else:
    passed, detail = probe(mutate)
    outcome = 'PASS' if passed else f'FAIL ({detail or "no detail"})'
if (scalar(LEDGER), scalar(PRESENT)) != (ledger_before, present_before):
    raise SystemExit('FAIL: the stack changed; it must not')
print(f'{project}: ledger {ledger_before} unchanged, function present before: {present_before}. {outcome}' + (f' [mutation {mutate}]' if mutate and mutate != 'all' else ''))
if mutate == 'all':
    sys.exit(0 if all(caught) else 1)
sys.exit(0 if passed else 1)
