import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { createAdjustmentProvider } from "@/lib/commercial-adjustment-provider"
import { APPROVED_COMMERCIAL_CATALOG_VERSION } from "@/lib/approved-commercial-catalog"
import { FOUNDER_PILOT_PRICE } from "@/lib/commercial-billing"
import { runCommercialBillingWorker, type WorkerDeps } from "@/lib/commercial-billing-worker"
import { settlementIdempotencyKey } from "@/lib/commercial-settlement"
import { closeDueCommercialPeriods } from "@/lib/commercial-settlement-close"
import { createMeterEvidenceReader } from "@/lib/commercial-settlement-provider"
import { planDelivery, readAndBuild, readCommercialSettlement, settleCommercialPeriod } from "@/lib/commercial-settlement-service"
import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, serviceClient, type Seeded } from "./_db"
import { FakeStripeSandbox } from "../_fake-stripe-sandbox"
import {
  CONTRACT_MAPPING, DAY_S, FAKE_CONFIG, PW, iso, recognizeOutcomes, rows, runtimeFor, settleableShop, sql, transient, uniq, type Fixture,
} from "./_commercial-fixture"

const MIN = 60
const nowS = () => Math.floor(Date.now() / 1000)
/** A REAL-shaped Stripe period: 30 days, second precision, never UTC-midnight aligned, ended `agoS` seconds ago. */
const endedAgo = (agoS: number) => {
  let endS = nowS() - agoS
  if (endS % DAY_S === 0) endS -= 7
  return { startS: endS - 30 * DAY_S, endS }
}

let db: SupabaseClient
const seeded: Seeded[] = []
type Period = { startS: number; endS: number }
type Shop = Fixture & { w: Period; periodId: string }

async function evidence(f: Fixture, status: string, period: Period, startedS: number, atS: number, over: Record<string, unknown> = {}) {
  const r = await db.rpc("commercial_subscription_apply_evidence", {
    p_shop: f.shop.shopId, p_subscription: f.subscriptionId, p_customer: f.customerId, p_status: status,
    p_catalog_version: APPROVED_COMMERCIAL_CATALOG_VERSION, p_plan_key: "founder-pilot", p_lookup_key: FOUNDER_PILOT_PRICE.lookupKey,
    p_source: "reviewed_reconciliation", p_event_id: `evt_close_${uniq()}`, p_event_created_at: iso(atS), p_livemode: false,
    p_period_start: iso(period.startS), p_period_end: iso(period.endS), p_started_at: iso(startedS), ...over,
  })
  expect(r.error).toBeNull()
}

/** A shop whose period closed `agoS` ago and (by default) whose renewal Stripe already reported. */
async function closedShop(agoS: number, opts: { extraOperators?: number; renewed?: boolean; w?: Period } = {}): Promise<Shop> {
  const w = opts.w ?? endedAgo(agoS)
  const f = await settleableShop(db, seeded, w, { extraOperators: opts.extraOperators ?? 2 }) // owner + 2 = the three included seats
  if (opts.renewed !== false) await evidence(f, "active", { startS: w.endS, endS: w.endS + 30 * DAY_S }, w.startS, w.endS + 1)
  const p = await db.from("commercial_subscription_periods").select("id").eq("shop_id", f.shop.shopId).eq("period_start", iso(w.startS)).single()
  expect(p.error).toBeNull()
  return { ...f, w, periodId: p.data!.id as string }
}
const at = (s: Shop) => s.w.startS + 10 * DAY_S + 12 * 3600
const windowOf = (s: Shop) => ({ windowStart: iso(s.w.startS), windowEnd: iso(s.w.endS) })
const fakeNow = () => FakeStripeSandbox.provisioned(nowS())
const close = (s: Shop, fake = fakeNow(), options: Parameters<typeof closeDueCommercialPeriods>[2] = {}) =>
  closeDueCommercialPeriods(db, runtimeFor(fake), { shopId: s.shop.shopId, preflight: async () => true, ...options })
const settlements = (s: Shop) =>
  rows<{ id: string; requested_by: string | null; requested_by_kind: string; total_cents: number; usage_cents: number; seat_cents: number; window_start: string; window_end: string }>(
    db, "commercial_settlements", s.shop.shopId
  )
