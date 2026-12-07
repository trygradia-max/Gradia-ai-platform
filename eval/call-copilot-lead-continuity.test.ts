import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import type { SupabaseClient } from "@supabase/supabase-js"
import { describe, expect, it, vi } from "vitest"

import { crmContextDigest, emptyCrmSnapshot, loadCrmSnapshot, type CrmCustomer, type CrmLead, type CrmSnapshot } from "@/lib/call-copilot/crm-resolution"
import { extractorOutputSchema } from "@/lib/call-copilot/extraction-schema"
import { planProposals, type PlanContext, type PlannedProposal } from "@/lib/call-copilot/planner"
import { describeChange, planSelection, proposalState } from "@/lib/call-copilot/review-model"

import { SEGMENTS, fullOutput } from "./_call-copilot-fixtures"
import { booking, detail, proposal, quote } from "./_call-copilot-review-fixtures"

/**
 * Call Copilot -> lead -> draft quote continuity. A quote from a call names its lead one explicit way only: the lead
 * trusted server code said the call is about (`lead_id`), or the create_lead proposal of the SAME plan (`depends_on`,
 * replaced by the database with that proposal's own action id). Nothing is found by name, phone, e-mail or recency.
 */

const NOW = new Date("2026-11-20T12:00:00Z")
const CUST = (over: Partial<CrmCustomer> = {}): CrmCustomer => ({
  id: "33333333-3333-4333-8333-333333333333", name: "Jordan Rivera", phone: "+1 555 014 2988", email: "jordan.rivera@example.test",
  phoneCanonical: "+15550142988", emailCanonical: "jordan.rivera@example.test", updatedAt: "2026-11-01T10:00:00.123456+00:00", ...over,
})
const LEAD = (over: Partial<CrmLead> = {}): CrmLead => ({
  id: "55555555-5555-4555-8555-555555555555", customerId: CUST().id, quoteId: null, updatedAt: "2026-11-03T10:00:00+00:00", ...over,
})
const ctx = (crm: Partial<CrmSnapshot> = {}): PlanContext => ({
  callId: "22222222-2222-4222-8222-222222222222", evidence: { revisionId: "11111111-1111-4111-8111-111111111111", revision: 1 }, now: NOW,
  segments: new Map(SEGMENTS.map((s) => [s.index, { index: s.index, text: s.text }])),
  crm: { ...emptyCrmSnapshot(), known: CUST(), ...crm }, timezone: "America/Los_Angeles",
})
/** The fixture call's proposals of these kinds, in this order. */
const kinds = (...ks: string[]) => {
  const all = fullOutput().proposals as Record<string, unknown>[]
  return extractorOutputSchema.parse({ proposals: ks.map((k) => all.find((p) => p.kind === k)!) })
}
const byKind = (r: { planned: PlannedProposal[] }, k: string) => r.planned.filter((p) => p.kind === k)
const BASE_QUOTE = {
  customer_name: "Jordan Rivera", phone: "+15550142988", car_info: null,
  services: ["ceramic coating", "full interior detail"], notes: "Customer asked for coating plus interior",
}

