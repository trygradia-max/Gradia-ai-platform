import { randomBytes } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { findCallCopilotCallId } from "@/lib/call-copilot/capture-gate"
import { EXTRACTION_SCHEMA_VERSION } from "@/lib/call-copilot/extraction-schema"
import { recordCallCopilotEvent } from "@/lib/call-copilot/ingress"
import { prepareFromCall, type PrepareOutcome } from "@/lib/call-copilot/prepare"
import { recordTranscriptSegment, sealEvidence } from "@/lib/call-copilot/transcript"
import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, type Seeded } from "./_db"
import { PW, resilientService, transient } from "./_governed-run-fixture"
import { FixtureExtractor, SEGMENTS, fullOutput as baseFullOutput, type FixtureSegment } from "../_call-copilot-fixtures"

/**
 * Call Copilot completion orchestration on a real, disposable Postgres: the owner's explicit "Prepare proposals" path.
 *
 * prepareFromCall resolves the call's current sealed evidence on the server, then proposeFromCall gates consent, reads the
 * transcript, asks the output cache (call_copilot_claim_extraction) before the extractor seam and records the attempt's
 * outcome (call_copilot_finish_extraction) before anything is planned. Proposals are always APPROVAL REQUIRED. The
 * extractor here is the scripted fixture seam: no model or provider is called. Every person, phone number and shop is
 * fictional; shops are deleted after.
 */

const PLAN_NOW = new Date("2099-11-20T12:00:00Z")
const fullOutput = () => baseFullOutput(SEGMENTS, "2099-12-04T09:00:00-08:00")
const BASE = Date.now() - 30 * 60 * 1000
const at = (s: number) => new Date(BASE + s * 1000).toISOString()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type World = { shop: Seeded; owner: SupabaseClient; providerCall: string; callId: string; revisionId: string | null }
let db: SupabaseClient
const shops: Seeded[] = []

const ev = (c: string, seq: number, kind: string, s: number, extra: Record<string, unknown> = {}) => ({
  providerCallId: c, providerEventId: `${c}-${seq}`, sequence: seq, occurredAt: at(s), kind, ...extra,
})
async function event(shopId: string, e: Record<string, unknown>) {
  const r = await recordCallCopilotEvent(db, { shopId, provider: "twilio", event: e })
  expect(["recorded", "duplicate"]).toContain(r.outcome)
}
const segmentAt = (w: World, s: FixtureSegment) => ({
  providerSegmentId: `${w.providerCall}-s${s.index}`, index: s.index, speaker: s.speaker, text: s.text, startedAt: at(5 + s.index * 5), endedAt: at(8 + s.index * 5),
})
async function addSegment(w: World, s: FixtureSegment) {
  const r = await recordTranscriptSegment(db, { shopId: w.shop.shopId, callId: w.callId, segment: segmentAt(w, s) })
  expect(r.outcome, `segment ${s.index}`).toBe("recorded")
}
async function seal(w: World): Promise<string> {
  const r = await sealEvidence(db, { shopId: w.shop.shopId, actorId: w.shop.ownerId, callId: w.callId, declaredFinal: false, expectedSegmentCount: null })
  if (r.outcome !== "sealed" && r.outcome !== "unchanged") throw new Error(`seal: ${JSON.stringify(r)}`)
  w.revisionId = r.evidenceRevisionId
  return r.evidenceRevisionId
}

/** A consented call with the fixture transcript. `seal: false` leaves it without an evidence revision. */
async function newWorld(opts: { seal?: boolean; segments?: FixtureSegment[] } = {}): Promise<World> {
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
  const w: World = { shop, owner, providerCall, callId, revisionId: null }
  for (const s of opts.segments ?? SEGMENTS) await addSegment(w, s)
  if (opts.seal !== false) await seal(w)
  return w
}

/** A segment that arrives after the evidence was sealed (consent is still active), so the sealed revision is no longer current. */
const LATE_SEGMENT: FixtureSegment = { index: 8, speaker: "operator", text: "Thanks again for calling Fictional Shine, talk soon." }
const declineConsent = (w: World) => event(w.shop.shopId, ev(w.providerCall, 6, "consent_declined", 70, { party: "caller", disclosureVersion: "d1", respondsToSequence: 3 }))

const prepare = (w: World, extractor: FixtureExtractor, actorId = w.shop.ownerId, shopId = w.shop.shopId, callId = w.callId): Promise<PrepareOutcome> =>
  prepareFromCall(db, { extractor }, { shopId, actorId, callId, now: PLAN_NOW })

