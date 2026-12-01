import { readFileSync } from "node:fs"

import type { SupabaseClient } from "@supabase/supabase-js"
import { describe, expect, it, vi } from "vitest"

import { runCommercialBillingWorker, type WorkerDeps } from "@/lib/commercial-billing-worker"
import { REVIEWED_SETTLEMENT_METER_MAPPING, settlementIdempotencyKey } from "@/lib/commercial-settlement"
import { PERIOD_CLOSE_FLAG, closeDueCommercialPeriods, isPeriodCloseEnabled } from "@/lib/commercial-settlement-close"
import type { SettlementRuntime } from "@/lib/commercial-settlement-service"

const SHOP = "11111111-1111-4111-8111-111111111111"
const SHOP2 = "11111111-1111-4111-8111-111111111112"
const PERIOD = "22222222-2222-4222-8222-222222222222"
const PERIOD2 = "22222222-2222-4222-8222-222222222223"
const SETTLEMENT = "33333333-3333-4333-8333-333333333333"
// A real Stripe period: second precision, not UTC-midnight aligned.
const W = { start: "2026-10-01T17:23:41+00:00", end: "2026-11-01T17:23:41+00:00" }
const AS_OF = "2026-11-01T17:35:00.123456+00:00"

const submitMeterEvent = vi.fn()
const runtime: SettlementRuntime = { ok: true, provider: { submitMeterEvent }, mapping: REVIEWED_SETTLEMENT_METER_MAPPING }

type Reply = { data?: unknown; error?: { code: string; message?: string } | null }
const lead = (n: number) => ({
  id: `fact-${n}`, catalog_version: "2026-11-03.v1", metric: "qualified_lead", quantity: "1", workflow_key: `wf-${n}`,
  wholesale_unit_cost_cents: null, wholesale_basis: null, recognized_at: "2026-10-10T10:00:00Z", recorded_at: "2026-10-10T10:00:01Z",
})
const evidence = (over: { facts?: unknown[]; users?: number; eligibility?: Record<string, unknown> } = {}) => ({
  as_of: AS_OF,
  usage: { as_of: AS_OF, facts: over.facts ?? [], corrections: [], prior_workflow_metrics: {} },
  membership: {
    coverage: { covered_from: "2026-09-01T00:00:00Z", basis: "shop_created", recorded_at: "2026-09-01T00:00:00Z" },
    events: Array.from({ length: over.users ?? 3 }, (_, i) => ({
      id: `m-${i}`, shop_seq: i + 1, user_id: `user-${i}`, kind: "snapshot", new_billable: true,
      effective_at: "2026-09-01T00:00:00Z", recorded_at: "2026-09-01T00:00:00Z",
    })),
  },
  evidence_digest: "a".repeat(64),
  eligibility: {
    window_closed: true, subscription_period: { verified: true, chain_complete: true }, account_state: "active", account_present: true,
    catalog_version: "2026-11-03.v1", plan_key: "founder-pilot", has_platform_customer: true, overlapping_settlement_id: null,
    existing_settlement_id: null, existing_document_digest: null, existing_evidence_digest: null, ...over.eligibility,
  },
})
const row = (shop = SHOP, period = PERIOD) => ({ shop_id: shop, period_id: period, window_start: W.start, window_end: W.end })

function db(over: Record<string, Reply | ((args: Record<string, unknown>) => Reply)> = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const defaults: Record<string, Reply> = {
    commercial_settlement_close_due: { data: [row()] },
    commercial_settlement_evidence: { data: evidence() },
    commercial_settlement_close_begin: { data: { action: "created", settlement_id: SETTLEMENT, lines: [] } },
    commercial_settlement_close_record: { data: { recorded: true } },
    commercial_settlement_close_overview: { data: { unsettled: 0, missed: 0, held: 0, gave_up: 0 } },
  }
  const rpc = vi.fn(async (name: string, args: Record<string, unknown> = {}) => {
    calls.push({ name, args })
    const reply = over[name] ?? defaults[name] ?? { error: { code: "XX000" } }
    const r = typeof reply === "function" ? reply(args) : reply
    return { data: r.data ?? null, error: r.error ?? null }
  })
  return { service: { rpc } as unknown as SupabaseClient, calls, named: (n: string) => calls.filter((c) => c.name === n).map((c) => c.args) }
}

describe("the period-close switch", () => {
  it("is off unless exactly `enabled`", () => {
    for (const v of [undefined, "", "true", "1", "ENABLED", "enabled!"]) expect(isPeriodCloseEnabled({ [PERIOD_CLOSE_FLAG]: v })).toBe(false)
    expect(isPeriodCloseEnabled({ [PERIOD_CLOSE_FLAG]: " enabled " })).toBe(true)
  })
})

