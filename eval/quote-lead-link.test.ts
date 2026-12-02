import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { SupabaseClient } from "@supabase/supabase-js"
import { describe, expect, it } from "vitest"

import {
  linkRefusalMessage,
  namesLead,
  readLinkedDraftOutcome,
  recordedLeadLinkReason,
  resolveNamedQuoteLead,
} from "@/lib/quote-lead-link"
import { STRINGS } from "@/lib/strings"

/**
 * Lead-to-draft-quote continuity: a create_quote proposal links its draft only to
 * the lead it explicitly names, inside the same shop, for the same customer, once.
 */

const SHOP = "11111111-1111-4111-8111-111111111111"
const LEAD = "22222222-2222-4222-8222-222222222222"
const ACTION = "33333333-3333-4333-8333-333333333333"
const CUSTOMER = "44444444-4444-4444-8444-444444444444"
const R = STRINGS.pages.approvals.quoteLeadRefused

type Reply = { data: unknown; error: unknown }
function fakeDb(replies: Record<string, Reply>) {
  const calls: { table: string; ops: string[] }[] = []
  const db = {
    from(table: string) {
      const call = { table, ops: [] as string[] }
      calls.push(call)
      const chain: Record<string, unknown> = {}
      for (const m of ["select", "eq", "maybeSingle"]) {
        chain[m] = (...args: unknown[]) => {
          call.ops.push(`${m}(${args.map((a) => JSON.stringify(a)).join(",")})`)
          return chain
        }
      }
      // Ignores filters on purpose: the resolver must check returned identity itself.
      chain.then = (resolve: (r: Reply) => unknown) => resolve(replies[table] ?? { data: null, error: null })
      return chain
    },
  }
  return { db: db as unknown as SupabaseClient, calls }
}
const lead = (patch: Record<string, unknown> = {}) => ({ data: { id: LEAD, shop_id: SHOP, customer_id: CUSTOMER, quote_id: null, ...patch }, error: null })
const leadAction = (patch: Record<string, unknown> = {}) => ({
  data: { id: ACTION, shop_id: SHOP, action_type: "create_lead", status: "approved", result_id: LEAD, ...patch },
  error: null,
})
const shopBound = (calls: { table: string; ops: string[] }[]) => {
  for (const call of calls) expect(call.ops, call.table).toContain(`eq("shop_id","${SHOP}")`)
}