/** Counts a shop's rows; a failed count fails the test rather than reading as zero. */
const count = async (table: string, shopId: string) => {
  const r = await db.from(table).select("*", { count: "exact", head: true }).eq("shop_id", shopId)
  expect(r.error, `count ${table}`).toBeNull()
  return r.count ?? 0
}
const attemptsOf = async (shopId: string) => ((await db.from("call_copilot_extraction_attempts").select("*").eq("shop_id", shopId).order("claimed_at")).data ?? []) as { id: string; requested_by: string; output_key: string; extractor_id: string; extractor_version: string; lease_expires_at: string; claimed_at: string }[]
const outcomesOf = async (shopId: string) => ((await db.from("call_copilot_extraction_outcomes").select("*").eq("shop_id", shopId).order("recorded_at")).data ?? []) as { attempt_id: string; status: string; failure_code: string | null; output: unknown; output_digest: string | null; output_key: string }[]
const runsOf = async (w: World) => ((await db.from("call_copilot_extraction_runs").select("*").eq("shop_id", w.shop.shopId).eq("call_id", w.callId).order("created_at")).data ?? []) as { id: string; status: string; failure_code: string | null; created_by?: string }[]
const proposalsOf = async (w: World) => ((await db.from("call_copilot_proposals").select("*").eq("shop_id", w.shop.shopId).eq("call_id", w.callId)).data ?? []) as {
  id: string; kind: string; route: string; initial_mode: string; pending_action_id: string | null; staged_payload: Record<string, unknown> | null
  fields: { name: string; citations: { segment_index: number; start: number; end: number }[] }[]
}[]
const crmEffects = async (shopId: string) => ({
  customers: await count("customers", shopId), vehicles: await count("vehicles", shopId), leads: await count("leads", shopId),
  quotes: await count("quotes", shopId), appointments: await count("appointments", shopId), interactions: await count("interactions", shopId),
  decisions: await count("control_execution_decisions", shopId),
})
const NO_EFFECTS = { customers: 0, vehicles: 0, leads: 0, quotes: 0, appointments: 0, interactions: 0, decisions: 0 }

/** Direct claim, as the trusted server code makes it (fixture identity, so it shares the output identity of `prepare`). */
const claim = (w: World, over: Record<string, unknown> = {}) => db.rpc("call_copilot_claim_extraction", {
  p_shop: w.shop.shopId, p_actor: w.shop.ownerId, p_call: w.callId, p_revision: w.revisionId,
  p_extractor_id: "fixture", p_extractor_version: "1", p_schema_version: EXTRACTION_SCHEMA_VERSION, p_lease_seconds: 90, ...over,
})
const finish = (w: World, attemptId: string, over: Record<string, unknown> = {}) => db.rpc("call_copilot_finish_extraction", {
  p_shop: w.shop.shopId, p_actor: w.shop.ownerId, p_attempt: attemptId, p_status: "completed", p_failure_code: null, p_output: { proposals: [] }, ...over,
})
async function manager(w: World, caps: string[] = ["crm.read"]): Promise<Seeded> {
  const m = await transient(() => seedShop(db, { password: PW }))
  shops.push(m)
  const r = await db.from("shop_memberships").upsert({ shop_id: w.shop.shopId, user_id: m.ownerId, role: "manager", capabilities: caps, active: true, display_name: "Manager" }, { onConflict: "shop_id,user_id" })
  expect(r.error).toBeNull()
  return m
}
const deactivate = async (w: World, userId: string) =>
  expect((await db.from("shop_memberships").update({ active: false }).eq("shop_id", w.shop.shopId).eq("user_id", userId)).error).toBeNull()