describe("closeDueCommercialPeriods", () => {
  it("closes a real (unaligned) base-only period: exact window, no actor, the owner path's identity, nothing sent, no sandbox read", async () => {
    const d = db()
    const preflight = vi.fn(async () => true)
    const result = await closeDueCommercialPeriods(d.service, runtime, { preflight })
    expect(result).toMatchObject({ ok: true, report: { due: 1, closed: 1, blocked: 0, refused: 0, failed: 0 }, overview: { missed: 0 } })
    const [begin] = d.named("commercial_settlement_close_begin")
    expect(Object.keys(begin).some((k) => /actor|window/.test(k))).toBe(false)
    expect(begin).toMatchObject({
      p_shop: SHOP, p_period: PERIOD, p_as_of: AS_OF, p_deliveries: [],
      p_idempotency_key: settlementIdempotencyKey(SHOP, W.start, W.end),
    })
    expect(begin.p_document).toMatchObject({
      window_start: "2026-10-01T17:23:41.000Z", window_end: "2026-11-01T17:23:41.000Z",
      base_cents: 19_900, seat_cents: 0, usage_cents: 0, total_cents: 19_900,
    })
    expect(preflight).not.toHaveBeenCalled()
    expect(submitMeterEvent).not.toHaveBeenCalled()
    expect(d.named("commercial_settlement_close_record")).toEqual([])
  })

  it("plans usage through the one reviewed preview, only after the sandbox verifies; delivery stays with the dispatcher", async () => {
    const d = db({ commercial_settlement_evidence: { data: evidence({ facts: [lead(1), lead(2)] }) } })
    const result = await closeDueCommercialPeriods(d.service, runtime, { preflight: async () => true })
    expect(result).toMatchObject({ ok: true, report: { closed: 1 } })
    const [begin] = d.named("commercial_settlement_close_begin")
    expect(begin.p_document).toMatchObject({ usage_cents: 1_000, total_cents: 20_900 })
    expect(begin.p_deliveries).toMatchObject([{ component: "qualified_lead", event_value: "2", event_timestamp: "2026-11-01T17:23:40.000Z" }])
    expect(submitMeterEvent).not.toHaveBeenCalled()

    const notReady = db({ commercial_settlement_evidence: { data: evidence({ facts: [lead(1)] }) } })
    const held = await closeDueCommercialPeriods(notReady.service, runtime, { preflight: async () => false })
    expect(held).toMatchObject({ ok: true, report: { closed: 0, notReady: 1 } })
    expect(notReady.named("commercial_settlement_close_begin")).toEqual([])
    expect(notReady.named("commercial_settlement_close_record")).toEqual([]) // retried by the next run, not backed off
  })

  it.each([
    ["more users than the included seats in an unaligned period", evidence({ users: 4 }), "seat_proration_unavailable"],
    ["over the combined cap", evidence({ facts: Array.from({ length: 21 }, (_, i) => lead(i)) }), "usage_cap_exceeded"],
    ["an unverified period", evidence({ eligibility: { subscription_period: { verified: false, chain_complete: false } } }), "subscription_period_not_verified"],
    ["a sticky integrity block", evidence({ eligibility: { account_state: "reconciliation_required" } }), "account_requires_reconciliation"],
    ["an overlapping settlement", evidence({ eligibility: { overlapping_settlement_id: SETTLEMENT } }), "overlapping_settlement"],
  ])("never settles %s: records the exact finite block", async (_label, data, code) => {
    const d = db({ commercial_settlement_evidence: { data } })
    expect(await closeDueCommercialPeriods(d.service, runtime)).toMatchObject({ ok: true, report: { closed: 0, blocked: 1 } })
    expect(d.named("commercial_settlement_close_begin")).toEqual([])
    expect(d.named("commercial_settlement_close_record")).toEqual([{ p_shop: SHOP, p_period: PERIOD, p_outcome: "blocked", p_code: code }])
  })

  it.each([
    [{ code: "CB422", message: "Period close deadline has passed" }, "refused", "close_deadline_passed"],
    [{ code: "CB422", message: "Renewal is not confirmed" }, "refused", "renewal_not_confirmed"],
    [{ code: "CB422", message: "Period close is too early" }, "refused", "close_too_early"],
    [{ code: "CB422", message: "Membership coverage is incomplete (PRIVATE)" }, "refused", "not_settleable"],
    [{ code: "CB409", message: "Evidence changed since it was read" }, "refused", "settlement_conflict"],
    [{ code: "42501", message: "x" }, "failed", "begin_forbidden"],
    [{ code: "57014", message: "PRIVATE" }, "failed", "begin_failed"],
  ])("maps a database refusal %j to a finite code and never echoes it", async (error, outcome, code) => {
    const d = db({ commercial_settlement_close_begin: { error } })
    const result = await closeDueCommercialPeriods(d.service, runtime)
    expect(JSON.stringify(result)).not.toContain("PRIVATE")
    expect(d.named("commercial_settlement_close_record")).toEqual([{ p_shop: SHOP, p_period: PERIOD, p_outcome: outcome, p_code: code }])
  })

  it("a replay (an owner or another worker settled first) is not a new close; an unreadable answer is not a success", async () => {
    expect(
      await closeDueCommercialPeriods(db({ commercial_settlement_close_begin: { data: { action: "replay", settlement_id: SETTLEMENT } } }).service, runtime)
    ).toMatchObject({ ok: true, report: { closed: 0, alreadySettled: 1 } })
    expect(
      await closeDueCommercialPeriods(db({ commercial_settlement_close_begin: { data: { action: "??" } } }).service, runtime)
    ).toMatchObject({ ok: true, report: { closed: 0, failed: 1 } })
  })

  it("one tenant's failure never stops or leaks into another; each call carries only its own row's identity", async () => {
    const d = db({
      commercial_settlement_close_due: { data: [row(), row(SHOP2, PERIOD2)] },
      commercial_settlement_evidence: (args) => (args.p_shop === SHOP ? { error: { code: "XX000" } } : { data: evidence() }),
    })
    expect(await closeDueCommercialPeriods(d.service, runtime)).toMatchObject({ ok: true, report: { due: 2, closed: 1, failed: 1 } })
    expect(d.named("commercial_settlement_close_record")).toEqual([
      { p_shop: SHOP, p_period: PERIOD, p_outcome: "failed", p_code: "evidence_read_failed" },
    ])
    expect(d.named("commercial_settlement_close_begin").map((a) => [a.p_shop, a.p_period])).toEqual([[SHOP2, PERIOD2]])
  })

  it("unreadable worklist, missing runtime and lost gate all fail closed; unknown overview counts are null, never zero", async () => {
    expect(await closeDueCommercialPeriods(db({ commercial_settlement_close_due: { data: [{ shop_id: "x" }] } }).service, runtime))
      .toEqual({ ok: false, reason: "worklist_failed" })
    expect(await closeDueCommercialPeriods(db().service, { ok: false, reason: "billing_unconfigured" })).toEqual({ ok: false, reason: "runtime_unavailable" })
    const gated = db()
    expect(await closeDueCommercialPeriods(gated.service, runtime, { gate: async () => false })).toMatchObject({ ok: true, report: { closed: 0, stoppedEarly: true } })
    expect(gated.named("commercial_settlement_evidence")).toEqual([])
    expect(await closeDueCommercialPeriods(db({ commercial_settlement_close_overview: { error: { code: "XX000" } } }).service, runtime))
      .toMatchObject({ ok: true, overview: null })
    const unrecorded = db({ commercial_settlement_close_begin: { error: { code: "CB409" } }, commercial_settlement_close_record: { error: { code: "XX000" } } })
    expect(await closeDueCommercialPeriods(unrecorded.service, runtime)).toMatchObject({ ok: true, report: { refused: 1, recordFailed: 1 } })
  })
})