describe("existing lead named by trusted server code", () => {
  it("the quote carries exactly that lead_id; the heard lead stays review-only (no executor changes an existing lead)", () => {
    const r = planProposals(kinds("lead", "quote_draft"), ctx({ knownLead: LEAD() }))
    const [q] = byKind(r, "quote_draft")
    expect(q).toMatchObject({ route: "pending_action", action_type: "create_quote", customer_id: CUST().id })
    expect(q.payload).toEqual({ ...BASE_QUOTE, lead_id: LEAD().id })
    expect(q.depends_on).toBeUndefined()
    expect(byKind(r, "lead")[0]).toMatchObject({ route: "review_only", review_reason: "no_guarded_executor" })
  })
  it("a lead of a different (or no) customer, or one that already has a quote, is never linked and never left unlinked", () => {
    for (const [lead, reason] of [
      [LEAD({ customerId: "99999999-9999-4999-8999-999999999999" }), "lead_customer_mismatch"],
      [LEAD({ customerId: null }), "lead_customer_mismatch"],
      [LEAD({ quoteId: "77777777-7777-4777-8777-777777777777" }), "lead_already_quoted"],
    ] as const) {
      const [q] = byKind(planProposals(kinds("quote_draft"), ctx({ knownLead: lead })), "quote_draft")
      expect(q).toMatchObject({ route: "review_only", review_reason: reason })
      expect(q.payload).toBeUndefined()
    }
  })
  it("a named lead that cannot be read in this shop makes the quote and any heard lead review-only", () => {
    const r = planProposals(kinds("lead", "quote_draft"), ctx({ knownLeadUnavailable: true }))
    expect(byKind(r, "quote_draft")[0]).toMatchObject({ route: "review_only", review_reason: "lead_unverified" })
    expect(byKind(r, "lead")[0]).toMatchObject({ route: "review_only", review_reason: "lead_unverified" })
    expect(r.planned.some((p) => p.action_type === "create_lead")).toBe(false)
  })
  it("an unresolved customer keeps the quote review-only for the customer, not linked to the lead", () => {
    const r = planProposals(kinds("quote_draft"), ctx({ known: null, knownLead: LEAD() }))
    expect(byKind(r, "quote_draft")[0]).toMatchObject({ route: "review_only", review_reason: "customer_unresolved" })
  })
})

describe("create the lead, then the quote, from the same reviewed call", () => {
  it("stages ONE plain create_lead for the resolved customer and a quote that depends on exactly it", () => {
    const r = planProposals(kinds("lead", "quote_draft"), ctx())
    const leadAt = r.planned.findIndex((p) => p.kind === "lead")
    const lead = r.planned[leadAt]
    expect(lead).toMatchObject({ route: "pending_action", action_type: "create_lead", customer_id: CUST().id, bind: ["name", "phone"] })
    // No stage, owner, next action, note or vehicle text comes from the call. Status is the plain "new".
    expect(lead.payload).toEqual({ customer_name: "Jordan Rivera", phone: "+15550142988", car_info: null, pin_notes: null, status: "new" })
    const [q] = byKind(r, "quote_draft")
    expect(q).toMatchObject({ route: "pending_action", action_type: "create_quote", depends_on: leadAt })
    // The planner never writes a lead reference itself: the database substitutes the dependency's own action id.
    expect(q.payload).toEqual(BASE_QUOTE)
  })
  it("records the lead before the quote even when the quote was heard first, and only once", () => {
    const r = planProposals(kinds("quote_draft", "lead"), ctx())
    expect(r.planned.map((p) => p.kind)).toEqual(["lead", "quote_draft"])
    expect(byKind(r, "quote_draft")[0].depends_on).toBe(0)
  })
  it("a heard lead that cannot be staged makes the quote fail closed (review-only), never an unlinked draft", () => {
    const low = extractorOutputSchema.parse({
      proposals: (kinds("lead", "quote_draft").proposals as Record<string, unknown>[]).map((p) =>
        p.kind === "lead" ? { ...p, source: { ...(p.source as object), confidence: "low" } } : p),
    })
    const r = planProposals(low, ctx())
    expect(byKind(r, "lead")[0]).toMatchObject({ route: "review_only", review_reason: "low_confidence" })
    expect(byKind(r, "quote_draft")[0]).toMatchObject({ route: "review_only", review_reason: "lead_unavailable" })
  })
  it("two heard leads are ambiguous: neither is created and the quote is not staged", () => {
    const two = kinds("lead", "lead", "quote_draft")
    const r = planProposals(two, ctx())
    expect(byKind(r, "lead").map((p) => p.review_reason)).toEqual(["ambiguous_lead", "ambiguous_lead"])
    expect(byKind(r, "quote_draft")[0]).toMatchObject({ route: "review_only", review_reason: "lead_unavailable" })
  })
  it("no create_lead without a resolved customer with a name and a verified phone", () => {
    expect(byKind(planProposals(kinds("lead"), ctx({ known: null })), "lead")[0]).toMatchObject({ route: "review_only", review_reason: "customer_unresolved" })
    expect(byKind(planProposals(kinds("lead"), ctx({ known: CUST({ phoneCanonical: null }) })), "lead")[0]).toMatchObject({ review_reason: "no_verified_phone" })
    expect(byKind(planProposals(kinds("lead"), ctx({ known: CUST({ name: null }) })), "lead")[0]).toMatchObject({ review_reason: "customer_name_missing" })
  })
})