describe("resolveNamedQuoteLead: explicit, tenant-bound, never guessed", () => {
  it("no reference keeps today's behavior and reads nothing", async () => {
    const { db, calls } = fakeDb({})
    expect(await resolveNamedQuoteLead(db, SHOP, { customer_name: "Ada", phone: "+15550000101" })).toEqual({ kind: "not_linked", reason: "no_reference" })
    expect(await resolveNamedQuoteLead(db, SHOP, { lead_id: null, lead_action_id: null })).toEqual({ kind: "not_linked", reason: "no_reference" })
    expect(calls).toEqual([])
    expect(namesLead({})).toBe(false)
    expect(namesLead({ lead_id: null })).toBe(false)
    expect(namesLead({ lead_action_id: ACTION })).toBe(true)
  })

  it("naming the lead two ways is ambiguous: unlinked, nothing read", async () => {
    const { db, calls } = fakeDb({ leads: lead() })
    expect(await resolveNamedQuoteLead(db, SHOP, { lead_id: LEAD, lead_action_id: ACTION })).toEqual({ kind: "not_linked", reason: "ambiguous" })
    expect(calls).toEqual([])
  })

  it("a lead named directly links when it has no quote; one that has a quote creates nothing", async () => {
    let f = fakeDb({ leads: lead() })
    expect(await resolveNamedQuoteLead(f.db, SHOP, { lead_id: LEAD })).toEqual({ kind: "lead", leadId: LEAD, customerId: CUSTOMER })
    shopBound(f.calls)
    f = fakeDb({ leads: lead({ quote_id: "55555555-5555-4555-8555-555555555555" }) })
    expect(await resolveNamedQuoteLead(f.db, SHOP, { lead_id: LEAD })).toEqual({ kind: "refuse", error: R.quoted })
  })

  it("a directly named lead that is missing, foreign or unreadable refuses the approval", async () => {
    expect(await resolveNamedQuoteLead(fakeDb({}).db, SHOP, { lead_id: LEAD })).toEqual({ kind: "refuse", error: R.notFound })
    expect(await resolveNamedQuoteLead(fakeDb({ leads: lead({ shop_id: "other" }) }).db, SHOP, { lead_id: LEAD })).toEqual({ kind: "refuse", error: R.notFound })
    expect(await resolveNamedQuoteLead(fakeDb({ leads: lead({ id: "other" }) }).db, SHOP, { lead_id: LEAD })).toEqual({ kind: "refuse", error: R.notFound })
    expect(await resolveNamedQuoteLead(fakeDb({}).db, SHOP, { lead_id: 42 })).toEqual({ kind: "refuse", error: R.notFound })
    expect(await resolveNamedQuoteLead(fakeDb({ leads: { data: null, error: { message: "x" } } }).db, SHOP, { lead_id: LEAD })).toEqual({ kind: "refuse", error: R.unreadable })
  })

  it("a lead proposal links only through its approved, recorded result", async () => {
    const f = fakeDb({ pending_actions: leadAction(), leads: lead() })
    expect(await resolveNamedQuoteLead(f.db, SHOP, { lead_action_id: ACTION })).toEqual({ kind: "lead", leadId: LEAD, customerId: CUSTOMER })
    expect(f.calls.map((c) => c.table)).toEqual(["pending_actions", "leads"])
    shopBound(f.calls)
    expect(f.calls[0].ops).toContain(`eq("id","${ACTION}")`)
    expect(f.calls[1].ops).toContain(`eq("id","${LEAD}")`)
  })

  it("a lead proposal still waiting on the owner creates nothing until it is decided", async () => {
    for (const status of ["pending", "edit_requested"]) {
      const f = fakeDb({ pending_actions: leadAction({ status, result_id: null }), leads: lead() })
      expect(await resolveNamedQuoteLead(f.db, SHOP, { lead_action_id: ACTION })).toEqual({ kind: "refuse", error: R.waiting })
      expect(f.calls.map((c) => c.table)).toEqual(["pending_actions"])
    }
  })

  it("a dropped, unconfirmed, foreign, wrong-type or malformed lead proposal leaves the draft unlinked, with the reason", async () => {
    const cases: [Record<string, unknown>, Reply | undefined, string][] = [
      [{ lead_action_id: ACTION }, leadAction({ status: "rejected", result_id: null }), "lead_not_saved"],
      [{ lead_action_id: ACTION }, leadAction({ result_id: null }), "lead_unconfirmed"],
      [{ lead_action_id: ACTION }, leadAction({ shop_id: "other-shop" }), "reference_not_found"],
      [{ lead_action_id: ACTION }, leadAction({ id: "66666666-6666-4666-8666-666666666666" }), "reference_not_found"],
      [{ lead_action_id: ACTION }, leadAction({ action_type: "create_quote" }), "reference_not_found"],
      [{ lead_action_id: ACTION }, undefined, "reference_not_found"],
      [{ lead_action_id: "not-a-uuid" }, leadAction(), "reference_not_found"],
      [{ lead_action_id: "ABCDEF12-3456-4789-8ABC-DEF123456789" }, leadAction({ id: "abcdef12-3456-4789-8abc-def123456789" }), "reference_not_found"],
      [{ lead_action_id: 7 }, leadAction(), "reference_not_found"],
    ]
    const actual = []
    for (const [payload, reply] of cases) {
      const { db } = fakeDb({ ...(reply ? { pending_actions: reply } : {}), leads: lead() })
      actual.push(await resolveNamedQuoteLead(db, SHOP, payload))
    }
    expect(actual).toEqual(cases.map(([, , reason]) => ({ kind: "not_linked", reason })))
  })

  it("a saved lead that is gone is unlinked; a lead proposal whose lead already has a quote creates nothing", async () => {
    expect(await resolveNamedQuoteLead(fakeDb({ pending_actions: leadAction() }).db, SHOP, { lead_action_id: ACTION })).toEqual({ kind: "not_linked", reason: "lead_gone" })
    expect(await resolveNamedQuoteLead(fakeDb({ pending_actions: leadAction(), leads: lead({ quote_id: "q" }) }).db, SHOP, { lead_action_id: ACTION })).toEqual({ kind: "refuse", error: R.quoted })
  })

  it("an unreadable lead proposal refuses rather than guessing", async () => {
    const { db } = fakeDb({ pending_actions: { data: null, error: { message: "timeout" } } })
    expect(await resolveNamedQuoteLead(db, SHOP, { lead_action_id: ACTION })).toEqual({ kind: "refuse", error: R.unreadable })
  })
})

