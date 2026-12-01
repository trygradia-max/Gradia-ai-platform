import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod"

import {
  applyApprovedAdjustments,
  createRuntimeEvidenceReader,
  dispatchPendingSettlementDeliveries,
  reconcileUnknownDeliveries,
  resolveAdjustmentRuntime,
  type AdjustmentRuntime,
} from "@/lib/commercial-billing-operations"
import { REVIEWED_SETTLEMENT_METER_MAPPING } from "@/lib/commercial-settlement"
import { closeDueCommercialPeriods, isPeriodCloseEnabled } from "@/lib/commercial-settlement-close"
import { createSubscriptionPollReader, type SubscriptionPollReader } from "@/lib/commercial-subscription-poll"
import { runSubscriptionPollSweep } from "@/lib/commercial-subscription-poll-service"
import { resolveSettlementRuntime, type SettlementRuntime } from "@/lib/commercial-settlement-service"
import type { MeterEvidenceReader } from "@/lib/commercial-settlement-provider"
import { resolveCommercialStripeConfig } from "@/lib/stripe-commercial"
import { mappingMatchesSandboxContract } from "@/lib/stripe-sandbox-contract"
import { verifyStripeSandbox } from "@/lib/stripe-sandbox-verifier"

/**
 * The Commercial Billing worker (PR F2, extended in PR F3). Service-only: it is reached by the cron route (bearer CRON_SECRET)
 * and by nothing a browser can call. One bounded, leased sweep per task kind per invocation:
 *
 *   settlement_close     (default OFF, own flag) closed, verified, renewal-confirmed periods -> one immutable settlement each,
 *                        as the system actor; sends nothing. Runs first so dispatch can deliver in the same invocation
 *   settlement_dispatch  pending / in-flight settlement lines -> the SAME claim/record functions as settlement
 *   delivery_reconcile   `unknown` lines -> append-only provider evidence (NEVER resends)
 *   adjustment_apply     human-APPROVED adjustments (either sign) -> one pending invoice item each
 *   subscription_poll    (F3) due shops -> a GET-only provider read compared with the database, applied ONLY through the single
 *                        subscription writer (never marks active from ambiguous evidence, never clears a sticky integrity block,
 *                        never mutates the provider)
 *
 * Safety layering (each layer is independent):
 *   1. configuration: disabled unless explicitly enabled AND the PR C test-mode config is valid; a live key is refused;
 *   2. the dispatch task refuses to send unless the sandbox verifies against the contract (read-only) and the
 *      committed mapping equals that contract;
 *   3. the lease stops overlapping invocations from sweeping at once; every item is additionally claimed with a
 *      write-once token by the database, so even a lost lease cannot double-send;
 *   4. every sweep is bounded (item count and wall-clock budget) and stops BETWEEN items, never mid-call;
 *   5. every number sent comes from an immutable database row; tenant, period, customer and event never come from
 *      the request, the environment or a model. Reports carry counts and finite codes only: no ids, no payloads.
 * Only `settlement_close` creates a settlement. Nothing here creates an adjustment, review, refund, credit, cancellation or
 * subscription state.
 */

export type WorkerKind = "settlement_close" | "settlement_dispatch" | "delivery_reconcile" | "adjustment_apply" | "subscription_poll"
export const WORKER_KINDS: readonly WorkerKind[] = ["settlement_close", "settlement_dispatch", "delivery_reconcile", "adjustment_apply", "subscription_poll"]

export const WORKER_ENABLE_FLAG = "GRADIA_COMMERCIAL_BILLING_WORKER"

export const WORKER_LIMITS: Readonly<{
  maxCloses: number
  maxSettlements: number
  maxReconciliations: number
  maxAdjustments: number
  maxPolls: number
  budgetMs: number
  closeBudgetMs: number
  pollBudgetMs: number
  runBudgetMs: number
  leaseTtlSeconds: number
}> = {
  /** Periods closed per invocation (database work only, no provider mutation). */
  maxCloses: 10,
  /** Settlements swept per invocation (each carries up to six lines). */
  maxSettlements: 10,
  maxReconciliations: 25,
  maxAdjustments: 10,
  /** Subscription polls per invocation (each is at most two GET reads of one customer). The per-shop interval is the database's. */
  maxPolls: 10,
  /** No new item starts after this much wall clock; an in-flight item may finish (<= 6 x 15 s). */
  budgetMs: 120_000,
  /** Closing is database work and must leave time for the delivery that follows it. */
  closeBudgetMs: 45_000,
  /** The poll is a bounded read-only tail: it gets a shorter budget so the four tasks fit one invocation. */
  pollBudgetMs: 60_000,
  /** No task starts new work after this much wall clock for the whole invocation (route `maxDuration` is 300 s). */
  runBudgetMs: 240_000,
  leaseTtlSeconds: 300,
}