describe("backward compatibility: a call that names no lead and hears none", () => {
  it("the quote is staged exactly as before: no lead reference, no dependency", () => {
    const [q] = byKind(planProposals(kinds("quote_draft"), ctx()), "quote_draft")
    expect(q).toMatchObject({ route: "pending_action", action_type: "create_quote" })
    expect(q.payload).toEqual(BASE_QUOTE)
    expect(q.depends_on).toBeUndefined()
  })
  it("the CRM context digest (part of the run identity) is unchanged when no lead is named", () => {
    const snap = emptyCrmSnapshot()
    const legacy = createHash("sha256")
      .update(JSON.stringify(["crm-context-v2", { byPhone: [], byEmail: [], byName: [], known: null, vehicles: [] }, "America/Chicago"]))
      .digest("hex")
    expect(crmContextDigest(snap, { timezone: "America/Chicago" })).toBe(legacy)
  })
  it("a named lead, its quote and its availability are part of the run identity", () => {
    const base = crmContextDigest(emptyCrmSnapshot())
    const withLead = crmContextDigest({ ...emptyCrmSnapshot(), knownLead: LEAD() })
    expect(withLead).not.toBe(base)
    expect(crmContextDigest({ ...emptyCrmSnapshot(), knownLead: LEAD({ quoteId: "77777777-7777-4777-8777-777777777777" }) })).not.toBe(withLead)
    expect(crmContextDigest({ ...emptyCrmSnapshot(), knownLeadUnavailable: true })).not.toBe(base)
  })
})

describe("the named lead is read in this shop only", () => {
  const SHOP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  const LEAD_ID = "55555555-5555-4555-8555-555555555555"
  function db(leadRow: unknown) {
    const filters: { table: string; ops: unknown[][] }[] = []
    const client = {
      from: (table: string) => {
        const entry = { table, ops: [] as unknown[][] }
        filters.push(entry)
        const b: Record<string, unknown> = {}
        for (const op of ["select", "eq", "in", "ilike", "limit"]) b[op] = (...a: unknown[]) => { entry.ops.push([op, ...a]); return b }
        b.maybeSingle = vi.fn(async () => ({ data: table === "leads" ? leadRow : null, error: null }))
        b.then = (res: (v: unknown) => unknown) => res({ data: [], error: null })
        return b
      },
    }
    return { client: client as unknown as SupabaseClient, filters }
  }
  const out = extractorOutputSchema.parse({ proposals: [] })
  it("found in this shop: the snapshot carries its customer and quote", async () => {
    const { client, filters } = db({ id: LEAD_ID, customer_id: CUST().id, quote_id: null, updated_at: "t" })
    const snap = await loadCrmSnapshot(client, { shopId: SHOP, output: out, knownLeadId: LEAD_ID })
    expect(snap.knownLead).toEqual({ id: LEAD_ID, customerId: CUST().id, quoteId: null, updatedAt: "t" })
    expect(snap.knownLeadUnavailable).toBeFalsy()
    const q = filters.find((f) => f.table === "leads")!
    expect(q.ops).toContainEqual(["eq", "shop_id", SHOP])
    expect(q.ops).toContainEqual(["eq", "id", LEAD_ID])
  })
  it("missing (another shop, forged, deleted) or a different row: unavailable, never a substitute", async () => {
    for (const row of [null, { id: "66666666-6666-4666-8666-666666666666", customer_id: CUST().id, quote_id: null, updated_at: "t" }]) {
      const snap = await loadCrmSnapshot(db(row).client, { shopId: SHOP, output: out, knownLeadId: LEAD_ID })
      expect(snap.knownLead ?? null).toBeNull()
      expect(snap.knownLeadUnavailable).toBe(true)
    }
  })
  it("no lead named: no lead is read at all", async () => {
    const { client, filters } = db(null)
    const snap = await loadCrmSnapshot(client, { shopId: SHOP, output: out })
    expect(filters.some((f) => f.table === "leads")).toBe(false)
    expect(snap.knownLeadUnavailable).toBeFalsy()
  })
})

