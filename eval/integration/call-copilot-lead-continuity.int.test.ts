import { randomBytes } from "node:crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { executeApproval, executeRejection } from "@/lib/approvals"
import { findCallCopilotCallId } from "@/lib/call-copilot/capture-gate"
import { crmContextDigest, loadCrmSnapshot } from "@/lib/call-copilot/crm-resolution"
import { EXTRACTION_SCHEMA_VERSION, extractorOutputSchema } from "@/lib/call-copilot/extraction-schema"
import { recordCallCopilotEvent } from "@/lib/call-copilot/ingress"
import { planProposals, type PlannedProposal } from "@/lib/call-copilot/planner"
import { proposeFromCall, type ProposeOutcome } from "@/lib/call-copilot/proposals"
import { readEvidenceTranscript, recordTranscriptSegment, sealEvidence } from "@/lib/call-copilot/transcript"
import { INTEGRATION_WITH_SESSION, cleanup, ownerSessionClient, seedShop, type Seeded } from "./_db"
import { PW, resilientService, transient } from "./_governed-run-fixture"
import { FixtureExtractor, SEGMENTS, fullOutput as baseFullOutput } from "../_call-copilot-fixtures"

/**
 * Call Copilot -> lead -> draft quote continuity, on a real disposable Postgres.
 *
 * A quote proposal from a reviewed call names its lead one explicit way only: the lead trusted server code said the call
 * is about (`lead_id`), or the create_lead proposal staged from the SAME extraction (`lead_action_id`, substituted by the
 * database from the declared dependency). Approval links the draft to exactly that lead through the existing atomic
 * create_agent_lead_quote, or creates nothing. Every person, phone number and shop is fictional; shops are deleted after.
 */

// Provider boundaries only (no live vendor): bookings need a calendar seam and a confirmation drafter.
vi.mock("@/lib/aurinko", async (original) => ({
  ...(await original<typeof import("@/lib/aurinko")>()),
  getAccessTokenForShop: vi.fn(async () => "int-test-token"),
  listCalendarEvents: vi.fn(async () => []),
  createCalendarEvent: vi.fn(async () => ({ id: "ev-int", subject: "x", start: null, end: null, location: null })),
  updateCalendarEventTime: vi.fn(async () => undefined),
  deleteCalendarEvent: vi.fn(async () => undefined),
}))
vi.mock("@/lib/sms-drafter", () => ({ draftBookingConfirmationSms: vi.fn(async () => { throw new Error("drafter skipped in integration test") }) }))
vi.mock("@/lib/crm-provider", () => ({ pushBookingToCrm: vi.fn(async () => undefined), pushLeadToCrm: vi.fn(async () => undefined) }))
vi.mock("@/lib/agent-events", () => ({ dispatchAgentEvent: vi.fn(async () => undefined) }))

const PLAN_NOW = new Date("2099-11-20T12:00:00Z")
const fullOutput = () => baseFullOutput(SEGMENTS, "2099-12-04T09:00:00-08:00")
/** Only the kinds a test is about, in the fixture call's words. */
const only = (...kinds: string[]) => () => ({
  proposals: (fullOutput().proposals as { kind: string }[]).filter((p) => kinds.includes(p.kind)),
})
const BASE = Date.now() - 30 * 60 * 1000
const at = (s: number) => new Date(BASE + s * 1000).toISOString()

type World = { shop: Seeded; owner: SupabaseClient; providerCall: string; callId: string; revisionId: string; customerId: string }
let db: SupabaseClient
const shops: Seeded[] = []

async function event(shopId: string, e: Record<string, unknown>) {
  const r = await recordCallCopilotEvent(db, { shopId, provider: "twilio", event: e })
  expect(["recorded", "duplicate"]).toContain(r.outcome)
}
const ev = (c: string, seq: number, kind: string, s: number, extra: Record<string, unknown> = {}) => ({
  providerCallId: c, providerEventId: `${c}-${seq}`, sequence: seq, occurredAt: at(s), kind, ...extra,
})

/** A consented, transcribed, sealed call in a fresh shop whose customer already exists (exact phone). */
async function newWorld(): Promise<World> {
  const shop = await transient(() => seedShop(db, { password: PW }))
  shops.push(shop)
  expect((await db.from("shops").update({ timezone: "America/Los_Angeles" }).eq("id", shop.shopId)).error).toBeNull()
  const owner = await ownerSessionClient(shop.email, PW)
  const providerCall = `CA${randomBytes(16).toString("hex")}`
  for (const e of [
    ev(providerCall, 1, "call_opened", 0, { routeKind: "gradia_controlled_number" }),
    ev(providerCall, 2, "disclosure_delivered", 1, { party: "operator", disclosureVersion: "d1" }),
    ev(providerCall, 3, "disclosure_delivered", 2, { party: "caller", disclosureVersion: "d1" }),
    ev(providerCall, 4, "consent_granted", 3, { party: "operator", disclosureVersion: "d1", respondsToSequence: 2 }),
    ev(providerCall, 5, "consent_granted", 4, { party: "caller", disclosureVersion: "d1", respondsToSequence: 3 }),
  ]) await event(shop.shopId, e)
  const callId = (await findCallCopilotCallId(db, { shopId: shop.shopId, provider: "twilio", providerCallId: providerCall }))!
  for (const s of SEGMENTS) {
    const r = await recordTranscriptSegment(db, {
      shopId: shop.shopId, callId,
      segment: { providerSegmentId: `${providerCall}-s${s.index}`, index: s.index, speaker: s.speaker, text: s.text, startedAt: at(5 + s.index * 5), endedAt: at(8 + s.index * 5) },
    })
    expect(r.outcome).toBe("recorded")
  }
  const sealed = await sealEvidence(db, { shopId: shop.shopId, actorId: shop.ownerId, callId, declaredFinal: false, expectedSegmentCount: null })
  if (sealed.outcome !== "sealed" && sealed.outcome !== "unchanged") throw new Error(JSON.stringify(sealed))
  const { data: cust, error } = await db.from("customers")
    .insert({ shop_id: shop.shopId, name: "Jordan Rivera", phone: "+1 555 014 2988", email: "jordan.rivera@example.test" }).select("id").single()
  if (error) throw new Error(error.message)
  // A menu so the draft has a priced line (the executor prices from the menu at approval, never from the call).
  expect((await db.from("services").insert({ shop_id: shop.shopId, name: "Ceramic coating", price_cents: 90000, duration_minutes: 180 })).error).toBeNull()
  return { shop, owner, providerCall, callId, revisionId: sealed.evidenceRevisionId, customerId: (cust as { id: string }).id }
}