const attempts = (s: Shop) => rows<{ outcome: string; code: string }>(db, "commercial_settlement_close_attempts", s.shop.shopId, "attempted_at")
const due = async (s: Shop) => ((await db.rpc("commercial_settlement_close_due", { p_limit: 100, p_shop: s.shop.shopId })).data as { period_id: string }[]).map((r) => r.period_id)
const overview = async (s: Shop) => (await db.rpc("commercial_settlement_close_overview", { p_shop: s.shop.shopId })).data
const freeLeases = async () => expect((await sql(`UPDATE public.commercial_worker_leases SET holder_token=NULL, lease_until=NULL`)).ok).toBe(true)

async function beginArgs(s: Shop) {
  const read = await readAndBuild(db, { shopId: s.shop.shopId, ...windowOf(s) })
  if (!read.ok) throw new Error(JSON.stringify(read))
  const plan = planDelivery(s.shop.shopId, read.document, CONTRACT_MAPPING)
  if (plan.state !== "planned") throw new Error("not planned")
  return {
    p_shop: s.shop.shopId, p_period: s.periodId, p_catalog_version: APPROVED_COMMERCIAL_CATALOG_VERSION, p_plan_key: "founder-pilot",
    p_as_of: read.evidence.as_of, p_evidence_digest: read.evidence.evidence_digest, p_document: read.document, p_document_digest: read.documentDigest,
    p_mapping_version: CONTRACT_MAPPING.version, p_deliveries: plan.deliveries,
    p_idempotency_key: settlementIdempotencyKey(s.shop.shopId, iso(s.w.startS), iso(s.w.endS)),
  }
}