describe("the settlement_close worker task", () => {
  const worker = (over: Parameters<typeof db>[0] = {}, deps: Partial<WorkerDeps> = {}) => {
    const d = db({
      commercial_worker_lease_acquire: { data: { acquired: true, token: SETTLEMENT, generation: 1 } },
      commercial_worker_lease_renew: { data: { renewed: true } },
      commercial_worker_lease_release: { data: { released: true } },
      commercial_settlement_delivery_pending: { data: [] },
      commercial_settlement_delivery_unresolved: { data: [] },
      commercial_adjustment_application_pending: { data: [] },
      ...over,
    })
    const sandboxReady = vi.fn(async () => true)
    const run = runCommercialBillingWorker(d.service, {
      settlementRuntime: runtime,
      adjustmentRuntime: { ok: true, provider: { createPendingInvoiceItem: vi.fn() } },
      evidenceReader: { readObservedTotal: vi.fn() },
      sandboxReady,
      settlementClose: true,
      ...deps,
    })
    return { d, sandboxReady, run }
  }
  const close = (r: Awaited<ReturnType<typeof runCommercialBillingWorker>>) => r.tasks.find((t) => t.worker === "settlement_close")!

  it("is skipped quietly without the flag (no lease, no read, no settlement)", async () => {
    for (const settlementClose of [undefined, false]) {
      const { d, run } = worker({}, { settlementClose })
      const report = await run
      expect(close(report)).toEqual({ worker: "settlement_close", status: "skipped", reason: "not_configured" })
      expect(report.ok).toBe(true)
      expect(d.calls.some((c) => c.name.startsWith("commercial_settlement_close") || c.args.p_worker === "settlement_close")).toBe(false)
    }
  })

  it("runs before dispatch and verifies the sandbox once for both", async () => {
    const { d, sandboxReady, run } = worker({
      commercial_settlement_evidence: { data: evidence({ facts: [lead(1)] }) },
      commercial_settlement_delivery_pending: { data: [{ shop_id: SHOP, settlement_id: SETTLEMENT, line_id: PERIOD }] },
    })
    const report = await run
    expect(close(report)).toMatchObject({ status: "ran", outcome: "completed", counts: { closed: 1 } })
    expect(sandboxReady).toHaveBeenCalledTimes(1)
    const names = d.calls.map((c) => c.name)
    expect(names.indexOf("commercial_settlement_close_begin")).toBeLessThan(names.indexOf("commercial_settlement_delivery_pending"))
  })

  it("alerts when usage cannot be closed because the sandbox is not ready, and when every attempt failed", async () => {
    const notReady = await worker({ commercial_settlement_evidence: { data: evidence({ facts: [lead(1)] }) } }, { sandboxReady: async () => false }).run
    expect(notReady.ok).toBe(false)
    expect(close(notReady)).toMatchObject({ outcome: "sandbox_not_ready", counts: { closed: 0, notReady: 1 } })
    const failed = await worker({ commercial_settlement_evidence: { error: { code: "XX000" } } }).run
    expect(failed.ok).toBe(false)
    expect(close(failed)).toMatchObject({ outcome: "failed" })
  })

  it("is visibly partial (not an alert) for a blocked or missed period", async () => {
    const blocked = await worker({ commercial_settlement_evidence: { data: evidence({ users: 4 }) } }).run
    expect(blocked.ok).toBe(true)
    expect(close(blocked)).toMatchObject({ outcome: "partial", counts: { blocked: 1 } })
    const missed = await worker({
      commercial_settlement_close_due: { data: [] },
      commercial_settlement_close_overview: { data: { unsettled: 2, missed: 2, held: 1, gave_up: 0 } },
    }).run
    expect(close(missed)).toMatchObject({ outcome: "partial", counts: { due: 0, missed: 2, held: 1 } })
  })
})