describe("review: the lead is decided first and the quote says which lead it is for", () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`
  const lead = proposal({
    n: 2, kind: "lead", action_type: "create_lead", customer: { id: uuid(500), name: "Jordan Lee" },
    staged: { customer_name: "Jordan Lee", phone: "+15555550142", car_info: null, pin_notes: null, status: "new" },
    fields: [{ name: "stage", value: "needs_quote", confidence: "high", citations: [{ speaker: "caller", at: "2026-11-20T15:03:10Z", segment_index: 0, state: "shown", snippet: "send me a quote" }] }],
  })
  const dependent = quote(3, { staged: { ...quote().staged!, lead_action_id: lead.action_id } })
  it("describes a new lead without promising a send, a stage or an owner", () => {
    const c = describeChange(lead)
    expect(c.headline).toBe("Add a new lead to your pipeline")
    expect(c.binding).toMatch(/Nothing is sent/)
    expect(c.binding).toMatch(/no stage, owner or next action/)
  })
  it("a dependent quote says it waits for that lead; a named-lead quote says it is linked or nothing", () => {
    expect(describeChange(dependent).lines).toContainEqual({ label: "Lead", value: "The new lead proposed from this call" })
    expect(describeChange(dependent).binding).toMatch(/Approve the lead first/)
    const named = quote(3, { staged: { ...quote().staged!, lead_id: uuid(900) } })
    expect(describeChange(named).lines).toContainEqual({ label: "Lead", value: "The lead this call is about" })
    expect(describeChange(quote()).lines.some((l) => l.label === "Lead")).toBe(false)
  })
  it("the quote is blocked while the lead is undecided, and a selection must put the lead first", () => {
    const d = detail({ proposals: [lead, dependent] })
    expect(proposalState(dependent, d.proposals)).toEqual({ kind: "blocked_by", prerequisites: ["lead"] })
    expect(planSelection(d, [{ proposalId: dependent.id, reviewToken: dependent.review_token }])).toMatchObject({ ok: false, reason: "missing_prerequisite", needs: ["lead"] })
    const both = planSelection(d, [
      { proposalId: dependent.id, reviewToken: dependent.review_token },
      { proposalId: lead.id, reviewToken: lead.review_token },
    ])
    expect(both.ok && both.ordered.map((p) => p.kind)).toEqual(["lead", "quote_draft"])
  })
  it("a dismissed or unsaved lead shows the quote as stale with plain copy", () => {
    const d = detail({ proposals: [{ ...lead, status: "rejected" }, { ...dependent, freshness: "call_lead_unavailable" }] })
    expect(proposalState(d.proposals[1], d.proposals)).toEqual({ kind: "stale", reason: "call_lead_unavailable" })
  })
})

describe("migration source locks", () => {
  const sql = readFileSync(join(__dirname, "..", "supabase", "migrations", "20261207120000_call_copilot_lead_continuity.sql"), "utf8")
  it("never infers a lead: no lookup of leads by name, phone, e-mail, ordering or similarity", () => {
    expect(sql).not.toMatch(/FROM public\.leads[^;]*(customer_name|phone|email|ILIKE|similarity|ORDER BY|LIMIT)/i)
    expect(sql).not.toMatch(/created_at DESC/i)
  })
  it("does not touch control_claim, the executor ACLs or any non-Call-Copilot function", () => {
    const fns = [...sql.matchAll(/CREATE (?:OR REPLACE )?FUNCTION public\.([a-z_]+)/g)].map((m) => m[1])
    expect(fns.sort()).toEqual(["call_copilot_lead_dependency", "call_copilot_recheck", "call_copilot_record_extraction", "call_copilot_review_freshness"])
    expect(sql).not.toMatch(/GRANT /)
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.call_copilot_lead_dependency\(uuid, uuid\) FROM PUBLIC, anon, authenticated, service_role/)
  })
  it("a caller can never supply lead_action_id; it is substituted from the declared dependency only", () => {
    expect(sql).toMatch(/v_payload \? 'lead_action_id'[\s\S]{0,120}RAISE EXCEPTION 'Invalid lead reference'/)
    expect(sql).toMatch(/jsonb_build_object\('lead_action_id', dep\.pending_action_id\)/)
  })
})

describe("an appointment from the same call names the same lead (never a second, fallback lead)", () => {
  it("with a staged lead, the quote AND the appointment depend on that one create_lead, recorded first and once", () => {
    const r = planProposals(kinds("appointment_draft", "quote_draft", "lead"), ctx())
    const leads = r.planned.filter((p) => p.action_type === "create_lead")
    expect(leads).toHaveLength(1)
    const at = r.planned.indexOf(leads[0])
    const [a] = byKind(r, "appointment_draft")
    const [q] = byKind(r, "quote_draft")
    expect(a).toMatchObject({ route: "pending_action", action_type: "book_appointment", depends_on: at })
    expect(q).toMatchObject({ route: "pending_action", action_type: "create_quote", depends_on: at })
    expect(at).toBeLessThan(r.planned.indexOf(a))
    // the planner never writes a lead reference into the booking itself: the database substitutes the action id
    expect(a.payload).not.toHaveProperty("lead_action_id")
    expect(a.payload).not.toHaveProperty("lead_id")
  })
  it("a known lead is carried as the same lead_id into both quote and appointment", () => {
    const r = planProposals(kinds("lead", "quote_draft", "appointment_draft"), ctx({ knownLead: LEAD() }))
    expect(byKind(r, "quote_draft")[0].payload).toMatchObject({ lead_id: LEAD().id })
    const [a] = byKind(r, "appointment_draft")
    expect(a).toMatchObject({ route: "pending_action", action_type: "book_appointment" })
    expect(a.payload).toMatchObject({ lead_id: LEAD().id })
    expect(a.depends_on).toBeUndefined()
  })
  it("a known lead that already has a quote still names the booking (one lead, one quote stays a quote-only rule)", () => {
    const r = planProposals(kinds("quote_draft", "appointment_draft"), ctx({ knownLead: LEAD({ quoteId: "77777777-7777-4777-8777-777777777777" }) }))
    expect(byKind(r, "quote_draft")[0]).toMatchObject({ route: "review_only", review_reason: "lead_already_quoted" })
    expect(byKind(r, "appointment_draft")[0].payload).toMatchObject({ lead_id: LEAD().id })
  })
  it("a named lead that is unreadable or another customer's makes the booking review-only, so the executor cannot create a lead", () => {
    for (const [crm, reason] of [
      [{ knownLeadUnavailable: true }, "lead_unverified"],
      [{ knownLead: LEAD({ customerId: "99999999-9999-4999-8999-999999999999" }) }, "lead_customer_mismatch"],
    ] as const) {
      const [a] = byKind(planProposals(kinds("appointment_draft"), ctx(crm)), "appointment_draft")
      expect(a).toMatchObject({ route: "review_only", review_reason: reason })
      expect(a.payload).toBeUndefined()
    }
  })
  it("backward compatible: no lead named and none staged leaves the booking payload exactly as before", () => {
    for (const out of [kinds("appointment_draft"), kinds("lead", "lead", "appointment_draft")]) {
      const [a] = byKind(planProposals(out, ctx()), "appointment_draft")
      expect(a).toMatchObject({ route: "pending_action", action_type: "book_appointment" })
      expect(a.depends_on).toBeUndefined()
      expect(Object.keys(a.payload!).sort()).toEqual(["car_info", "customer_id", "customer_name", "duration_minutes", "email", "iso_start_time", "phone", "pin_notes", "service", "timezone"])
    }
  })
  it("review: the booking waits for the lead, names it, and a selection orders lead -> quote -> booking", () => {
    const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`
    const lead = proposal({
      n: 2, kind: "lead", action_type: "create_lead", customer: { id: uuid(500), name: "Jordan Lee" },
      staged: { customer_name: "Jordan Lee", phone: "+15555550142", car_info: null, pin_notes: null, status: "new" },
    })
    const q = quote(3, { staged: { ...quote().staged!, lead_action_id: lead.action_id } })
    const appt = booking(4, { staged: { ...booking().staged!, lead_action_id: lead.action_id } })
    expect(describeChange(appt).lines).toContainEqual({ label: "Lead", value: "The new lead proposed from this call" })
    expect(describeChange(appt).binding).toMatch(/Approve the lead first/)
    expect(describeChange(booking()).lines.some((l) => l.label === "Lead")).toBe(false)
    const d = detail({ proposals: [lead, q, appt] })
    expect(proposalState(appt, d.proposals)).toEqual({ kind: "blocked_by", prerequisites: ["lead"] })
    const all = planSelection(d, [appt, q, lead].map((p) => ({ proposalId: p.id, reviewToken: p.review_token })))
    expect(all.ok && all.ordered.map((p) => p.kind)).toEqual(["lead", "quote_draft", "appointment_draft"])
  })
})