describe("the database function's answer is read strictly", () => {
  it("accepts only the documented shapes", () => {
    expect(readLinkedDraftOutcome({ status: "linked", quote_id: "q1", lead_id: LEAD })).toEqual({ status: "linked", quoteId: "q1" })
    expect(readLinkedDraftOutcome({ status: "replayed", quote_id: "q1", linked: true })).toEqual({ status: "replayed", quoteId: "q1", linked: true })
    expect(readLinkedDraftOutcome({ status: "replayed", quote_id: "q1", linked: "true" })).toEqual({ status: "replayed", quoteId: "q1", linked: false })
    expect(readLinkedDraftOutcome({ status: "refused", reason: "lead_quoted" })).toEqual({ status: "refused", reason: "lead_quoted" })
    for (const bad of [null, undefined, "linked", [], { status: "linked" }, { status: "ok", quote_id: "q" }, { status: "refused" }]) {
      expect(readLinkedDraftOutcome(bad), JSON.stringify(bad)).toBeNull()
    }
  })
  it("every refusal says nothing was created", () => {
    expect(linkRefusalMessage("lead_quoted")).toBe(R.quoted)
    expect(linkRefusalMessage("action")).toBe(R.approvalChanged)
    for (const reason of ["reference", "customer_mismatch", "lead_missing", "customer", "anything"]) {
      expect(linkRefusalMessage(reason)).toBe(R.changed)
    }
    for (const message of Object.values(R)) expect(message).not.toMatch(/!/)
  })
  it("only a known recorded reason is read back", () => {
    expect(recordedLeadLinkReason({ lead_link_reason: "customer_mismatch" })).toBe("customer_mismatch")
    expect(recordedLeadLinkReason({ lead_link_reason: "made_up" })).toBeNull()
    expect(recordedLeadLinkReason({})).toBeNull()
    expect(recordedLeadLinkReason(null)).toBeNull()
  })
})