export type WorkerConfig =
  | { ok: true }
  | { ok: false; status: "disabled" }
  | { ok: false; status: "misconfigured"; reason: "billing_unconfigured" | "billing_misconfigured" | "mapping_contract_mismatch" }

/**
 * Disabled (not an error) unless `GRADIA_COMMERCIAL_BILLING_WORKER=enabled`. Enabled but with a missing / live-shaped /
 * non-loopback Stripe configuration, or a mapping that is not the exact sandbox contract, is `misconfigured` (an alert).
 */
export function resolveCommercialWorkerConfig(
  env: Record<string, string | undefined> = process.env,
  mapping = REVIEWED_SETTLEMENT_METER_MAPPING
): WorkerConfig {
  if (env[WORKER_ENABLE_FLAG]?.trim() !== "enabled") return { ok: false, status: "disabled" }
  const stripe = resolveCommercialStripeConfig(env)
  if (!stripe.ok) return { ok: false, status: "misconfigured", reason: stripe.reason }
  if (!mappingMatchesSandboxContract(mapping)) return { ok: false, status: "misconfigured", reason: "mapping_contract_mismatch" }
  return { ok: true }
}

// ---------- lease ----------

const acquireSchema = z.discriminatedUnion("acquired", [
  z.object({ acquired: z.literal(true), token: z.string().uuid(), generation: z.number().int() }),
  z.object({ acquired: z.literal(false), reason: z.string() }),
])
const renewSchema = z.object({ renewed: z.boolean() })
const releaseSchema = z.object({ released: z.boolean() })

export type LeaseOutcome = "completed" | "partial" | "failed" | "sandbox_not_ready" | "worker_misconfigured"

export type Lease = {
  /** True while this holder may keep working. Renews on each call; false once the lease was lost or the budget ended. */
  renew(): Promise<boolean>
  release(outcome: LeaseOutcome): Promise<void>
}

export async function acquireWorkerLease(
  service: SupabaseClient,
  worker: WorkerKind,
  ttlSeconds: number = WORKER_LIMITS.leaseTtlSeconds
): Promise<{ ok: true; lease: Lease } | { ok: false; reason: "lease_held" | "lease_unavailable" }> {
  const { data, error } = await service.rpc("commercial_worker_lease_acquire", { p_worker: worker, p_ttl_seconds: ttlSeconds })
  const parsed = acquireSchema.safeParse(data)
  if (error || !parsed.success) return { ok: false, reason: "lease_unavailable" }
  if (!parsed.data.acquired) return { ok: false, reason: "lease_held" }
  const token = parsed.data.token
  return {
    ok: true,
    lease: {
      async renew() {
        const renewed = await service.rpc("commercial_worker_lease_renew", { p_worker: worker, p_token: token, p_ttl_seconds: ttlSeconds })
        const result = renewSchema.safeParse(renewed.data)
        // An unreadable or failed renewal is a lost lease: stop rather than guess.
        return !renewed.error && result.success && result.data.renewed
      },
      async release(outcome) {
        const released = await service.rpc("commercial_worker_lease_release", { p_worker: worker, p_token: token, p_outcome: outcome })
        void releaseSchema.safeParse(released.data)
      },
    },
  }
}

// ---------- the run ----------

export type TaskReport =
  | { worker: WorkerKind; status: "ran"; outcome: LeaseOutcome; counts: Record<string, number>; stoppedEarly: boolean }
  | { worker: WorkerKind; status: "skipped"; reason: "lease_held" | "lease_unavailable" | "runtime_unavailable" | "not_configured" }

export type WorkerRunReport = {
  ok: boolean
  tasks: TaskReport[]
}