describe.skipIf(!INTEGRATION_WITH_SESSION)("Call Copilot Prepare proposals (completion orchestration), real Postgres", () => {
  beforeAll(() => { db = resilientService() })
  afterAll(async () => { for (const s of shops) await cleanup(db, s).catch(() => undefined) })

  // -------------------------------------------------------------------------------------------
  describe("the server resolves the evidence; proposals are approval-first and cite the call", () => {
    it("resolves only the call's latest sealed, current revision", async () => {
      const w = await newWorld({ seal: false })
      const resolve = (callId: string, actor = w.shop.ownerId) => db.rpc("call_copilot_current_evidence", { p_shop: w.shop.shopId, p_actor: actor, p_call: callId })
      expect((await resolve(crypto.randomUUID())).data).toEqual({ outcome: "unknown_call" })
      expect((await resolve(w.callId)).data).toEqual({ outcome: "no_evidence" })
      const rev = await seal(w)
      expect((await resolve(w.callId)).data).toEqual({ outcome: "current", evidence_revision_id: rev, revision: 1 })
      await addSegment(w, LATE_SEGMENT)
      expect((await resolve(w.callId)).data).toEqual({ outcome: "not_current", reason: "evidence_changed", revision: 1 })
      // someone with no membership in this shop learns nothing about its calls
      const outsider = await transient(() => seedShop(db, { password: PW }))
      shops.push(outsider)
      expect((await resolve(w.callId, outsider.ownerId)).error?.code).toBe("42501")
    })

    it("prepares APPROVAL REQUIRED, cited proposals from exactly that revision, keeps the partial label and changes no CRM data", async () => {
      const w = await newWorld()
      const ex = new FixtureExtractor(() => fullOutput())
      const out = await prepare(w, ex)
      expect(out).toMatchObject({ status: "recorded", reused: false, coverage: { status: "partial" } })
      expect(ex.calls).toBe(1)
      // the seam got the gated transcript of THIS revision as data, with its partial coverage label
      expect(ex.lastInput!.coverage.status).toBe("partial")
      expect(ex.lastInput!.segments.map((s) => s.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
      const props = await proposalsOf(w)
      expect(props.length).toBeGreaterThan(0)
      expect(props.every((p) => p.initial_mode === "approval_required")).toBe(true)
      expect(props.every((p) => p.fields.every((f) => f.citations.length > 0 && f.citations.every((c) => Number.isInteger(c.segment_index))))).toBe(true)
      // no lead identity was passed or inferred: nothing names an existing lead
      expect(props.some((p) => p.staged_payload !== null && "lead_id" in p.staged_payload)).toBe(false)
      const pending = props.filter((p) => p.route === "pending_action").map((p) => p.pending_action_id!)
      expect(pending.length).toBeGreaterThan(0)
      const actions = (await db.from("pending_actions").select("status,decided_at").in("id", pending)).data!
      expect(actions.every((a) => a.status === "pending" && a.decided_at === null)).toBe(true)
      expect(await crmEffects(w.shop.shopId)).toEqual(NO_EFFECTS)
      // one attempt with one verified, completed outcome for this output identity
      const [attempt] = await attemptsOf(w.shop.shopId)
      expect(attempt).toMatchObject({ requested_by: w.shop.ownerId, extractor_id: "fixture", extractor_version: "1" })
      const outcomes = await outcomesOf(w.shop.shopId)
      expect(outcomes).toHaveLength(1)
      expect(outcomes[0]).toMatchObject({ attempt_id: attempt!.id, status: "completed", failure_code: null, output_key: attempt!.output_key })
      expect(outcomes[0]!.output_digest).toMatch(/^[0-9a-f]{64}$/)
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("replay and the output cache", () => {
    it("the same request replays the same run from the stored output; the transcript is not sent again", async () => {
      const w = await newWorld()
      const first = await prepare(w, new FixtureExtractor(() => fullOutput()))
      expect(first.status).toBe("recorded")
      const again = new FixtureExtractor(() => { throw new Error("must not be called") })
      const second = await prepare(w, again)
      expect(second).toMatchObject({ status: "replayed", reused: true })
      expect(again.calls).toBe(0)
      if (first.status === "recorded" && second.status === "replayed") {
        expect(second.runId).toBe(first.runId)
        expect([...second.proposalIds].sort()).toEqual([...first.proposalIds].sort())
      }
      expect(await attemptsOf(w.shop.shopId)).toHaveLength(1)
      expect((await runsOf(w)).length).toBe(1)
    })

    it("the cache is keyed to the evidence and extractor, not the member or the CRM: a new CRM state reuses it as a new run", async () => {
      const w = await newWorld()
      expect((await prepare(w, new FixtureExtractor(() => fullOutput()))).status).toBe("recorded")
      // the customer now exists: the plan differs (a new run, new proposals), but the reading of the call is reused
      expect((await db.from("customers").insert({ shop_id: w.shop.shopId, name: "Jordan Rivera", phone: "+1 555 014 2988", email: null })).error).toBeNull()
      const again = new FixtureExtractor(() => fullOutput())
      expect(await prepare(w, again)).toMatchObject({ status: "recorded", reused: true })
      expect(again.calls).toBe(0)
      expect(await attemptsOf(w.shop.shopId)).toHaveLength(1)
      expect((await runsOf(w)).length).toBe(2)
      // a different extractor version is a different identity: it is claimed and called once
      const v2 = new FixtureExtractor(() => fullOutput(), { version: "2" })
      expect(await prepare(w, v2)).toMatchObject({ status: "recorded", reused: false })
      expect(v2.calls).toBe(1)
      expect(await attemptsOf(w.shop.shopId)).toHaveLength(2)
    })

    it("new evidence is a new identity: after a re-seal the call is read once more, never from the old output", async () => {
      const w = await newWorld()
      expect((await prepare(w, new FixtureExtractor(() => fullOutput()))).status).toBe("recorded")
      await addSegment(w, LATE_SEGMENT)
      const stale = new FixtureExtractor(() => fullOutput())
      expect(await prepare(w, stale)).toEqual({ status: "stale", reason: "evidence_changed" })
      expect(stale.calls).toBe(0)
      await seal(w)
      const fresh = new FixtureExtractor(() => fullOutput())
      expect(await prepare(w, fresh)).toMatchObject({ status: "recorded", reused: false })
      expect(fresh.calls).toBe(1)
      expect(fresh.lastInput!.segments).toHaveLength(9)
      const keys = new Set((await attemptsOf(w.shop.shopId)).map((a) => a.output_key))
      expect(keys.size).toBe(2)
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("concurrency", () => {
    it("concurrent prepares call the extractor ONCE: one attempt, one outcome, one run, one set of proposals", async () => {
      const w = await newWorld()
      const extractors = Array.from({ length: 6 }, () => new FixtureExtractor(async () => { await sleep(400); return fullOutput() }))
      const results = await Promise.all(extractors.map((ex) => prepare(w, ex)))
      expect(results.filter((r) => r.status === "recorded")).toHaveLength(1)
      expect(results.every((r) => ["recorded", "replayed", "in_progress"].includes(r.status))).toBe(true)
      expect(extractors.reduce((n, ex) => n + ex.calls, 0)).toBe(1)
      expect(await attemptsOf(w.shop.shopId)).toHaveLength(1)
      expect((await outcomesOf(w.shop.shopId)).map((o) => o.status)).toEqual(["completed"])
      expect((await runsOf(w)).length).toBe(1)
      const props = await proposalsOf(w)
      expect(new Set(props.map((p) => p.id)).size).toBe(props.length)
      expect(await count("pending_actions", w.shop.shopId)).toBe(props.filter((p) => p.route === "pending_action").length)
    })

    it("concurrent claims hand out exactly one attempt; the rest see it in progress", async () => {
      const w = await newWorld()
      const replies = await Promise.all(Array.from({ length: 8 }, () => claim(w)))
      expect(replies.every((r) => r.error === null)).toBe(true)
      const outcomes = replies.map((r) => (r.data as { outcome: string }).outcome).sort()
      expect(outcomes).toEqual(["claimed", ...Array(7).fill("in_progress")])
      const ids = new Set(replies.map((r) => (r.data as { attempt_id: string }).attempt_id))
      expect(ids.size).toBe(1)
      expect(await attemptsOf(w.shop.shopId)).toHaveLength(1)
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("tenant isolation", () => {
    it("another shop's member can neither prepare, claim nor finish this shop's call, and learns nothing", async () => {
      const a = await newWorld()
      const b = await newWorld()
      const ex = new FixtureExtractor(() => fullOutput())
      // b's owner naming a's call under b's own shop: the call does not exist there
      expect(await prepare(a, ex, b.shop.ownerId, b.shop.shopId, a.callId)).toEqual({ status: "unknown_call" })
      // b's owner forging a's shop: not a member
      expect(await prepare(a, ex, b.shop.ownerId, a.shop.shopId, a.callId)).toEqual({ status: "unauthorized" })
      expect(ex.calls).toBe(0)
      // direct claims across tenants are refused before anything is stored
      const crossCall = await db.rpc("call_copilot_claim_extraction", {
        p_shop: b.shop.shopId, p_actor: b.shop.ownerId, p_call: a.callId, p_revision: a.revisionId,
        p_extractor_id: "fixture", p_extractor_version: "1", p_schema_version: EXTRACTION_SCHEMA_VERSION, p_lease_seconds: 90,
      })
      expect(["CC403", "PT409"]).toContain(crossCall.error?.code)
      const crossRevision = await claim(b, { p_revision: a.revisionId })
      expect(crossRevision.error?.code).toBe("PT409")
      expect((await claim(a, { p_actor: b.shop.ownerId })).error?.code).toBe("42501")
      expect(await attemptsOf(a.shop.shopId)).toHaveLength(0)
      expect(await attemptsOf(b.shop.shopId)).toHaveLength(0)
      // a's attempt cannot be finished from b, nor by b's member naming a's shop
      const mine = await claim(a)
      const attemptId = (mine.data as { attempt_id: string }).attempt_id
      expect((await finish(b, attemptId)).error?.code).toBe("42501")
      expect((await finish(a, attemptId, { p_actor: b.shop.ownerId })).error?.code).toBe("42501")
      expect(await outcomesOf(a.shop.shopId)).toHaveLength(0)
    })

    it("the same words in two shops are two identities: no shop ever reuses another shop's reading", async () => {
      const a = await newWorld()
      const b = await newWorld()
      const exA = new FixtureExtractor(() => fullOutput())
      const exB = new FixtureExtractor(() => fullOutput())
      expect(await prepare(a, exA)).toMatchObject({ status: "recorded", reused: false })
      expect(await prepare(b, exB)).toMatchObject({ status: "recorded", reused: false })
      expect(exA.calls + exB.calls).toBe(2)
      const [ka] = (await attemptsOf(a.shop.shopId)).map((x) => x.output_key)
      const [kb] = (await attemptsOf(b.shop.shopId)).map((x) => x.output_key)
      expect(ka).not.toBe(kb)
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("revocation", () => {
    it("a member who lost access prepares nothing; nothing is claimed or sent", async () => {
      const w = await newWorld()
      const m = await manager(w)
      await deactivate(w, m.ownerId)
      const ex = new FixtureExtractor(() => fullOutput())
      expect(await prepare(w, ex, m.ownerId)).toEqual({ status: "unauthorized" })
      expect(ex.calls).toBe(0)
      expect(await attemptsOf(w.shop.shopId)).toHaveLength(0)
    })

    it("access revoked while the call is being read: the reading is kept, but nothing is proposed for that member", async () => {
      const w = await newWorld()
      const m = await manager(w)
      const ex = new FixtureExtractor(async () => { await deactivate(w, m.ownerId); return fullOutput() })
      expect(await prepare(w, ex, m.ownerId)).toEqual({ status: "unauthorized" })
      expect(ex.calls).toBe(1)
      expect(await proposalsOf(w)).toHaveLength(0)
      expect(await count("pending_actions", w.shop.shopId)).toBe(0)
      expect((await outcomesOf(w.shop.shopId)).map((o) => o.status)).toEqual(["completed"])
      // the stored reading is actor-independent: the owner's request reuses it and the transcript is not sent again
      const owner = new FixtureExtractor(() => fullOutput())
      expect(await prepare(w, owner)).toMatchObject({ status: "recorded", reused: true })
      expect(owner.calls).toBe(0)
      expect(await crmEffects(w.shop.shopId)).toEqual(NO_EFFECTS)
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("stale evidence and consent withdrawal", () => {
    it("evidence that changes while the call is being read is never planned from", async () => {
      const w = await newWorld()
      const ex = new FixtureExtractor(async () => { await addSegment(w, LATE_SEGMENT); return fullOutput() })
      expect(await prepare(w, ex)).toEqual({ status: "stale", reason: "evidence_changed" })
      expect(ex.calls).toBe(1)
      expect(await proposalsOf(w)).toHaveLength(0)
      expect(await count("pending_actions", w.shop.shopId)).toBe(0)
      // a direct claim for the old revision is refused as stale
      expect((await claim(w)).error?.code).toBe("PT409")
    })

    it("withdrawn consent stops the next preparation before any transcript is read or sent", async () => {
      const w = await newWorld()
      await declineConsent(w)
      const ex = new FixtureExtractor(() => fullOutput())
      const out = await prepare(w, ex)
      expect(out.status).toBe("denied")
      expect(ex.calls).toBe(0)
      expect(await attemptsOf(w.shop.shopId)).toHaveLength(0)
      expect((await claim(w)).error?.code).toBe("CC403")
      expect(await attemptsOf(w.shop.shopId)).toHaveLength(0)
    })

    it("consent withdrawn while the call is being read: nothing is proposed or staged", async () => {
      const w = await newWorld()
      const ex = new FixtureExtractor(async () => { await declineConsent(w); return fullOutput() })
      expect((await prepare(w, ex)).status).toBe("denied")
      expect(ex.calls).toBe(1)
      expect(await proposalsOf(w)).toHaveLength(0)
      expect(await count("pending_actions", w.shop.shopId)).toBe(0)
      // and the stored reading can never be used: the gate refuses before the cache is asked
      const later = new FixtureExtractor(() => fullOutput())
      expect((await prepare(w, later)).status).toBe("denied")
      expect(later.calls).toBe(0)
      expect(await crmEffects(w.shop.shopId)).toEqual(NO_EFFECTS)
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("unknown outcomes and bounded attempts", () => {
    it("an unknown provider outcome is stored as terminal and never retried", async () => {
      const w = await newWorld()
      const ex = new FixtureExtractor(() => ({ ok: false, kind: "unknown_outcome", code: "provider_timeout" }))
      expect(await prepare(w, ex)).toMatchObject({ status: "extraction_failed", kind: "unknown_outcome", code: "provider_timeout" })
      expect((await outcomesOf(w.shop.shopId)).map((o) => [o.status, o.failure_code])).toEqual([["unknown_outcome", "provider_timeout"]])
      const again = new FixtureExtractor(() => fullOutput())
      expect(await prepare(w, again)).toMatchObject({ status: "extraction_failed", kind: "unknown_outcome" })
      expect(again.calls).toBe(0)
      expect(await attemptsOf(w.shop.shopId)).toHaveLength(1)
      expect(await proposalsOf(w)).toHaveLength(0)
      expect(await count("pending_actions", w.shop.shopId)).toBe(0)
      // the claim itself refuses a retry for this identity, too
      expect((await claim(w)).data).toMatchObject({ outcome: "unknown", failure_code: "provider_timeout" })
    })

    it("a lease that runs out becomes an unknown outcome, never a second attempt; a late result does not override it", { timeout: 120_000 }, async () => {
      const w = await newWorld()
      const first = await claim(w, { p_lease_seconds: 30 })
      expect(first.data).toMatchObject({ outcome: "claimed" })
      const attemptId = (first.data as { attempt_id: string }).attempt_id
      expect((await claim(w)).data).toMatchObject({ outcome: "in_progress", attempt_id: attemptId })
      await sleep(31_000)
      const ex = new FixtureExtractor(() => fullOutput())
      expect(await prepare(w, ex)).toMatchObject({ status: "extraction_failed", kind: "unknown_outcome", code: "lease_expired" })
      expect(ex.calls).toBe(0)
      // the original holder finishing late gets the stored outcome back; its output is not stored or planned
      const late = await finish(w, attemptId, { p_output: fullOutput() })
      expect(late.data).toMatchObject({ outcome: "already_recorded", status: "unknown_outcome", failure_code: "lease_expired", output: null })
      expect(await attemptsOf(w.shop.shopId)).toHaveLength(1)
      expect(await proposalsOf(w)).toHaveLength(0)
    })

    it("after three known failures the identity is exhausted and nothing tries again", async () => {
      const w = await newWorld()
      const busy = () => new FixtureExtractor(() => ({ ok: false, kind: "failed_before_effect", code: "provider_busy" }))
      const tried = [busy(), busy(), busy()]
      for (const ex of tried) expect(await prepare(w, ex)).toMatchObject({ status: "extraction_failed", kind: "failed_before_effect", code: "provider_busy" })
      const fourth = busy()
      expect(await prepare(w, fourth)).toEqual({ status: "attempts_exhausted" })
      expect(tried.reduce((n, ex) => n + ex.calls, 0) + fourth.calls).toBe(3)
      expect((await outcomesOf(w.shop.shopId)).map((o) => o.status)).toEqual(["failed_before_effect", "failed_before_effect", "failed_before_effect"])
      expect((await claim(w)).data).toMatchObject({ outcome: "exhausted", attempts: 3 })
      expect(await proposalsOf(w)).toHaveLength(0)
    })
  })

  // -------------------------------------------------------------------------------------------
  describe("integrity and access", () => {
    it("the first outcome wins and every write is validated", async () => {
      const w = await newWorld()
      const attemptId = ((await claim(w)).data as { attempt_id: string }).attempt_id
      for (const bad of [
        { p_status: "completed", p_output: null },
        { p_status: "completed", p_output: { notProposals: [] } },
        { p_status: "completed", p_output: { proposals: [] }, p_failure_code: "provider_busy" },
        { p_status: "unknown_outcome", p_output: { proposals: [] }, p_failure_code: "provider_timeout" },
        { p_status: "failed_before_effect", p_output: null, p_failure_code: "Not A Code" },
        { p_status: "approved", p_output: null, p_failure_code: "x_y_z" },
      ]) expect((await finish(w, attemptId, bad)).error?.code, JSON.stringify(bad)).toBe("22023")
      const recorded = await finish(w, attemptId, { p_output: { proposals: [] } })
      expect(recorded.data).toMatchObject({ outcome: "recorded", status: "completed", output: { proposals: [] } })
      const second = await finish(w, attemptId, { p_status: "unknown_outcome", p_output: null, p_failure_code: "provider_timeout" })
      expect(second.data).toMatchObject({ outcome: "already_recorded", status: "completed", failure_code: null, output: { proposals: [] } })
      // the stored output now IS the cache for this identity
      expect((await claim(w)).data).toMatchObject({ outcome: "cached", attempt_id: attemptId, output: { proposals: [] } })
      // invalid claims are refused before anything is stored
      for (const bad of [{ p_lease_seconds: 29 }, { p_lease_seconds: 301 }, { p_extractor_id: "Bad Id" }, { p_extractor_version: "has space" }, { p_schema_version: 0 }]) {
        expect((await claim(w, bad)).error?.code, JSON.stringify(bad)).toBe("22023")
      }
    })

    it("the cache tables are append-only and written only through the functions, even by the service role", async () => {
      const w = await newWorld()
      expect((await prepare(w, new FixtureExtractor(() => fullOutput()))).status).toBe("recorded")
      const [attempt] = await attemptsOf(w.shop.shopId)
      expect((await db.from("call_copilot_extraction_outcomes").update({ output: { proposals: [] } }).eq("attempt_id", attempt!.id)).error).not.toBeNull()
      expect((await db.from("call_copilot_extraction_outcomes").delete().eq("attempt_id", attempt!.id)).error).not.toBeNull()
      expect((await db.from("call_copilot_extraction_attempts").update({ lease_expires_at: new Date().toISOString() }).eq("id", attempt!.id)).error).not.toBeNull()
      expect((await db.from("call_copilot_extraction_outcomes").insert({ attempt_id: crypto.randomUUID(), shop_id: w.shop.shopId, call_id: w.callId, output_key: "0".repeat(64), status: "unknown_outcome", failure_code: "forged" })).error).not.toBeNull()
      expect((await outcomesOf(w.shop.shopId)).map((o) => o.status)).toEqual(["completed"])
    })

    it("no browser session (anonymous or signed-in owner) can resolve, claim, finish or read the cache", async () => {
      const w = await newWorld()
      const attemptId = ((await claim(w)).data as { attempt_id: string }).attempt_id
      for (const client of [anonClient(), w.owner]) {
        const calls = [
          client.rpc("call_copilot_current_evidence", { p_shop: w.shop.shopId, p_actor: w.shop.ownerId, p_call: w.callId }),
          client.rpc("call_copilot_claim_extraction", {
            p_shop: w.shop.shopId, p_actor: w.shop.ownerId, p_call: w.callId, p_revision: w.revisionId,
            p_extractor_id: "fixture", p_extractor_version: "1", p_schema_version: EXTRACTION_SCHEMA_VERSION, p_lease_seconds: 90,
          }),
          client.rpc("call_copilot_finish_extraction", { p_shop: w.shop.shopId, p_actor: w.shop.ownerId, p_attempt: attemptId, p_status: "completed", p_failure_code: null, p_output: { proposals: [] } }),
        ]
        for (const r of await Promise.all(calls)) {
          expect(r.error).not.toBeNull()
          expect(["42501", "PGRST202"]).toContain(r.error!.code)
        }
        for (const table of ["call_copilot_extraction_attempts", "call_copilot_extraction_outcomes"]) {
          const r = await client.from(table).select("*").eq("shop_id", w.shop.shopId)
          expect(r.error !== null || (r.data ?? []).length === 0, table).toBe(true)
        }
      }
      expect(await outcomesOf(w.shop.shopId)).toHaveLength(0)
    })
  })
})