async function existingLead(w: World, over: Record<string, unknown> = {}) {
  const { data, error } = await db.from("leads")
    .insert({ shop_id: w.shop.shopId, customer_id: w.customerId, customer_name: "Jordan Rivera", phone: "+15550142988", status: "new", ...over })
    .select("id,stage,quote_id").single()
  if (error) throw new Error(error.message)
  return data as { id: string; stage: string | null; quote_id: string | null }
}

const propose = (w: World, script: () => unknown, extra: { knownLeadId?: string | null; knownCustomerId?: string | null; version?: string } = {}): Promise<ProposeOutcome> =>
  proposeFromCall(db, { extractor: new FixtureExtractor(script as never, { version: extra.version ?? "1" }) }, {
    shopId: w.shop.shopId, actorId: w.shop.ownerId, callId: w.callId, evidenceRevisionId: w.revisionId, now: PLAN_NOW,
    knownCustomerId: extra.knownCustomerId === undefined ? w.customerId : extra.knownCustomerId, knownLeadId: extra.knownLeadId,
  })

type Prop = { id: string; kind: string; route: string; action_type: string | null; pending_action_id: string; review_reason: string | null; staged_payload: Record<string, unknown> | null; depends_on_proposal_id: string | null }
const proposalsOf = async (w: World) => ((await db.from("call_copilot_proposals").select("*").eq("shop_id", w.shop.shopId).eq("call_id", w.callId).order("created_at")).data ?? []) as Prop[]
const kind = async (w: World, k: string) => (await proposalsOf(w)).find((p) => p.kind === k)!
const pending = async (id: string) => (await db.from("pending_actions").select("status,result_id,payload").eq("id", id).single()).data as { status: string; result_id: string | null; payload: Record<string, unknown> }
const approve = (w: World, actionId: string, client: SupabaseClient = db) => executeApproval(client, actionId, w.shop.shopId, { userId: w.shop.ownerId })
const count = async (table: string, shopId: string) => (await db.from(table).select("*", { count: "exact", head: true }).eq("shop_id", shopId)).count ?? 0
const effects = async (w: World) => ({
  quotes: await count("quotes", w.shop.shopId), leads: await count("leads", w.shop.shopId), appointments: await count("appointments", w.shop.shopId),
  linked: (await db.from("leads").select("id").eq("shop_id", w.shop.shopId).not("quote_id", "is", null)).data!.length,
})

/** Plans exactly as proposeFromCall does, so a test can hand the trusted recorder a deliberately altered plan. */
async function plannedFor(w: World, script: () => unknown, knownLeadId?: string) {
  const read = await readEvidenceTranscript(db, { shopId: w.shop.shopId, actorId: w.shop.ownerId, callId: w.callId, evidenceRevisionId: w.revisionId })
  if (read.outcome !== "ok") throw new Error(read.outcome)
  const output = extractorOutputSchema.parse(script())
  const crm = await loadCrmSnapshot(db, { shopId: w.shop.shopId, output, knownCustomerId: w.customerId, knownLeadId })
  const plan = planProposals(output, {
    callId: w.callId, evidence: { revisionId: read.transcript.evidenceRevisionId, revision: read.transcript.revision },
    segments: new Map(read.transcript.segments.map((s) => [s.index, { index: s.index, text: s.text }])), crm, now: PLAN_NOW, timezone: "America/Los_Angeles",
  })
  return { planned: plan.planned, digest: crmContextDigest(crm, { timezone: "America/Los_Angeles" }) }
}
const record = (w: World, planned: PlannedProposal[] | Record<string, unknown>[], digest: string, extractor = `direct-${randomBytes(4).toString("hex")}`) =>
  db.rpc("call_copilot_record_extraction", {
    p_shop: w.shop.shopId, p_actor: w.shop.ownerId, p_call: w.callId, p_revision: w.revisionId,
    p_run: { status: "completed", failure_code: null, refused_count: 0, extractor_id: extractor, extractor_version: "1", schema_version: EXTRACTION_SCHEMA_VERSION, crm_context_digest: digest, definition_agent_id: null, definition_revision: null },
    p_proposals: planned,
  })