export type WorkerDeps = {
  settlementRuntime: SettlementRuntime
  adjustmentRuntime: AdjustmentRuntime
  evidenceReader: MeterEvidenceReader | null
  /**
   * GET-only provider reader for subscription polling (F3). `undefined` = the task is not configured for this run (skipped, not an
   * error: older callers and tests); `null` = configured but unavailable (a misconfiguration, like the other runtimes).
   */
  subscriptionPollReader?: SubscriptionPollReader | null
  /** Automatic period close. Absent or false = not configured (skipped quietly): nothing is settled by the system actor. */
  settlementClose?: boolean
  /** True only when the read-only sandbox verification passes. Called at most once per run, only when there is usage to send. */
  sandboxReady: () => Promise<boolean>
  /** Operator/test scoping to one workspace. Omitted in production: the sweep is tenant-blind and each item is shop-bound. */
  shopId?: string
  nowMs?: () => number
  limits?: Partial<typeof WORKER_LIMITS>
}

function createRuntimePollReader(env: Record<string, string | undefined>): SubscriptionPollReader | null {
  const config = resolveCommercialStripeConfig(env)
  return config.ok ? createSubscriptionPollReader(config.config) : null
}

export function resolveWorkerDeps(env: Record<string, string | undefined> = process.env): WorkerDeps {
  return {
    settlementRuntime: resolveSettlementRuntime(env),
    adjustmentRuntime: resolveAdjustmentRuntime(env),
    settlementClose: isPeriodCloseEnabled(env),
    evidenceReader: createRuntimeEvidenceReader(env),
    subscriptionPollReader: createRuntimePollReader(env),
    sandboxReady: async () => {
      const verification = await verifyStripeSandbox(env)
      return verification.status === "checked" && verification.ready
    },
  }
}