describe("the link migration: one guarded transaction, approval-first, nothing sent", () => {
  const dir = join(process.cwd(), "supabase", "migrations")
  const file = readdirSync(dir).find((f) => f.endsWith("_agent_quote_lead_link.sql"))!
  const sql = readFileSync(join(dir, file), "utf8")
  const body = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.create_agent_lead_quote"), sql.indexOf("END $$;"))

  it("is SECURITY DEFINER with a pinned search path, owner-or-service only, and closed to anon", () => {
    expect(file > "20261130190000").toBe(true)
    expect(body).toMatch(/SECURITY DEFINER SET search_path=''/)
    expect(body).toMatch(/auth\.role\(\) IS DISTINCT FROM 'service_role' AND \(shop_owner IS NULL OR shop_owner IS DISTINCT FROM auth\.uid\(\)\)/)
    expect(body).toMatch(/ERRCODE='42501'/)
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.create_agent_lead_quote\(uuid,uuid,uuid,jsonb\) FROM PUBLIC, anon;/)
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.create_agent_lead_quote\(uuid,uuid,uuid,jsonb\) TO authenticated, service_role;/)
  })

  it("locks shop, customer, lead, then the approval: the claim's and a merge's order", () => {
    const at = (s: string) => body.indexOf(s)
    expect(at("FROM public.shops s WHERE s.id=p_shop FOR KEY SHARE")).toBeGreaterThan(0)
    expect(at("FROM public.customers WHERE shop_id=p_shop AND id=c FOR SHARE")).toBeGreaterThan(at("FOR KEY SHARE"))
    expect(at("FROM public.leads WHERE shop_id=p_shop AND id=p_lead FOR UPDATE")).toBeGreaterThan(at("id=c FOR SHARE"))
    expect(at("FROM public.pending_actions WHERE shop_id=p_shop AND id=p_action FOR UPDATE")).toBeGreaterThan(at("id=p_lead FOR UPDATE"))
    expect(at("INSERT INTO public.quotes")).toBeGreaterThan(at("id=p_action FOR UPDATE"))
  })

  it("links only the lead the approved create_quote named, once, for the same customer", () => {
    expect(body).toMatch(/a\.action_type::text<>'create_quote' OR a\.status::text<>'approved'/)
    expect(body).toMatch(/la\.action_type::text='create_lead' AND la\.status::text='approved'/)
    expect(body).toMatch(/IF named IS DISTINCT FROM p_lead::text THEN RETURN jsonb_build_object\('status','refused','reason','reference'\)/)
    expect(body).toMatch(/IF a\.result_id IS NOT NULL THEN\s+RETURN jsonb_build_object\('status','replayed'/)
    expect(body).toMatch(/l\.customer_id IS NULL OR l\.customer_id<>c THEN RETURN jsonb_build_object\('status','refused','reason','customer_mismatch'\)/)
    expect(body).toMatch(/IF l\.quote_id IS NOT NULL THEN RETURN jsonb_build_object\('status','refused','reason','lead_quoted'\)/)
    // Refusals and the replay all return before the only writes.
    const firstWrite = body.indexOf("INSERT INTO public.quotes")
    for (const m of body.matchAll(/'status','(refused|replayed)'/g)) expect(m.index!).toBeLessThan(firstWrite)
  })

  it("writes exactly a draft agent quote, the lead's quote link and the result: no send, discount, stage or booking", () => {
    expect(body).toMatch(/VALUES\(p_shop,c,v,p_lead,'draft',p_quote->'line_items',sub,dis,tot,p_quote->>'internal_note','agent'\)/)
    expect(body).toMatch(/dis<>0/)
    expect([...body.matchAll(/UPDATE public\.(\w+) SET (\w+)=/g)].map((m) => `${m[1]}.${m[2]}`)).toEqual(["leads.quote_id", "pending_actions.result_id"])
    expect([...body.matchAll(/INSERT INTO public\.(\w+)/g)].map((m) => m[1])).toEqual(["quotes"])
    expect(body).not.toMatch(/sent_at|sent_via|public_token|appointments|moveLead|stage_entered|\bstage=/)
  })
})

describe("the executor: checked before any write, effects only after the pre-effect recheck", () => {
  const src = readFileSync(join(process.cwd(), "src", "lib", "approvals.ts"), "utf8")
  const start = src.indexOf("async function executeCreateQuote(")
  const b = src.slice(start, src.indexOf("\n}\n", start))

  it("resolves the named lead before any write and rechecks before the draft", () => {
    expect(b.indexOf("resolveNamedQuoteLead(")).toBeGreaterThan(0)
    expect(b.indexOf("resolveNamedQuoteLead(")).toBeLessThan(b.indexOf("findOrCreateCustomer("))
    expect(b.indexOf("denyBeforeEffect(")).toBeLessThan(b.indexOf('rpc("create_agent_lead_quote"'))
    expect(b.indexOf("denyBeforeEffect(")).toBeLessThan(b.indexOf('.from("quotes")'))
    // A replayed approval with a recorded draft writes nothing.
    expect(b.indexOf("if (claimed.result_id) {")).toBeLessThan(b.indexOf("resolveNamedQuoteLead("))
    // A replay the database reports writes nothing more either: no second timeline note.
    expect(b.indexOf('if (outcome.status === "replayed") {')).toBeGreaterThan(b.indexOf('rpc("create_agent_lead_quote"'))
    expect(b.indexOf('if (outcome.status === "replayed") {')).toBeLessThan(b.indexOf("recordInteraction("))
  })

  it("links only for the same customer, keeps the unlinked draft path, and never moves a stage or sends", () => {
    expect(b).toMatch(/lead\.kind === "lead" && lead\.customerId === customerResult\.customer\.id/)
    expect(b).toMatch(/status: "draft", \/\/ locked: agent quotes are ALWAYS draft/)
    expect(b).toMatch(/created_by: "agent"/)
    expect(b).not.toMatch(/moveLeadToStage|markQuoteSent|sendOutbound|stage:/)
    expect(b).toMatch(/lead_link_reason: leadLink\.reason/)
  })
})