describe("appointment lead dependency: database and executor source locks", () => {
  const sql = readFileSync(join(__dirname, "..", "supabase", "migrations", "20261207120000_call_copilot_lead_continuity.sql"), "utf8")
  const approvals = readFileSync(join(__dirname, "..", "src", "lib", "approvals.ts"), "utf8")
  it("the dependency check covers create_quote and book_appointment; only a quote is refused for an existing quote", () => {
    expect(sql).toMatch(/prop\.action_type NOT IN \('create_quote', 'book_appointment'\) THEN RETURN NULL/)
    expect(sql).toMatch(/IF prop\.action_type = 'create_quote' AND l\.quote_id IS NOT NULL THEN/)
    expect(sql).toMatch(/kind IN \('quote_draft', 'appointment_draft'\) AND depends_on_proposal_id <> id/)
    expect(sql).toMatch(/p ->> 'kind' = 'appointment_draft' AND v_atype IS NOT DISTINCT FROM 'book_appointment'/)
  })
  it("the booking executor resolves lead_action_id only through that exact approved create_lead action's result", () => {
    const fn = approvals.slice(approvals.indexOf("async function resolveQuoteLeadRefs("), approvals.indexOf("type QuoteBookkeepingOutcome"))
    expect(fn).toMatch(/\.from\("pending_actions"\)\s*\.select\("result_id"\)\s*\.eq\("id", rawLeadActionId\)\s*\.eq\("shop_id", shopId\)\s*\.eq\("action_type", "create_lead"\)\s*\.eq\("status", "approved"\)/)
    expect(fn).not.toMatch(/customer_name|\.eq\("phone"|ilike|order\(/)
  })
  it("a booking that names a create_lead action, or a Call Copilot booking that names a lead, never creates a fallback lead", () => {
    const fn = approvals.slice(approvals.indexOf("async function applyQuoteBookingBookkeeping("), approvals.indexOf("async function executeBookAppointment("))
    expect(fn).toMatch(/if \(!refs\.leadId && !refs\.readError && \(refs\.noFallback \|\| opts\.strictLead\)\) \{[\s\S]{0,600}return \{ leadId: null, createFallback: false \}/)
    const exec = approvals.slice(approvals.indexOf("async function executeBookAppointment("))
    expect(exec).toMatch(/strictLead: callCheck\.callProposal && namesLead\(/)
  })
})