describe.skipIf(!INTEGRATION_WITH_SESSION)("automatic commercial period close", () => {
  beforeAll(async () => {
    db = serviceClient()
    await freeLeases()
  })
  afterAll(async () => {
    await freeLeases()
    for (const s of seeded) await cleanup(db, s).catch(() => undefined)
  }, 120_000)

  describe("a controlled account's real period", () => {
    it("settles and delivers in one worker run: exact window, cents, system actor, usage inside the renewal invoice", async () => {
      await freeLeases()
      const s = await closedShop(15 * MIN)
      await recognizeOutcomes(db, s.shop.shopId, "confirmed_appointment", 2, at(s))
      await recognizeOutcomes(db, s.shop.shopId, "standard_digital_outcome", 103, at(s)) // 100 included + 3 billed
      const fake = fakeNow()
      const deps: WorkerDeps = {
        settlementRuntime: runtimeFor(fake), adjustmentRuntime: { ok: true, provider: createAdjustmentProvider(FAKE_CONFIG, fake.request) },
        evidenceReader: createMeterEvidenceReader(FAKE_CONFIG, fake.request), sandboxReady: async () => true, settlementClose: true, shopId: s.shop.shopId,
      }
      const report = await runCommercialBillingWorker(db, deps)
      expect(report.tasks[0]).toMatchObject({ worker: "settlement_close", outcome: "completed", counts: { due: 1, closed: 1, unsettled: 0, missed: 0 } })
      expect(report.tasks[1]).toMatchObject({ worker: "settlement_dispatch", counts: { delivered: 2 } })

      const [only, ...more] = await settlements(s)
      expect(more).toEqual([])
      expect(only).toMatchObject({ requested_by: null, requested_by_kind: "system_period_close", usage_cents: 2_300, seat_cents: 0, total_cents: 22_200 })
      expect([Date.parse(only.window_start) / 1000, Date.parse(only.window_end) / 1000]).toEqual([s.w.startS, s.w.endS])
      const events = await rows<{ kind: string; actor_id: string | null; details: Record<string, unknown> }>(db, "commercial_settlement_events", s.shop.shopId, "shop_seq")
      expect(events[0]).toMatchObject({ kind: "settlement_created", actor_id: null, details: { requested_by_kind: "system_period_close" } })

      // Stripe's own arithmetic over the exact subscription period reproduces the settled total.
      const invoice = fake.finalizeInvoice({ customer: s.customerId, periodStart: s.w.startS, periodEnd: s.w.endS, finalizedAt: s.w.endS + 3600 })
      expect(invoice).toMatchObject({ totalCents: 22_200, lateUnbilledEventCount: 0 })

      // Repeated runs settle and send nothing more; the owner can read it as settled.
      await runCommercialBillingWorker(db, deps)
      await runCommercialBillingWorker(db, deps)
      expect(await settlements(s)).toHaveLength(1)
      expect(fake.events.size).toBe(2)
      expect(fake.duplicateMeterEventAttempts).toBe(0)
      const owner = await ownerSessionClient(s.shop.email, PW)
      expect(await readCommercialSettlement(owner, { shopId: s.shop.shopId, ...windowOf(s) })).toMatchObject({ status: "settled", delivery: "provider_accepted" })
      expect(fake.calls.some((c) => /refund|credit_notes|cancel|payment_intents/.test(c.path))).toBe(false)
    })

    it("without the flag the worker settles nothing, and an owner can still settle the same period afterwards", async () => {
      await freeLeases()
      const s = await closedShop(15 * MIN)
      const fake = fakeNow()
      const report = await runCommercialBillingWorker(db, {
        settlementRuntime: runtimeFor(fake), adjustmentRuntime: { ok: true, provider: createAdjustmentProvider(FAKE_CONFIG, fake.request) },
        evidenceReader: createMeterEvidenceReader(FAKE_CONFIG, fake.request), sandboxReady: async () => true, shopId: s.shop.shopId,
      })
      expect(report.tasks[0]).toEqual({ worker: "settlement_close", status: "skipped", reason: "not_configured" })
      expect(await settlements(s)).toEqual([])
      const owned = await settleCommercialPeriod(db, runtimeFor(fake), { shopId: s.shop.shopId, actorId: s.shop.ownerId, ...windowOf(s), deferDelivery: true })
      expect(owned).toMatchObject({ ok: true, action: "created" })
      expect((await settlements(s))[0]).toMatchObject({ requested_by: s.shop.ownerId, requested_by_kind: "owner" })
      expect(await due(s)).toEqual([])
    })
  })

  describe("replay and concurrency", () => {
    it("eight concurrent closes, racing the owner, make exactly one settlement", async () => {
      const s = await closedShop(15 * MIN)
      await recognizeOutcomes(db, s.shop.shopId, "qualified_lead", 1, at(s))
      const fake = fakeNow()
      const results = await Promise.all([
        ...Array.from({ length: 8 }, () => close(s, fake)),
        settleCommercialPeriod(db, runtimeFor(fake), { shopId: s.shop.shopId, actorId: s.shop.ownerId, ...windowOf(s), deferDelivery: true }),
      ])
      expect(results.every((r) => r.ok)).toBe(true)
      expect(await settlements(s)).toHaveLength(1)
      expect(await attempts(s)).toEqual([])
      const kinds = (await rows<{ kind: string }>(db, "commercial_settlement_events", s.shop.shopId, "shop_seq")).map((e) => e.kind)
      expect(kinds.filter((k) => k === "settlement_created")).toHaveLength(1)
    })

    it("an exact replay returns the original; a changed one conflicts", async () => {
      const s = await closedShop(15 * MIN)
      await recognizeOutcomes(db, s.shop.shopId, "qualified_lead", 1, at(s))
      const args = await beginArgs(s)
      const first = await db.rpc("commercial_settlement_close_begin", args)
      expect(first.data).toMatchObject({ action: "created" })
      expect((await db.rpc("commercial_settlement_close_begin", args)).data).toMatchObject({ action: "replay", settlement_id: (first.data as { settlement_id: string }).settlement_id })
      expect((await db.rpc("commercial_settlement_close_begin", { ...args, p_document_digest: "f".repeat(64) })).error?.code).toBe("CB409")
      expect(await settlements(s)).toHaveLength(1)
    })

    it("past the deadline, a settlement an owner already created replays instead of being refused or duplicated", async () => {
      const s = await closedShop(2 * 3600)
      await recognizeOutcomes(db, s.shop.shopId, "qualified_lead", 1, at(s))
      const owned = await settleCommercialPeriod(db, runtimeFor(fakeNow()), { shopId: s.shop.shopId, actorId: s.shop.ownerId, ...windowOf(s), deferDelivery: true })
      if (!owned.ok) throw new Error(JSON.stringify(owned))
      expect((await db.rpc("commercial_settlement_close_begin", await beginArgs(s))).data).toMatchObject({ action: "replay", settlement_id: owned.settlementId })
      expect(await settlements(s)).toHaveLength(1)
    })

    it("evidence recorded after it was read is refused, and the next attempt settles the new truth", async () => {
      const s = await closedShop(15 * MIN)
      const stale = await beginArgs(s)
      await recognizeOutcomes(db, s.shop.shopId, "confirmed_appointment", 1, at(s))
      // Re-reading at the stale instant still excludes the late fact, so the stale document may settle only as of that instant.
      const changed = { ...stale, p_as_of: new Date().toISOString() }
      expect((await db.rpc("commercial_settlement_close_begin", changed)).error?.code).toBe("CB409")
      expect(await close(s)).toMatchObject({ ok: true, report: { closed: 1 } })
      expect((await settlements(s))[0]).toMatchObject({ usage_cents: 1_000 })
    })
  })

  describe("the close window", () => {
    it("is not due, and is refused, before the evidence delay", async () => {
      const s = await closedShop(5 * MIN)
      expect(await due(s)).toEqual([])
      expect((await db.rpc("commercial_settlement_close_begin", await beginArgs(s))).error).toMatchObject({ code: "CB422", message: "Period close is too early" })
      expect(await settlements(s)).toEqual([])
    })

    it("past the deadline a period with usage is refused, recorded and reported as missed; it is never sent late", async () => {
      const s = await closedShop(2 * 3600)
      await recognizeOutcomes(db, s.shop.shopId, "qualified_lead", 1, at(s))
      const fake = fakeNow()
      expect(await close(s, fake)).toMatchObject({ ok: true, report: { closed: 0, refused: 1 }, overview: { unsettled: 1, missed: 1, held: 0 } })
      expect(await attempts(s)).toMatchObject([{ outcome: "refused", code: "close_deadline_passed" }])
      expect(await settlements(s)).toEqual([])
      expect(fake.events.size).toBe(0)
      expect(await due(s)).toEqual([]) // backs off for a day instead of every run
    })

    it("past the deadline a period that sends nothing still closes", async () => {
      const s = await closedShop(2 * 3600)
      expect(await close(s)).toMatchObject({ ok: true, report: { closed: 1 }, overview: { unsettled: 0, missed: 0 } })
      expect((await settlements(s))[0]).toMatchObject({ total_cents: 19_900, usage_cents: 0 })
    })
  })

  describe("Stripe owns the period: no confirmed renewal, no close", () => {
    const refused = async (s: Shop) => {
      expect(await due(s)).toEqual([])
      expect((await db.rpc("commercial_settlement_close_begin", await beginArgs(s))).error).toMatchObject({ code: "CB422", message: "Renewal is not confirmed" })
      expect(await settlements(s)).toEqual([])
      expect(await overview(s)).toMatchObject({ unsettled: 1, held: 1 })
    }
    it("when Stripe has not reported the next period", async () => refused(await closedShop(15 * MIN, { renewed: false })))

    it("when the subscription was canceled, even if a next period exists", async () => {
      const s = await closedShop(15 * MIN)
      await evidence(s, "canceled", { startS: s.w.endS, endS: s.w.endS + 30 * DAY_S }, s.w.startS, s.w.endS + 2)
      await refused(s)
    })

    it("when the account is under a sticky integrity block", async () => {
      const s = await closedShop(15 * MIN)
      await evidence(s, "active", { startS: s.w.endS, endS: s.w.endS + 30 * DAY_S }, s.w.startS, s.w.endS + 2, { p_lookup_key: "some_other_price", p_source: "signed_webhook" })
      expect(await due(s)).toEqual([])
      expect((await close(s))).toMatchObject({ ok: true, report: { due: 0, closed: 0 }, overview: { held: 1 } })
      expect(await settlements(s)).toEqual([])
    })

    it("a past-due renewal still settles the period that closed before it (the usage is owed)", async () => {
      const s = await closedShop(15 * MIN)
      await evidence(s, "past_due", { startS: s.w.endS, endS: s.w.endS + 30 * DAY_S }, s.w.startS, s.w.endS + 2)
      expect(await close(s)).toMatchObject({ ok: true, report: { closed: 1 } })
    })
  })

  describe("what cannot settle stays unsettled, with its reason", () => {
    it("a fourth operator in an unaligned period (partial-day rule undecided)", async () => {
      const s = await closedShop(15 * MIN, { extraOperators: 3 })
      expect(await close(s)).toMatchObject({ ok: true, report: { closed: 0, blocked: 1 } })
      expect(await attempts(s)).toMatchObject([{ outcome: "blocked", code: "seat_proration_unavailable" }])
    })

    it("usage over the one combined cap (no clamp, no partial charge)", async () => {
      const s = await closedShop(15 * MIN)
      await recognizeOutcomes(db, s.shop.shopId, "confirmed_appointment", 11, at(s)) // 11,000 > 10,000
      expect(await close(s)).toMatchObject({ ok: true, report: { closed: 0, blocked: 1 } })
      expect(await attempts(s)).toMatchObject([{ outcome: "blocked", code: "usage_cap_exceeded" }])
      expect(await settlements(s)).toEqual([])
    })

    it("usage is not closed while the sandbox is not verified, and is retried on the next run", async () => {
      const s = await closedShop(15 * MIN)
      await recognizeOutcomes(db, s.shop.shopId, "qualified_lead", 1, at(s))
      expect(await close(s, fakeNow(), { preflight: async () => false })).toMatchObject({ ok: true, report: { closed: 0, notReady: 1 } })
      expect(await attempts(s)).toEqual([])
      expect(await close(s)).toMatchObject({ ok: true, report: { closed: 1 } })
    })

    it("a period that can never settle does not starve a newer one (never-attempted first, then least recent)", async () => {
      const stuck = await closedShop(30 * MIN, { extraOperators: 3 })
      const fresh = await closedShop(15 * MIN)
      await close(stuck)
      const backdate = await sql(`
        ALTER TABLE public.commercial_settlement_close_attempts DISABLE TRIGGER commercial_settlement_close_attempts_append_only;
        UPDATE public.commercial_settlement_close_attempts SET attempted_at = clock_timestamp() - interval '6 minutes' WHERE shop_id='${stuck.shop.shopId}';
        ALTER TABLE public.commercial_settlement_close_attempts ENABLE TRIGGER commercial_settlement_close_attempts_append_only;`)
      expect(backdate.ok, backdate.message).toBe(true)
      const list = (await db.rpc("commercial_settlement_close_due", { p_limit: 100, p_shop: null })).data as { shop_id: string }[]
      const index = (id: string) => list.findIndex((r) => r.shop_id === id)
      expect(index(stuck.shop.shopId)).toBeGreaterThan(index(fresh.shop.shopId))
      expect(index(fresh.shop.shopId)).toBeGreaterThanOrEqual(0)
    })
  })

  it("a period that can still send usage comes before late ones that no longer can", async () => {
    const late = await closedShop(3 * 3600)
    const open = await closedShop(15 * MIN)
    const list = (await db.rpc("commercial_settlement_close_due", { p_limit: 100, p_shop: null })).data as { shop_id: string }[]
    const index = (s: Shop) => list.findIndex((r) => r.shop_id === s.shop.shopId)
    expect(index(open)).toBeGreaterThanOrEqual(0)
    expect(index(late)).toBeGreaterThan(index(open))
  })

  describe("authority, isolation and immutability", () => {
    it("two shops with the SAME window: one shop's request can never settle the other's period", async () => {
      const a = await closedShop(15 * MIN)
      const b = await closedShop(15 * MIN, { w: a.w })
      const args = await beginArgs(a)
      const crossed = await db.rpc("commercial_settlement_close_begin", { ...args, p_shop: b.shop.shopId, p_period: b.periodId })
      expect(crossed.error?.code).toBe("CB409")
      expect([...(await settlements(a)), ...(await settlements(b))]).toEqual([])
    })

    it("the period must belong to the named shop and the document must be about that period", async () => {
      const a = await closedShop(15 * MIN)
      const b = await closedShop(16 * MIN)
      const args = await beginArgs(a)
      expect((await db.rpc("commercial_settlement_close_begin", { ...args, p_shop: b.shop.shopId })).error?.code).toBe("22023")
      expect((await db.rpc("commercial_settlement_close_begin", { ...args, p_shop: b.shop.shopId, p_period: b.periodId })).error?.code).toBe("22023")
      expect((await db.rpc("commercial_settlement_close_begin", { ...args, p_document: { ...args.p_document, window_end: "nonsense" } })).error?.code).toBe("22023")
      expect((await db.rpc("commercial_settlement_close_record", { p_shop: b.shop.shopId, p_period: a.periodId, p_outcome: "blocked", p_code: "usage_cap_exceeded" })).error?.code).toBe("22023")
      expect([...(await settlements(a)), ...(await settlements(b))]).toEqual([])
      // Scoped to A, the sweep never touches B.
      await close(a)
      expect(await settlements(a)).toHaveLength(1)
      expect(await settlements(b)).toEqual([])
    })

    it("no browser role can reach any of it, and the service role cannot call the core or write the tables", async () => {
      const s = await closedShop(15 * MIN)
      const args = await beginArgs(s)
      const owner = await transient(() => ownerSessionClient(s.shop.email, PW))
      for (const client of [owner, anonClient()]) {
        for (const [fn, a] of [
          ["commercial_settlement_close_begin", args],
          ["commercial_settlement_close_due", {}],
          ["commercial_settlement_close_record", { p_shop: s.shop.shopId, p_period: s.periodId, p_outcome: "blocked", p_code: "usage_cap_exceeded" }],
          ["commercial_settlement_close_overview", {}],
        ] as const) expect((await client.rpc(fn, a)).error?.code, fn).toBe("42501")
        expect((await client.from("commercial_settlement_close_attempts").select("*")).error).not.toBeNull()
      }
      const { p_period: _period, ...rest } = args
      void _period
      const core = await db.rpc("commercial_settlement_begin_core", {
        ...rest, p_requested_by_kind: "system_period_close", p_actor: null, p_window_start: iso(s.w.startS), p_window_end: iso(s.w.endS),
      })
      expect(core.error?.code).toBe("42501")
      expect((await db.rpc("commercial_settlement_close_renewal_confirmed", { p_shop: s.shop.shopId, p_period: s.periodId })).error?.code).toBe("42501")
      expect((await db.from("commercial_settlement_close_attempts").insert({ shop_id: s.shop.shopId, period_id: s.periodId, outcome: "blocked", code: "usage_cap_exceeded" })).error).not.toBeNull()
      expect(await settlements(s)).toEqual([])
    })

    it("the owner path still requires a live owner: no actor, a stranger or a manager cannot borrow the system's authority", async () => {
      const s = await closedShop(15 * MIN)
      const { p_period: _period, ...rest } = await beginArgs(s)
      void _period
      const args = { ...rest, p_window_start: iso(s.w.startS), p_window_end: iso(s.w.endS) }
      for (const actor of [null, s.extra[0].ownerId, "00000000-0000-4000-8000-00000000dead"]) {
        expect((await db.rpc("commercial_settlement_begin", { ...args, p_actor: actor })).error?.code).toBe("42501")
      }
      expect(await settlements(s)).toEqual([])
    })

    it("attempts are finite, append-only and removed only with the shop; the requester kind cannot be forged", async () => {
      const s = await closedShop(15 * MIN, { extraOperators: 3 })
      await close(s)
      expect((await db.rpc("commercial_settlement_close_record", { p_shop: s.shop.shopId, p_period: s.periodId, p_outcome: "settled", p_code: "usage_cap_exceeded" })).error?.code).toBe("23514")
      expect((await db.rpc("commercial_settlement_close_record", { p_shop: s.shop.shopId, p_period: s.periodId, p_outcome: "failed", p_code: "Error: free text" })).error?.code).toBe("23514")
      for (const stmt of [
        `UPDATE public.commercial_settlement_close_attempts SET code='other_code' WHERE shop_id='${s.shop.shopId}'`,
        `DELETE FROM public.commercial_settlement_close_attempts WHERE shop_id='${s.shop.shopId}'`,
        `TRUNCATE public.commercial_settlement_close_attempts`,
      ]) expect((await sql(stmt)).ok, stmt).toBe(false)
      const ok = await closedShop(15 * MIN)
      await close(ok)
      for (const stmt of [
        `UPDATE public.commercial_settlements SET requested_by_kind='owner' WHERE shop_id='${ok.shop.shopId}'`,
        `UPDATE public.commercial_settlements SET requested_by='${ok.shop.ownerId}' WHERE shop_id='${ok.shop.shopId}'`,
      ]) expect((await sql(stmt)).ok, stmt).toBe(false)
      expect((await sql(`DELETE FROM public.shops WHERE id='${s.shop.shopId}'`)).ok).toBe(true)
      expect(await attempts(s)).toEqual([])
    })
  })
})