describe.skipIf(!INTEGRATION_WITH_SESSION)("Call Copilot quote -> lead continuity, real Postgres", () => {
  beforeAll(() => { db = resilientService() })
  afterAll(async () => { for (const s of shops) await cleanup(db, s).catch(() => undefined) })
  afterEach(() => vi.clearAllMocks())

  // -------------------------------------------------------------------------------------------
  describe("a known existing lead", () => {
    it("the quote carries exactly that lead_id and, once approved, is ONE draft linked both ways; nothing is sent, booked or moved", async () => {
      const w = await newWorld()
      const lead = await existingLead(w)
      expect(await propose(w, only("lead", "quote_draft"), { knownLeadId: lead.id })).toMatchObject({ status: "recorded" })
      const q = await kind(w, "quote_draft")
      expect(q).toMatchObject({ route: "pending_action", action_type: "create_quote", depends_on_proposal_id: null })
      expect(q.staged_payload).toMatchObject({ lead_id: lead.id })
      expect(q.staged_payload).not.toHaveProperty("lead_action_id")
      // a change to an existing lead has no guarded executor: the heard lead stays review-only, no second lead is proposed
      expect(await kind(w, "lead")).toMatchObject({ route: "review_only", review_reason: "no_guarded_executor" })

      const r = await approve(w, q.pending_action_id)
      expect(r).toMatchObject({ ok: true, status: "executed", actionType: "create_quote", leadLink: { status: "linked", leadId: lead.id } })
      const draft = (await db.from("quotes").select("id,lead_id,status,created_by,customer_id").eq("shop_id", w.shop.shopId)).data!
      expect(draft).toEqual([{ id: (r as { resultId: string }).resultId, lead_id: lead.id, status: "draft", created_by: "agent", customer_id: w.customerId }])
      const after = (await db.from("leads").select("quote_id,stage").eq("id", lead.id).single()).data!
      expect(after).toEqual({ quote_id: draft[0].id, stage: lead.stage })
      expect(await count("appointments", w.shop.shopId)).toBe(0)
      // replay: reported, nothing new
      expect(await approve(w, q.pending_action_id)).toMatchObject({ ok: true, status: "already_decided" })
      expect(await effects(w)).toMatchObject({ quotes: 1, leads: 1, linked: 1 })
    })

    it("concurrent approvals of the quote create exactly one linked draft", async () => {
      const w = await newWorld()
      const lead = await existingLead(w)
      await propose(w, only("quote_draft"), { knownLeadId: lead.id })
      const q = await kind(w, "quote_draft")
      const results = await Promise.all(Array.from({ length: 6 }, () => approve(w, q.pending_action_id)))
      expect(results.filter((x) => x.ok && x.status === "executed")).toHaveLength(1)
      expect(await effects(w)).toMatchObject({ quotes: 1, linked: 1 })
    })

    it("a lead that got another quote after the proposal refuses the approval and creates nothing", async () => {
      const w = await newWorld()
      const lead = await existingLead(w)
      await propose(w, only("quote_draft"), { knownLeadId: lead.id })
      const q = await kind(w, "quote_draft")
      const { data: other } = await db.from("quotes").insert({ shop_id: w.shop.shopId, customer_id: w.customerId, lead_id: lead.id, status: "draft", line_items: [], subtotal_cents: 0, discount_cents: 0, total_cents: 0, created_by: "owner" }).select("id").single()
      expect((await db.from("leads").update({ quote_id: (other as { id: string }).id }).eq("id", lead.id)).error).toBeNull()
      expect(await approve(w, q.pending_action_id)).toMatchObject({ ok: false, error: expect.stringMatching(/already has a quote/) })
      expect(await pending(q.pending_action_id)).toMatchObject({ status: "pending", result_id: null })
      expect(await count("quotes", w.shop.shopId)).toBe(1)
      const audit = (await db.from("control_execution_decisions").select("allowed,reason").eq("action_id", q.pending_action_id)).data!
      expect(audit).toContainEqual({ allowed: false, reason: "call_lead_quoted" })
    })

    it("a lead moved to another customer after the proposal refuses the approval and creates nothing", async () => {
      const w = await newWorld()
      const lead = await existingLead(w)
      await propose(w, only("quote_draft"), { knownLeadId: lead.id })
      const q = await kind(w, "quote_draft")
      const { data: c2 } = await db.from("customers").insert({ shop_id: w.shop.shopId, name: "Casey Morgan", phone: "+1 555 014 3001" }).select("id").single()
      expect((await db.from("leads").update({ customer_id: (c2 as { id: string }).id }).eq("id", lead.id)).error).toBeNull()
      expect(await approve(w, q.pending_action_id)).toMatchObject({ ok: false, error: expect.stringMatching(/no longer matches this customer/) })
      expect(await count("quotes", w.shop.shopId)).toBe(0)
    })

    it("an unusable named lead (another customer, already quoted, another shop, forged) is never linked and never left unlinked", async () => {
      const w = await newWorld()
      const other = await newWorld()
      const foreign = await existingLead(other)
      const { data: c2 } = await db.from("customers").insert({ shop_id: w.shop.shopId, name: "Casey Morgan", phone: "+1 555 014 3001" }).select("id").single()
      const notTheirs = await existingLead(w, { customer_id: (c2 as { id: string }).id, customer_name: "Casey Morgan", phone: "+15550143001" })
      const cases: [string, string, string][] = [
        [notTheirs.id, "lead_customer_mismatch", "a"],
        [foreign.id, "lead_unverified", "b"],
        [crypto.randomUUID(), "lead_unverified", "c"],
      ]
      const outcomes: ProposeOutcome[] = []
      for (const [leadId, , version] of cases) outcomes.push(await propose(w, only("quote_draft"), { knownLeadId: leadId, version }))
      // every request is recorded as its own run (different extractor version) ...
      for (const o of outcomes) expect(o).toMatchObject({ status: "recorded" })
      const idsOf = (o: ProposeOutcome) => (o.status === "recorded" || o.status === "replayed" ? o.proposalIds : [])
      // ... and the two unreadable ids (another shop's, forged) are the SAME safe outcome: the snapshot records only
      // "unavailable", never the id, so the second deduplicates onto the first's lead_unverified proposal.
      expect(outcomes[2]).toMatchObject({ counts: { deduplicated: 1 } })
      expect(idsOf(outcomes[2])).toEqual(idsOf(outcomes[1]))
      expect(idsOf(outcomes[0]).filter((id) => idsOf(outcomes[1]).includes(id))).toEqual([])
      const quotes = (await proposalsOf(w)).filter((p) => p.kind === "quote_draft")
      expect(quotes.map((p) => [p.route, p.review_reason]).sort()).toEqual([["review_only", "lead_customer_mismatch"], ["review_only", "lead_unverified"]])
      for (const q of quotes) expect(q).toMatchObject({ action_type: null, staged_payload: null, pending_action_id: null })
      expect(JSON.stringify(quotes)).not.toContain(foreign.id)
      expect(await count("pending_actions", w.shop.shopId)).toBe(0)
      expect(await effects(w)).toMatchObject({ quotes: 0 })
      // the other shop is untouched
      expect(await effects(other)).toMatchObject({ quotes: 0, leads: 1 })
    })

    it("the trusted recorder itself refuses a lead_id that is not this customer's unquoted lead in this shop", async () => {
      const w = await newWorld()
      const other = await newWorld()
      const foreign = await existingLead(other)
      const quoted = await existingLead(w)
      const { data: oq } = await db.from("quotes").insert({ shop_id: w.shop.shopId, customer_id: w.customerId, lead_id: quoted.id, status: "draft", line_items: [], subtotal_cents: 0, discount_cents: 0, total_cents: 0, created_by: "owner" }).select("id").single()
      expect((await db.from("leads").update({ quote_id: (oq as { id: string }).id }).eq("id", quoted.id)).error).toBeNull()
      const { planned, digest } = await plannedFor(w, only("quote_draft"))
      for (const leadId of [foreign.id, quoted.id, crypto.randomUUID()]) {
        const forged = planned.map((p) => (p.action_type === "create_quote" ? { ...p, payload: { ...p.payload, lead_id: leadId } } : p))
        expect((await record(w, forged, digest)).error?.code).toBe("42501")
      }
      expect(await count("call_copilot_proposals", w.shop.shopId)).toBe(0)
      expect(await count("pending_actions", w.shop.shopId)).toBe(0)
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("create the lead, then the quote, from the same reviewed call", () => {
    async function dependentWorld() {
      const w = await newWorld()
      expect(await propose(w, only("lead", "quote_draft"))).toMatchObject({ status: "recorded" })
      const lead = await kind(w, "lead")
      const quote = await kind(w, "quote_draft")
      return { w, lead, quote }
    }

    it("stages a plain create_lead and a quote whose lead_action_id is exactly that proposal's action; approved in order, ONE linked draft", async () => {
      const { w, lead, quote } = await dependentWorld()
      expect(lead).toMatchObject({ route: "pending_action", action_type: "create_lead" })
      expect(lead.staged_payload).toEqual({ customer_name: "Jordan Rivera", phone: "+15550142988", car_info: null, pin_notes: null, status: "new" })
      expect(quote).toMatchObject({ route: "pending_action", depends_on_proposal_id: lead.id })
      expect(quote.staged_payload!.lead_action_id).toBe(lead.pending_action_id)
      expect(quote.staged_payload).not.toHaveProperty("lead_id")
      expect(await effects(w)).toMatchObject({ quotes: 0, leads: 0 })

      const l = await approve(w, lead.pending_action_id)
      expect(l).toMatchObject({ ok: true, status: "executed", actionType: "create_lead" })
      const leadId = (l as { resultId: string }).resultId
      const saved = (await db.from("leads").select("customer_id,quote_id").eq("id", leadId).single()).data!
      expect(saved).toEqual({ customer_id: w.customerId, quote_id: null })
      expect(await count("customers", w.shop.shopId)).toBe(1) // the existing customer, not a new one

      const q = await approve(w, quote.pending_action_id)
      expect(q).toMatchObject({ ok: true, status: "executed", actionType: "create_quote", leadLink: { status: "linked", leadId } })
      const draft = (await db.from("quotes").select("id,lead_id,status").eq("shop_id", w.shop.shopId)).data!
      expect(draft).toEqual([{ id: (q as { resultId: string }).resultId, lead_id: leadId, status: "draft" }])
      expect((await db.from("leads").select("quote_id").eq("id", leadId).single()).data!.quote_id).toBe(draft[0].id)
      expect(await approve(w, quote.pending_action_id)).toMatchObject({ ok: true, status: "already_decided" })
      expect(await effects(w)).toEqual({ quotes: 1, leads: 1, appointments: 0, linked: 1 })
    })

    it("a dependency still waiting refuses the quote at the claim; nothing is created and the quote stays waiting", async () => {
      const { w, quote } = await dependentWorld()
      expect(await approve(w, quote.pending_action_id)).toMatchObject({ ok: false, error: expect.stringMatching(/Approve the lead from this call first/) })
      expect(await pending(quote.pending_action_id)).toMatchObject({ status: "pending", result_id: null })
      expect(await effects(w)).toMatchObject({ quotes: 0, leads: 0 })
      const audit = (await db.from("control_execution_decisions").select("allowed,reason").eq("action_id", quote.pending_action_id)).data!
      expect(audit).toContainEqual({ allowed: false, reason: "call_lead_pending" })
    })

    it("a dismissed dependency makes the quote fail closed for good, never an unlinked draft", async () => {
      const { w, lead, quote } = await dependentWorld()
      expect(await executeRejection(db, lead.pending_action_id, w.shop.shopId, { userId: w.shop.ownerId })).toMatchObject({ ok: true })
      expect(await approve(w, quote.pending_action_id)).toMatchObject({ ok: false, error: expect.stringMatching(/was not saved/) })
      expect(await effects(w)).toMatchObject({ quotes: 0, leads: 0 })
      expect(await pending(quote.pending_action_id)).toMatchObject({ status: "pending", result_id: null })
    })

    it("an approved dependency with an unknown outcome (no recorded result) refuses the quote", async () => {
      const { w, lead, quote } = await dependentWorld()
      // simulate a lead execution that was claimed but whose outcome was never recorded
      expect((await db.from("pending_actions").update({ status: "approved", decided_at: new Date().toISOString(), decided_by_user: w.shop.ownerId }).eq("id", lead.pending_action_id)).error).toBeNull()
      expect(await approve(w, quote.pending_action_id)).toMatchObject({ ok: false, error: expect.stringMatching(/not been confirmed as saved/) })
      expect(await effects(w)).toMatchObject({ quotes: 0 })
    })

    it("a saved lead that is gone, moved to another customer, or already quoted refuses the quote", async () => {
      for (const change of ["gone", "moved", "quoted"] as const) {
        const { w, lead, quote } = await dependentWorld()
        const l = await approve(w, lead.pending_action_id)
        const leadId = (l as { resultId: string }).resultId
        if (change === "gone") expect((await db.from("leads").delete().eq("id", leadId)).error).toBeNull()
        if (change === "moved") {
          const { data: c2 } = await db.from("customers").insert({ shop_id: w.shop.shopId, name: "Casey Morgan", phone: "+1 555 014 3001" }).select("id").single()
          expect((await db.from("leads").update({ customer_id: (c2 as { id: string }).id }).eq("id", leadId)).error).toBeNull()
        }
        if (change === "quoted") {
          const { data: oq } = await db.from("quotes").insert({ shop_id: w.shop.shopId, customer_id: w.customerId, lead_id: leadId, status: "draft", line_items: [], subtotal_cents: 0, discount_cents: 0, total_cents: 0, created_by: "owner" }).select("id").single()
          expect((await db.from("leads").update({ quote_id: (oq as { id: string }).id }).eq("id", leadId)).error).toBeNull()
        }
        const before = await count("quotes", w.shop.shopId)
        expect(await approve(w, quote.pending_action_id), change).toMatchObject({ ok: false })
        expect(await count("quotes", w.shop.shopId), change).toBe(before)
        expect(await pending(quote.pending_action_id), change).toMatchObject({ status: "pending", result_id: null })
      }
    })

    it("stale evidence stales both the lead and the quote; neither runs", async () => {
      const { w, lead, quote } = await dependentWorld()
      await event(w.shop.shopId, ev(w.providerCall, 6, "call_ended", 70))
      expect(await approve(w, lead.pending_action_id)).toMatchObject({ ok: false, error: expect.stringMatching(/evidence/i) })
      expect(await approve(w, quote.pending_action_id)).toMatchObject({ ok: false })
      expect(await effects(w)).toMatchObject({ quotes: 0, leads: 0 })
    })

    it("a change to the lead between the quote's claim and its effect is caught before the draft is written", async () => {
      const { w, lead, quote } = await dependentWorld()
      const leadId = ((await approve(w, lead.pending_action_id)) as { resultId: string }).resultId
      const { data: c2 } = await db.from("customers").insert({ shop_id: w.shop.shopId, name: "Casey Morgan", phone: "+1 555 014 3001" }).select("id").single()
      const afterClaim = new Proxy(db, {
        get(target, prop) {
          if (prop === "rpc") {
            return async (name: string, args?: Record<string, unknown>) => {
              const res = await (target.rpc as unknown as (n: string, a?: unknown) => PromiseLike<{ data: { id?: string } | null; error: unknown }>)(name, args)
              if (name === "claim_control_action" && !res.error && res.data?.id) {
                expect((await db.from("leads").update({ customer_id: (c2 as { id: string }).id }).eq("id", leadId)).error).toBeNull()
              }
              return res
            }
          }
          const v = Reflect.get(target, prop, target)
          return typeof v === "function" ? v.bind(target) : v
        },
      }) as SupabaseClient
      expect(await approve(w, quote.pending_action_id, afterClaim)).toMatchObject({ ok: false, error: expect.stringMatching(/Nothing was created/) })
      expect(await count("quotes", w.shop.shopId)).toBe(0)
      expect(await pending(quote.pending_action_id)).toMatchObject({ status: "pending", result_id: null })
      const audit = (await db.from("control_execution_decisions").select("allowed,reason").eq("action_id", quote.pending_action_id).order("id")).data!
      expect(audit[0]).toMatchObject({ allowed: true })
      expect(audit).toContainEqual({ allowed: false, reason: "call_lead_unavailable" })
    })

    it("the owner's own session (dashboard path) runs the same chain and links the draft", async () => {
      const { w, lead, quote } = await dependentWorld()
      const l = await approve(w, lead.pending_action_id, w.owner)
      expect(l).toMatchObject({ ok: true, status: "executed", actionType: "create_lead" })
      const q = await approve(w, quote.pending_action_id, w.owner)
      expect(q).toMatchObject({ ok: true, status: "executed", leadLink: { status: "linked", leadId: (l as { resultId: string }).resultId } })
    })

    it("replayed and concurrent extractions stage ONE lead and ONE dependent quote, always naming the same action", async () => {
      const w = await newWorld()
      let seamCalls = 0
      const counted = () => { seamCalls += 1; return only("lead", "quote_draft")() }
      const results = await Promise.all(Array.from({ length: 5 }, () => propose(w, counted)))
      // one attempt per output identity: the others reuse the stored output (replayed) or see it still in progress
      expect(results.filter((r) => r.status === "recorded")).toHaveLength(1)
      expect(results.every((r) => ["recorded", "replayed", "in_progress"].includes(r.status))).toBe(true)
      expect(seamCalls).toBe(1)
      // a new extractor version is a new run that deduplicates onto the identical proposals
      expect(await propose(w, only("lead", "quote_draft"), { version: "2" })).toMatchObject({ status: "recorded", counts: { deduplicated: 2 } })
      const props = await proposalsOf(w)
      expect(props.map((p) => p.kind).sort()).toEqual(["lead", "quote_draft"])
      const [lead, quote] = [props.find((p) => p.kind === "lead")!, props.find((p) => p.kind === "quote_draft")!]
      expect(quote.staged_payload!.lead_action_id).toBe(lead.pending_action_id)
      expect(await count("pending_actions", w.shop.shopId)).toBe(2)
      // approving the lead concurrently saves one lead; then one draft
      const ls = await Promise.all(Array.from({ length: 4 }, () => approve(w, lead.pending_action_id)))
      expect(ls.filter((r) => r.ok && r.status === "executed")).toHaveLength(1)
      const qs = await Promise.all(Array.from({ length: 4 }, () => approve(w, quote.pending_action_id)))
      expect(qs.filter((r) => r.ok && r.status === "executed")).toHaveLength(1)
      expect(await effects(w)).toEqual({ quotes: 1, leads: 1, appointments: 0, linked: 1 })
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("the dependency is explicit and enforced by the database", () => {
    it("a lead_action_id from the caller is refused; only the declared dependency is substituted", async () => {
      const w = await newWorld()
      const { planned, digest } = await plannedFor(w, only("lead", "quote_draft"))
      const forged = planned.map((p) => {
        if (p.action_type !== "create_quote") return p
        const { depends_on: _d, ...rest } = p
        void _d
        return { ...rest, payload: { ...p.payload, lead_action_id: crypto.randomUUID() } }
      })
      expect((await record(w, forged, digest)).error?.code).toBe("22023")
      // depends_on must point backwards, at a lead, from a quote
      const forward = planned.map((p, i) => (p.action_type === "create_quote" ? { ...p, depends_on: i } : p))
      expect((await record(w, forward, digest)).error?.code).toBe("22023")
      const notLead = [planned[1], { ...planned[1], depends_on: 0 }]
      expect((await record(w, notLead, digest)).error?.code).toBe("22023")
      expect(await count("call_copilot_proposals", w.shop.shopId)).toBe(0)
      expect(await count("pending_actions", w.shop.shopId)).toBe(0)
    })

    it("a create_lead that is not the proposal's own customer, or carries anything but a plain new lead, is refused", async () => {
      const w = await newWorld()
      const { planned, digest } = await plannedFor(w, only("lead"))
      const lead = planned[0]
      expect(lead.action_type).toBe("create_lead")
      for (const bad of [
        { ...lead, payload: { ...lead.payload, customer_name: "Someone Else" } },
        { ...lead, payload: { ...lead.payload, status: "booked" } },
        { ...lead, payload: { ...lead.payload, quote_id: crypto.randomUUID() } },
        { ...lead, bind: ["name"] },
        { ...lead, kind: "customer" },
      ]) expect((await record(w, [bad], digest)).error?.code).toBe("22023")
      expect(await count("pending_actions", w.shop.shopId)).toBe(0)
    })

    it("when the lead cannot be staged, the dependent quote is recorded review-only and never queued", async () => {
      const w = await newWorld()
      const { planned, digest } = await plannedFor(w, only("lead", "quote_draft"))
      // the lead falls back to review-only (as the Control Center policy fallback would make it)
      const leadAt = planned.findIndex((p) => p.kind === "lead")
      const altered = planned.map((p, i) => (i === leadAt ? { ...p, route: "review_only", action_type: undefined, payload: undefined, review_reason: "policy_does_not_permit_staging" } : p))
      expect((await record(w, altered, digest)).error).toBeNull()
      const q = await kind(w, "quote_draft")
      expect(q).toMatchObject({ route: "review_only", review_reason: "lead_dependency_unavailable", action_type: null, staged_payload: null })
      expect(q.depends_on_proposal_id).toBe((await kind(w, "lead")).id)
      expect(await count("pending_actions", w.shop.shopId)).toBe(0)
    })

    it("another shop's owner can neither approve the lead nor the quote, and a cross-shop recheck says nothing", async () => {
      const { w, lead, quote } = await (async () => {
        const w = await newWorld()
        await propose(w, only("lead", "quote_draft"))
        return { w, lead: await kind(w, "lead"), quote: await kind(w, "quote_draft") }
      })()
      const other = await newWorld()
      for (const id of [lead.pending_action_id, quote.pending_action_id]) {
        expect(await executeApproval(other.owner, id, other.shop.shopId, { userId: other.shop.ownerId })).toMatchObject({ ok: true, status: "already_decided" })
        expect(await executeApproval(other.owner, id, w.shop.shopId, { userId: other.shop.ownerId })).toMatchObject({ ok: false })
        expect(await pending(id)).toMatchObject({ status: "pending", result_id: null })
      }
      const r = await other.owner.rpc("call_copilot_pre_effect_recheck", { p_shop: w.shop.shopId, p_action: quote.pending_action_id })
      expect(r.error?.code).toBe("42501")
      expect((await other.owner.rpc("call_copilot_lead_dependency", { p_shop: w.shop.shopId, p_proposal: quote.id })).error).not.toBeNull()
      expect(await effects(w)).toMatchObject({ quotes: 0, leads: 0 })
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("the appointment from the same call books onto the same lead, never a second one", () => {
    /** A shop with a (mocked) calendar connection; the call heard a lead, a quote and a grounded appointment. */
    async function bookingWorld(knownLead = false) {
      const w = await newWorld()
      expect((await db.from("shops").update({ aurinko_account_id: 1_000_000 + Math.floor(Math.random() * 900_000_000), quiet_hours_start: 0, quiet_hours_end: 0 }).eq("id", w.shop.shopId)).error).toBeNull()
      const lead = knownLead ? await existingLead(w) : null
      expect(await propose(w, only("lead", "quote_draft", "appointment_draft"), { knownLeadId: lead?.id })).toMatchObject({ status: "recorded" })
      return { w, existing: lead, lead: await kind(w, "lead"), quote: await kind(w, "quote_draft"), appt: await kind(w, "appointment_draft") }
    }
    const booked = async (w: World) => (await db.from("appointments").select("id,lead_id,customer_id").eq("shop_id", w.shop.shopId)).data!

    it("lead -> quote -> appointment: one lead, one quote linked to it, one appointment on that same lead; replays add nothing", async () => {
      const { w, lead, quote, appt } = await bookingWorld()
      expect(appt).toMatchObject({ route: "pending_action", action_type: "book_appointment", depends_on_proposal_id: lead.id })
      expect(appt.staged_payload!.lead_action_id).toBe(lead.pending_action_id)
      expect(appt.staged_payload).not.toHaveProperty("lead_id")
      const leadId = ((await approve(w, lead.pending_action_id)) as { resultId: string }).resultId
      expect(await approve(w, quote.pending_action_id)).toMatchObject({ ok: true, status: "executed", leadLink: { status: "linked", leadId } })
      expect(await approve(w, appt.pending_action_id)).toMatchObject({ ok: true, status: "executed", actionType: "book_appointment" })
      expect(await booked(w)).toEqual([{ id: expect.any(String), lead_id: leadId, customer_id: w.customerId }])
      const leads = (await db.from("leads").select("id,quote_id").eq("shop_id", w.shop.shopId)).data!
      const quotes = (await db.from("quotes").select("id,lead_id").eq("shop_id", w.shop.shopId)).data!
      expect(leads).toEqual([{ id: leadId, quote_id: quotes[0].id }])
      expect(quotes).toEqual([{ id: leads[0].quote_id, lead_id: leadId }])
      for (const id of [lead.pending_action_id, quote.pending_action_id, appt.pending_action_id]) {
        expect(await approve(w, id)).toMatchObject({ ok: true, status: "already_decided" })
      }
      expect(await effects(w)).toEqual({ quotes: 1, leads: 1, appointments: 1, linked: 1 })
    })

    it("the appointment approved before the quote still books onto the lead; the quote then links to it (one lead)", async () => {
      const { w, lead, quote, appt } = await bookingWorld()
      const leadId = ((await approve(w, lead.pending_action_id)) as { resultId: string }).resultId
      expect(await approve(w, appt.pending_action_id)).toMatchObject({ ok: true, status: "executed" })
      expect(await approve(w, quote.pending_action_id)).toMatchObject({ ok: true, status: "executed", leadLink: { status: "linked", leadId } })
      expect((await booked(w)).map((a) => a.lead_id)).toEqual([leadId])
      expect(await effects(w)).toEqual({ quotes: 1, leads: 1, appointments: 1, linked: 1 })
    })

    it("a waiting, dismissed or unconfirmed lead refuses the booking before anything is booked, and no lead is created", async () => {
      for (const state of ["pending", "dismissed", "unconfirmed"] as const) {
        const { w, lead, appt } = await bookingWorld()
        if (state === "dismissed") expect(await executeRejection(db, lead.pending_action_id, w.shop.shopId, { userId: w.shop.ownerId })).toMatchObject({ ok: true })
        if (state === "unconfirmed") {
          expect((await db.from("pending_actions").update({ status: "approved", decided_at: new Date().toISOString(), decided_by_user: w.shop.ownerId }).eq("id", lead.pending_action_id)).error).toBeNull()
        }
        const r = await approve(w, appt.pending_action_id)
        expect(r, state).toMatchObject({ ok: false })
        if (state === "pending") expect(r).toMatchObject({ error: expect.stringMatching(/Approve the lead from this call first/) })
        expect(await pending(appt.pending_action_id), state).toMatchObject({ status: "pending", result_id: null })
        expect(await effects(w), state).toMatchObject({ appointments: 0, leads: 0 })
        const audit = (await db.from("control_execution_decisions").select("allowed,reason").eq("action_id", appt.pending_action_id)).data!
        const reason = { pending: "call_lead_pending", dismissed: "call_lead_unavailable", unconfirmed: "call_lead_unconfirmed" }[state]
        expect(audit, state).toContainEqual({ allowed: false, reason })
      }
    })

    it("a saved lead moved to another customer refuses the booking; nothing is booked and no replacement lead appears", async () => {
      const { w, lead, appt } = await bookingWorld()
      const leadId = ((await approve(w, lead.pending_action_id)) as { resultId: string }).resultId
      const { data: c2 } = await db.from("customers").insert({ shop_id: w.shop.shopId, name: "Casey Morgan", phone: "+1 555 014 3001" }).select("id").single()
      expect((await db.from("leads").update({ customer_id: (c2 as { id: string }).id }).eq("id", leadId)).error).toBeNull()
      expect(await approve(w, appt.pending_action_id)).toMatchObject({ ok: false })
      expect(await effects(w)).toMatchObject({ appointments: 0, leads: 1 })
    })

    it("concurrent approvals of the dependent booking book once, on the one lead", async () => {
      const { w, lead, appt } = await bookingWorld()
      const leadId = ((await approve(w, lead.pending_action_id)) as { resultId: string }).resultId
      const rs = await Promise.all(Array.from({ length: 5 }, () => approve(w, appt.pending_action_id)))
      expect(rs.filter((r) => r.ok && r.status === "executed")).toHaveLength(1)
      expect((await booked(w)).map((a) => a.lead_id)).toEqual([leadId])
      expect(await count("leads", w.shop.shopId)).toBe(1)
    })

    it("a known existing lead: quote and appointment carry the same lead_id and both land on it; no new lead", async () => {
      const { w, existing, quote, appt } = await bookingWorld(true)
      expect(quote.staged_payload).toMatchObject({ lead_id: existing!.id })
      expect(appt.staged_payload).toMatchObject({ lead_id: existing!.id })
      expect(appt.depends_on_proposal_id).toBeNull()
      expect(await approve(w, quote.pending_action_id)).toMatchObject({ ok: true, status: "executed", leadLink: { status: "linked", leadId: existing!.id } })
      expect(await approve(w, appt.pending_action_id)).toMatchObject({ ok: true, status: "executed" })
      expect((await booked(w)).map((a) => a.lead_id)).toEqual([existing!.id])
      expect(await effects(w)).toEqual({ quotes: 1, leads: 1, appointments: 1, linked: 1 })
    })

    it("the recorder refuses a caller-supplied lead_action_id on a booking, and a booking depending on a non-lead", async () => {
      const w = await newWorld()
      const { planned, digest } = await plannedFor(w, only("lead", "appointment_draft"))
      const at = planned.findIndex((p) => p.action_type === "book_appointment")
      expect(planned[at].depends_on).toBe(planned.findIndex((p) => p.action_type === "create_lead"))
      const forged = planned.map((p, i) => {
        if (i !== at) return p
        const { depends_on: _d, ...rest } = p
        void _d
        return { ...rest, payload: { ...p.payload, lead_action_id: crypto.randomUUID() } }
      })
      expect((await record(w, forged, digest)).error?.code).toBe("22023")
      expect((await record(w, [planned[at]].map((p) => ({ ...p, depends_on: 0 })), digest)).error?.code).toBe("22023")
      expect(await count("pending_actions", w.shop.shopId)).toBe(0)
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("backward compatibility", () => {
    it("a call that names no lead and hears none creates the draft unlinked, exactly as before", async () => {
      const w = await newWorld()
      await propose(w, only("quote_draft"))
      const q = await kind(w, "quote_draft")
      expect(q.staged_payload).not.toHaveProperty("lead_id")
      expect(q.staged_payload).not.toHaveProperty("lead_action_id")
      const r = await approve(w, q.pending_action_id)
      expect(r).toMatchObject({ ok: true, status: "executed", actionType: "create_quote", leadLink: { status: "not_linked", reason: "no_reference" } })
      expect(await effects(w)).toMatchObject({ quotes: 1, leads: 0, linked: 0 })
    })

    it("a booking that names no lead and hears none is staged and executed exactly as before (its own new lead)", async () => {
      const w = await newWorld()
      expect((await db.from("shops").update({ aurinko_account_id: 1_000_000 + Math.floor(Math.random() * 900_000_000), quiet_hours_start: 0, quiet_hours_end: 0 }).eq("id", w.shop.shopId)).error).toBeNull()
      await propose(w, only("appointment_draft"))
      const a = await kind(w, "appointment_draft")
      expect(a.staged_payload).not.toHaveProperty("lead_id")
      expect(a.staged_payload).not.toHaveProperty("lead_action_id")
      expect(a.depends_on_proposal_id).toBeNull()
      expect(await approve(w, a.pending_action_id)).toMatchObject({ ok: true, status: "executed", actionType: "book_appointment" })
      const leads = (await db.from("leads").select("id").eq("shop_id", w.shop.shopId)).data!
      expect(leads).toHaveLength(1)
      expect((await db.from("appointments").select("lead_id").eq("shop_id", w.shop.shopId)).data).toEqual([{ lead_id: leads[0].id }])
    })
  })
})
