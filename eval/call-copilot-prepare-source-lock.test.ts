import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, it } from "vitest"

import { PR_F_REVIEW_FILES } from "./_call-copilot-pr-f-files"
import { PREPARE_FILES } from "./_call-copilot-prepare-files"

/**
 * Completion orchestration adds ONE explicit, owner-requested path from a call's sealed evidence to approval-required
 * proposals, a model-backed extractor behind the provider boundary, and a durable output cache. These locks keep it that
 * way: no webhook, route or cron trigger, no caller-chosen tenant, member, evidence or lead, no vendor code outside the
 * boundary, no second executor, and a migration that only adds the cache contract (service role only).
 */
const ROOT = join(__dirname, "..")
const SRC = join(ROOT, "src")
const LIB = join(SRC, "lib", "call-copilot")
const MIGRATIONS = join(ROOT, "supabase", "migrations")
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p] })
const read = (p: string) => readFileSync(p, "utf8")
const rel = (p: string) => relative(ROOT, p)
/** Comments removed, so prose is not mistaken for code. */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
const sqlCode = (s: string) => s.replace(/--.*$/gm, "")
const sources = walk(SRC).filter((p) => /\.(ts|tsx)$/.test(p))
const importers = (module: string) => sources.filter((p) => new RegExp(`from\\s+["']${module.replace(/[/.]/g, "\\$&")}["']`).test(code(read(p)))).map(rel).sort()

const ACTION = join(SRC, "app", "actions", "call-copilot-prepare.ts")
const PREPARE = join(LIB, "prepare.ts")
const PROPOSALS = join(LIB, "proposals.ts")
const EXTRACTOR = join(SRC, "lib", "provider-boundary", "call-extractor.ts")
const migrationFile = readdirSync(MIGRATIONS).find((f) => f.endsWith("_call_copilot_prepare.sql"))!
const sql = read(join(MIGRATIONS, migrationFile))
const body = sqlCode(sql)
const fn = (name: string) => {
  const start = body.indexOf(`CREATE FUNCTION public.${name}(`)
  return body.slice(start, body.indexOf("END $$;", start))
}