export async function runCommercialBillingWorker(service: SupabaseClient, deps: WorkerDeps): Promise<WorkerRunReport> {
  const limits = { ...WORKER_LIMITS, ...deps.limits }
  const now = deps.nowMs ?? Date.now
  const tasks: TaskReport[] = []
  let ok = true
  const runDeadline = now() + limits.runBudgetMs
  // One verification per run, shared by close and dispatch (a failed read is not retried within the run either).
  let sandbox: Promise<boolean> | null = null
  const sandboxReady = () => (sandbox ??= deps.sandboxReady())

  for (const worker of WORKER_KINDS) {
    if (
      (worker === "subscription_poll" && deps.subscriptionPollReader === undefined) ||
      (worker === "settlement_close" && deps.settlementClose !== true)
    ) {
      tasks.push({ worker, status: "skipped", reason: "not_configured" })
      continue
    }
    const taken = await acquireWorkerLease(service, worker, limits.leaseTtlSeconds)
    if (!taken.ok) {
      tasks.push({ worker, status: "skipped", reason: taken.reason })
      // A held lease is normal overlap; an unreadable lease store is not.
      if (taken.reason === "lease_unavailable") ok = false
      continue
    }
    const { lease } = taken
    const budget =
      worker === "subscription_poll" ? limits.pollBudgetMs : worker === "settlement_close" ? limits.closeBudgetMs : limits.budgetMs
    const deadline = Math.min(now() + budget, runDeadline)
    let stopped = false
    // Before every item: still within budget AND the lease is still ours (renewal also extends it).
    const gate = async () => {
      if (now() >= deadline || !(await lease.renew())) {
        stopped = true
        return false
      }
      return true
    }
    let outcome: LeaseOutcome = "completed"
    let counts: Record<string, number> = {}
    try {
      if (worker === "settlement_close") {
        const result = await closeDueCommercialPeriods(service, deps.settlementRuntime, {
          limit: limits.maxCloses,
          shopId: deps.shopId,
          gate,
          preflight: sandboxReady,
        })
        if (!result.ok) {
          if (result.reason === "runtime_unavailable") {
            await lease.release("worker_misconfigured")
            tasks.push({ worker, status: "skipped", reason: "runtime_unavailable" })
            ok = false
            continue
          }
          outcome = "failed"
        } else {
          const { stoppedEarly, ...rest } = result.report
          // Absent overview counts mean unknown, never zero.
          counts = { ...rest, ...(result.overview ?? {}) }
          if (stoppedEarly) stopped = true
          if (rest.notReady > 0) outcome = "sandbox_not_ready"
          else if (rest.failed > 0 && rest.closed + rest.alreadySettled === 0) outcome = "failed"
          else if (rest.failed + rest.blocked + rest.refused + rest.recordFailed > 0 || !result.overview || result.overview.missed > 0) outcome = "partial"
        }
      } else if (worker === "settlement_dispatch") {
        const result = await dispatchPendingSettlementDeliveries(service, deps.settlementRuntime, {
          limit: limits.maxSettlements * 6,
          maxSettlements: limits.maxSettlements,
          shopId: deps.shopId,
          gate,
          preflight: sandboxReady,
        })
        if (!result.ok) {
          if (result.reason === "runtime_unavailable") {
            await lease.release("worker_misconfigured")
            tasks.push({ worker, status: "skipped", reason: "runtime_unavailable" })
            ok = false
            continue
          }
          outcome = result.reason === "preflight_failed" ? "sandbox_not_ready" : "failed"
        } else {
          const { stoppedEarly, ...rest } = result.report
          counts = rest
          if (stoppedEarly) stopped = true
          if (rest.recordFailed > 0 || rest.unknown > 0 || rest.rejected > 0) outcome = "partial"
        }
      } else if (worker === "delivery_reconcile") {
        if (!deps.evidenceReader) {
          await lease.release("worker_misconfigured")
          tasks.push({ worker, status: "skipped", reason: "runtime_unavailable" })
          ok = false
          continue
        }
        const result = await reconcileUnknownDeliveries(service, deps.evidenceReader, { limit: limits.maxReconciliations, shopId: deps.shopId, gate })
        if (!result.ok) outcome = "failed"
        else {
          counts = { checked: result.report.checked, ...result.report.outcomes }
          if (result.report.stoppedEarly) stopped = true
          if (result.report.outcomes.read_failed > 0 || result.report.outcomes.record_failed > 0 || result.report.outcomes.mismatch > 0) outcome = "partial"
        }
      } else if (worker === "subscription_poll") {
        if (!deps.subscriptionPollReader) {
          await lease.release("worker_misconfigured")
          tasks.push({ worker, status: "skipped", reason: "runtime_unavailable" })
          ok = false
          continue
        }
        const report = await runSubscriptionPollSweep(service, deps.subscriptionPollReader, {
          limit: limits.maxPolls,
          shopId: deps.shopId,
          gate,
          nowMs: now,
        })
        counts = { claimed: report.claimed, ...report.outcomes, recordFailed: report.recordFailed, overdue: report.overdue, failing: report.failing }
        if (report.stoppedEarly) stopped = true
        const succeeded =
          report.outcomes.applied + report.outcomes.not_current + report.outcomes.unchanged + report.outcomes.no_subscription + report.outcomes.session_pending
        const unhealthy = report.outcomes.unreadable + report.recordFailed
        if (report.claimFailed || (report.claimed > 0 && succeeded === 0 && unhealthy > 0)) outcome = "failed"
        else if (unhealthy > 0 || report.outcomes.ambiguous > 0 || report.outcomes.refused > 0 || report.overdue > 0) outcome = "partial"
      } else {
        const result = await applyApprovedAdjustments(service, deps.adjustmentRuntime, { limit: limits.maxAdjustments, shopId: deps.shopId, gate })
        if (!result.ok) {
          if (result.reason === "runtime_unavailable") {
            await lease.release("worker_misconfigured")
            tasks.push({ worker, status: "skipped", reason: "runtime_unavailable" })
            ok = false
            continue
          }
          outcome = "failed"
        } else {
          if (result.stoppedEarly) stopped = true
          for (const report of result.reports) counts[report.outcome] = (counts[report.outcome] ?? 0) + 1
          if (result.reports.some((r) => r.outcome === "record_failed" || r.outcome === "unknown" || r.outcome === "rejected")) outcome = "partial"
        }
      }
    } catch {
      // Never echo the error: it could carry configuration. The per-item claims keep every effect safe.
      outcome = "failed"
    }
    if (stopped && outcome === "completed") outcome = "partial"
    await lease.release(outcome)
    if (outcome === "failed" || outcome === "sandbox_not_ready") ok = false
    tasks.push({ worker, status: "ran", outcome, counts, stoppedEarly: stopped })
  }
  return { ok, tasks }
}