describe("migration source locks", () => {
  const sql = readFileSync("supabase/migrations/20261130190000_commercial_settlement_close.sql", "utf8")
  const e1 = readFileSync("supabase/migrations/20261116140000_commercial_reconciliation.sql", "utf8")
  const fn = (text: string, head: string) => {
    const start = text.indexOf(head)
    expect(start, head).toBeGreaterThan(-1)
    return text.slice(start, text.indexOf("END $$;", start))
  }

  it("the settlement body is the reviewed E1 body: undoing the requester edits restores it byte for byte", () => {
    const requester = / {2}-- Exactly two requesters exist[\s\S]*?ELSIF[\s\S]*? {2}END IF;\n/
    const core = fn(sql, "CREATE FUNCTION public.commercial_settlement_begin_core(")
    expect(core).toMatch(requester)
    const restored = core
      .replace("CREATE FUNCTION public.commercial_settlement_begin_core(\n  p_requested_by_kind text,\n", "CREATE OR REPLACE FUNCTION public.commercial_settlement_begin(\n")
      .replace(
        requester,
        "  IF NOT public.commercial_billing_actor_is_owner(p_shop, p_actor) THEN\n    RAISE EXCEPTION 'Owner authority required' USING ERRCODE='42501';\n  END IF;\n"
      )
      .replace("requested_by, requested_by_kind, idempotency_key", "requested_by, idempotency_key")
      .replace("p_actor, p_requested_by_kind, p_idempotency_key", "p_actor, p_idempotency_key")
      .replace("'requested_by_kind', p_requested_by_kind, ", "")
    expect(restored).toBe(fn(e1, "CREATE OR REPLACE FUNCTION public.commercial_settlement_begin("))
  })

  it("the core and helpers are granted to nobody; nothing is granted to a browser role", () => {
    const grants = sql.slice(sql.indexOf("GRANT EXECUTE ON FUNCTION"))
    expect(grants).not.toMatch(/begin_core|close_bounds|renewal_confirmed|authenticated|anon/)
    expect(sql).not.toMatch(/GRANT[^;]*(anon|authenticated)/)
  })

  it("the system entry point accepts no actor and no window", () => {
    const signature = sql.slice(sql.indexOf("CREATE FUNCTION public.commercial_settlement_close_begin("))
    expect(signature.slice(0, signature.indexOf("RETURNS"))).not.toMatch(/actor|window|amount|customer/)
  })
})