describe("the Prepare path (TypeScript)", () => {
  it("the allow-listed files exist and each one names Call Copilot (so the list is exact, not padded)", () => {
    for (const f of PREPARE_FILES) expect(read(join(ROOT, f)), f).toMatch(/call-copilot|call_copilot/)
  })

  it("vendor code lives only in the provider boundary: two files import the model SDK, and the Call Copilot module imports neither it nor the boundary", () => {
    expect(importers("@anthropic-ai/sdk")).toEqual(["src/lib/provider-boundary/call-extractor.ts", "src/lib/provider-boundary/menu-reader.ts"])
    for (const p of walk(LIB)) expect(code(read(p)), rel(p)).not.toMatch(/@anthropic-ai|@\/lib\/provider-boundary|provider-boundary\//)
    // only the server action builds the extractor; the slot reads availability and identity constants only
    expect(importers("@/lib/provider-boundary/call-extractor")).toEqual(["src/app/actions/call-copilot-prepare.ts", "src/components/gradia/call-review/prepare-slot.tsx"])
    expect(code(read(join(SRC, "components", "gradia", "call-review", "prepare-slot.tsx")))).not.toMatch(/callExtractorFromEnvironment|createCallExtractor/)
  })

  it("is reachable only from the owner's explicit request: no API route, route handler, webhook, cron or the team route", () => {
    expect(importers("@/lib/call-copilot/prepare")).toEqual(["src/app/actions/call-copilot-prepare.ts", "src/lib/call-review/prepare-result.ts"])
    expect(code(read(join(SRC, "lib", "call-review", "prepare-result.ts")))).toMatch(/import type \{ PrepareOutcome \} from "@\/lib\/call-copilot\/prepare"/)
    expect(importers("@/app/actions/call-copilot-prepare")).toEqual(["src/components/gradia/call-review/prepare-panel.tsx"])
    expect(importers("@/components/gradia/call-review/prepare-slot")).toEqual(["src/app/(dashboard)/calls/copilot/[callId]/page.tsx"])
    expect(importers("./prepare-panel")).toEqual(["src/components/gradia/call-review/prepare-slot.tsx"])
    const triggers = sources.filter((p) => /\/api\/|route\.ts$|webhook|cron|worker|inngest|queue/i.test(rel(p)))
    for (const p of triggers) expect(code(read(p)), rel(p)).not.toMatch(/prepareFromCall|proposeFromCall|prepareCallProposals|call-extractor|call_copilot_claim_extraction/)
    const team = code(read(join(SRC, "app", "team", "calls", "[callId]", "page.tsx")))
    expect(team).not.toMatch(/prepare/i)
  })

  it("the action is an untrusted POST with one reference: strict input, session identity, the owner's own shop, nothing written directly", () => {
    const action = code(read(ACTION))
    expect(action).toMatch(/^"use server"/m)
    expect([...action.matchAll(/^export\s+(\w+)/gm)].map((m) => m[1])).toEqual(["async"])
    expect(action).toMatch(/z\.object\(\{ callId: z\.string\(\)\.uuid\(\) \}\)\.strict\(\)/)
    expect(action).toMatch(/const user = await requireUser\(\)/)
    expect(action).toMatch(/const shop = await getOptionalShop\(\)/)
    expect(action).toMatch(/prepareFromCall\(db, \{ extractor \}, \{ shopId: shop\.id, actorId: user\.id, callId \}\)/)
    expect(action).not.toMatch(/\.from\(|\.(insert|update|upsert|delete)\(|\.rpc\(|executeApproval|executeRejection|pending_actions|control_claim/)
    // requireUser() redirects by throwing; it must never be swallowed by a try/catch
    expect(action.indexOf("requireUser()")).toBeLessThan(action.indexOf("try {"))
  })

  it("the server resolves the evidence and passes no lead, customer or agent definition", () => {
    const prepare = code(read(PREPARE))
    expect(prepare).toMatch(/db\.rpc\("call_copilot_current_evidence", \{\s*p_shop: input\.shopId, p_actor: input\.actorId, p_call: input\.callId,\s*\}\)/)
    expect(prepare).toMatch(/evidenceRevisionId: evidence\.evidence_revision_id,\s*knownCustomerId: null,\s*knownLeadId: null,\s*definition: null,/)
    expect(prepare).not.toMatch(/process\.env|createServiceClient|createClient\(/)
  })

  it("the cache is asked before the seam, the outcome is recorded before planning, and nothing retries", () => {
    const p = code(read(PROPOSALS))
    const flow = p.slice(p.indexOf("export async function proposeFromCall("))
    const order = [
      "requireCaptureGrant(", "readEvidenceTranscript(", "isValidExtractorIdentity(extractor)", '"call_copilot_find_unknown_run"',
      "claimExtraction(db,", "runExtractor(", "finishExtraction(db,", "extractorOutputSchema.safeParse(stored)", "planProposals(",
      'status: "completed", refusedCount',
    ]
    const at = order.map((s) => flow.indexOf(s))
    expect(at.every((n) => n >= 0), JSON.stringify(Object.fromEntries(order.map((s, i) => [s, at[i]])))).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    // the helpers name exactly their own database function
    const helper = (name: string) => p.slice(p.indexOf(`async function ${name}(`), p.indexOf("\n}\n", p.indexOf(`async function ${name}(`)))
    expect(helper("claimExtraction")).toMatch(/db\.rpc\("call_copilot_claim_extraction"/)
    expect(helper("finishExtraction")).toMatch(/db\.rpc\("call_copilot_finish_extraction"/)
    // one seam call, never in a loop, never on a timer
    expect(p.match(/runExtractor\(/g)).toHaveLength(1)
    expect(p.match(/claimExtraction\(db,/g)).toHaveLength(1)
    expect(flow).not.toMatch(/\bfor\s*\(|\bwhile\s*\(|\.forEach\(|\bretry\b|setTimeout|setInterval/i)
  })

  it("the extractor sends one bounded request: retries off, no tools, no sampling overrides, no prefill", () => {
    const e = code(read(EXTRACTOR))
    expect(e.match(/maxRetries: 0/g)!.length).toBeGreaterThanOrEqual(2)
    expect(e).not.toMatch(/\btools\s*:|tool_choice|temperature|top_p|top_k|role: "assistant"|stream\s*:|\.stream\(/)
    expect(e).toMatch(/messages: \[\{ role: "user", content: renderTranscript\(input\) \}\]/)
    expect(e.match(/messages\.create\(/g)).toHaveLength(1)
  })

  it("the PR F review surface still names no extractor, provider or proposer, and the panel sends only the call id", () => {
    for (const f of PR_F_REVIEW_FILES) {
      expect(code(read(join(ROOT, f))), f).not.toMatch(/provider-boundary|@anthropic-ai|proposeFromCall|prepareFromCall|runExtractor/)
    }
    const panel = code(read(join(SRC, "components", "gradia", "call-review", "prepare-panel.tsx")))
    expect(panel).toMatch(/prepareCallProposals\(\{ callId \}\)/)
    expect(panel.match(/prepareCallProposals\(/g)).toHaveLength(1)
    // copy comes from the chrome strings and the closed result shape only; no raw code is ever interpolated
    for (const f of ["prepare-panel.tsx", "prepare-slot.tsx"]) {
      const s = code(read(join(SRC, "components", "gradia", "call-review", f)))
      expect(s, f).toMatch(/STRINGS\.pages\.callReview\.prepare/)
      expect(s, f).not.toMatch(/\{(?:r|run|result|sel|detail|outcome)\.(?:failure_code|code|reason|status|not_current_reason)\}/)
    }
  })
})

describe("the Prepare migration", () => {
  it("only adds the cache contract: two tables, two indexes, three functions; alters, replaces or drops nothing", () => {
    const created = [...body.matchAll(/CREATE\s+(TABLE|INDEX|FUNCTION)\s+(?:public\.)?(\w+)/gi)].map((m) => `${m[1]!.toUpperCase()} ${m[2]}`)
    expect(created.sort()).toEqual([
      "FUNCTION call_copilot_claim_extraction", "FUNCTION call_copilot_current_evidence", "FUNCTION call_copilot_finish_extraction",
      "INDEX call_copilot_extraction_attempts_key_idx", "INDEX call_copilot_extraction_outcomes_key_idx",
      "TABLE call_copilot_extraction_attempts", "TABLE call_copilot_extraction_outcomes",
    ])
    expect(body).not.toMatch(/\bDROP\b|\bCREATE\s+OR\s+REPLACE\b|\bTRUNCATE\s+public\b|\bCREATE\s+POLICY\b/i)
    // the only ALTER is enabling RLS on the two new tables (formatted inside the loop over their names)
    expect([...body.matchAll(/ALTER\s+TABLE\s+(\S+)/gi)].map((m) => m[1])).toEqual(["public.%I"])
    expect(body).toMatch(/FOREACH t IN ARRAY ARRAY\['call_copilot_extraction_attempts', 'call_copilot_extraction_outcomes'\] LOOP/)
    expect(body).not.toMatch(/^\s*(UPDATE|DELETE\s+FROM)\s+public\./im)
    const inserts = [...body.matchAll(/INSERT\s+INTO\s+(public\.\w+)/gi)].map((m) => m[1])
    expect([...new Set(inserts)].sort()).toEqual(["public.call_copilot_extraction_attempts", "public.call_copilot_extraction_outcomes"])
    // it writes nothing a customer could see: no CRM, approval, message or memory table is named at all
    expect(body).not.toMatch(/pending_actions|public\.(customers|vehicles|leads|quotes|appointments|interactions)\b|reviewed_memory|control_claim/)
  })

  it("is service-role only: RLS on, every grant revoked, EXECUTE and SELECT for the service role alone", () => {
    expect(body).toMatch(/ENABLE ROW LEVEL SECURITY/)
    expect(body).toMatch(/REVOKE ALL ON public\.%I FROM PUBLIC, anon, authenticated, service_role/)
    const grants = [...body.matchAll(/GRANT\s+(\w+)\s+ON\s+(?:FUNCTION\s+)?([\s\S]*?)\s+TO\s+([a-z_, ]+);/gi)]
    expect(grants.map((g) => `${g[1]} ${g[3]!.trim()}`).sort()).toEqual(["EXECUTE service_role", "SELECT service_role"])
    expect(body).not.toMatch(/\bGRANT\b[^;]*\bTO\b[^;]*\b(anon|authenticated|PUBLIC)\b/i)
    const revoked = body.match(/REVOKE\s+ALL\s+ON\s+FUNCTION([\s\S]*?)FROM\s+PUBLIC,\s*anon,\s*authenticated,\s*service_role;/i)!
    expect(revoked[1]!.match(/call_copilot_\w+/g)!.sort()).toEqual(["call_copilot_claim_extraction", "call_copilot_current_evidence", "call_copilot_finish_extraction"])
    for (const name of ["call_copilot_current_evidence", "call_copilot_claim_extraction", "call_copilot_finish_extraction"]) {
      expect(fn(name), name).toMatch(/SECURITY DEFINER SET search_path = ''/)
    }
  })

  it("the output identity is the exact evidence digest plus extractor identity, and never the member", () => {
    const claim = fn("call_copilot_claim_extraction")
    const key = claim.slice(claim.indexOf("v_key := encode("), claim.indexOf("'hex');", claim.indexOf("v_key := encode(")))
    for (const part of ["'call_copilot_output.v1'", "p_shop::text", "p_call::text", "rev.evidence_digest", "p_extractor_id", "p_extractor_version", "p_schema_version::text"]) {
      expect(key).toContain(part)
    }
    expect(key).not.toMatch(/p_actor|crm|definition|p_revision\b/)
    // every lookup is scoped to this shop and this key
    expect(claim.match(/o\.shop_id = p_shop AND o\.output_key = v_key/g)).toHaveLength(2)
    expect(claim).toMatch(/a\.shop_id = p_shop AND a\.output_key = v_key/)
  })

  it("the claim checks the member, the model_use gate and evidence currency BEFORE it looks at the cache or claims", () => {
    const claim = fn("call_copilot_claim_extraction")
    const at = (s: string) => claim.indexOf(s)
    expect(at("call_copilot_actor_ok(p_shop, p_actor)")).toBeGreaterThan(0)
    expect(at("call_copilot_actor_ok(p_shop, p_actor)")).toBeLessThan(at("FOR UPDATE"))
    expect(at("FOR UPDATE")).toBeLessThan(at("call_copilot_assert_capture(p_shop, p_call, 'model_use', NULL)"))
    expect(at("call_copilot_assert_capture(p_shop, p_call, 'model_use', NULL)")).toBeLessThan(at("call_copilot_evidence_is_current(p_shop, p_revision)"))
    expect(at("call_copilot_evidence_is_current(p_shop, p_revision)")).toBeLessThan(at("v_key := encode("))
    expect(claim).toMatch(/USING ERRCODE = 'PT409'/)
    expect(claim).toMatch(/USING ERRCODE = 'CC403'/)
    expect(fn("call_copilot_current_evidence")).toMatch(/call_copilot_actor_ok\(p_shop, p_actor\)[\s\S]*USING ERRCODE = '42501'/)
  })

  it("is bounded and never retries an unknown: lease 30..300 s, one attempt in flight, expired lease = unknown, three attempts at most", () => {
    const claim = fn("call_copilot_claim_extraction")
    expect(claim).toMatch(/p_lease_seconds NOT BETWEEN 30 AND 300/)
    expect(body).toMatch(/lease_expires_at <= claimed_at \+ interval '300 seconds'/)
    expect(claim).toMatch(/VALUES \(live\.id, p_shop, live\.call_id, live\.output_key, 'unknown_outcome', 'lease_expired'\)/)
    expect(claim).toMatch(/IF v_tries >= 3 THEN/)
    // the cached output wins, then a stored unknown is terminal, then the in-flight check, then the bound
    const order = ["status = 'completed'", "status = 'unknown_outcome'", "live.lease_expires_at > v_now", "v_tries >= 3", "INSERT INTO public.call_copilot_extraction_attempts"]
    const at = order.map((s) => claim.indexOf(s))
    expect(at.every((n) => n > 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it("integrity: every stored output is digested and re-verified on read; the first outcome wins; only the claimer can finish", () => {
    const finish = fn("call_copilot_finish_extraction")
    expect(finish).toMatch(/encode\(sha256\(convert_to\(p_output::text, 'UTF8'\)\), 'hex'\)/)
    expect(finish).toMatch(/ON CONFLICT \(attempt_id\) DO NOTHING/)
    expect(finish).toMatch(/a\.requested_by IS DISTINCT FROM p_actor THEN\s+RAISE EXCEPTION 'Extraction attempt unavailable' USING ERRCODE = '42501'/)
    for (const f of [finish, fn("call_copilot_claim_extraction")]) {
      expect(f).toMatch(/output_digest IS DISTINCT FROM encode\(sha256\(convert_to\((?:o|done)\.output::text, 'UTF8'\)\), 'hex'\) THEN\s+RETURN jsonb_build_object\('outcome', 'cache_invalid'/)
    }
    // append-only tables, and nothing references the shop row directly (no lock-order inversion with the recorder)
    expect(body).toMatch(/BEFORE UPDATE OR DELETE ON public\.%I FOR EACH ROW EXECUTE FUNCTION public\.call_copilot_append_only\(\)/)
    expect(body).toMatch(/BEFORE TRUNCATE ON public\.%I FOR EACH STATEMENT EXECUTE FUNCTION public\.call_copilot_append_only\(\)/)
    expect(body).not.toMatch(/REFERENCES public\.shops/)
    expect(body.match(/FOR UPDATE/g)).toHaveLength(2)
    expect(body).not.toMatch(/public\.shops\b[^;]*FOR UPDATE/)
  })

  it("has a unique version after the lead-continuity migration and keeps the fail-closed deploy note", () => {
    const versions = readdirSync(MIGRATIONS).map((f) => f.slice(0, 14))
    expect(new Set(versions).size).toBe(versions.length)
    expect(migrationFile.slice(0, 14) > "20261207120000").toBe(true)
    expect(sql).toMatch(/Deploy order: apply this migration BEFORE deploying the app code/)
    expect(sql).toMatch(/^BEGIN;/)
    expect(sql.trimEnd()).toMatch(/COMMIT;$/)
  })
})
