import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod"

import { APPROVED_COMMERCIAL_CATALOG_VERSION, FOUNDER_PILOT_POLICY } from "@/lib/approved-commercial-catalog"
import { settlementIdempotencyKey } from "@/lib/commercial-settlement"
import { planDelivery, readAndBuild, type SettlementRuntime } from "@/lib/commercial-settlement-service"

/**
 * Automatic period close (sandbox/test mode only). Service role, system actor, default OFF.
 *
 * Settles closed Stripe periods that THIS DATABASE already verified and lists as due, through the one existing pipeline:
 * database evidence -> the one reviewed preview (`ok` only) -> immutable settlement. It prices nothing, sends nothing (the
 * dispatch task owns every delivery) and accepts no tenant, window, amount, event or customer from a caller.
 *
 *  - The database decides what is due: verified period, renewal confirmed by Stripe's own next period, past the short evidence
 *    delay, not settled. It re-checks all of it, the evidence digest and the deadline when the settlement is written.
 *  - A period that cannot settle (over the cap, coverage gap, missing wholesale evidence, seats that need a rule nobody has
 *    approved) is recorded with its exact finite code and left unsettled. There is no partial settlement and no zero fallback.
 *  - A period that would send usage is not closed unless the sandbox verifies first, and never after the deadline: a settlement
 *    whose usage can no longer reach its invoice would look billed without being billed.
 *  - Replay, a concurrent worker, or an owner who settled first all converge on the same single settlement.
 */

export const PERIOD_CLOSE_FLAG = "GRADIA_COMMERCIAL_PERIOD_CLOSE"

/** OFF unless exactly `enabled`. Turning it on is the founder's decision that the system actor may settle periods. */
export function isPeriodCloseEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[PERIOD_CLOSE_FLAG]?.trim() === "enabled"
}

const dueSchema = z.array(
  z.object({ shop_id: z.string().uuid(), period_id: z.string().uuid(), window_start: z.string(), window_end: z.string() })
)
const overviewSchema = z.object({
  unsettled: z.number().int(),
  missed: z.number().int(),
  held: z.number().int(),
  gave_up: z.number().int(),
})
const beginSchema = z.object({ action: z.enum(["created", "replay"]), settlement_id: z.string().uuid() })

export type PeriodCloseReport = {
  due: number
  closed: number
  alreadySettled: number
  /** The evidence does not settle (finite block recorded). */
  blocked: number
  /** The database refused the close (deadline, conflict, changed evidence, unconfirmed renewal). */
  refused: number
  failed: number
  /** Not attempted: it would send usage and the sandbox did not verify. Nothing was recorded, so the next run retries it. */
  notReady: number
  recordFailed: number
  stoppedEarly?: true
}

/** `null` when the counts could not be read: unknown is never reported as zero. */
export type PeriodCloseOverview = { unsettled: number; missed: number; held: number; gaveUp: number } | null

/** Finite codes only; a database message is matched, never echoed. */
function refusalOf(error: { code?: string; message?: string }): { outcome: "refused" | "failed"; code: string } {
  if (error.code === "CB409") return { outcome: "refused", code: "settlement_conflict" }
  if (error.code === "CB422") {
    const message = error.message ?? ""
    if (/deadline has passed/.test(message)) return { outcome: "refused", code: "close_deadline_passed" }
    if (/Renewal is not confirmed/.test(message)) return { outcome: "refused", code: "renewal_not_confirmed" }
    if (/too early/.test(message)) return { outcome: "refused", code: "close_too_early" }
    return { outcome: "refused", code: "not_settleable" }
  }
  return { outcome: "failed", code: error.code === "22023" ? "begin_invalid" : error.code === "42501" ? "begin_forbidden" : "begin_failed" }
}

export async function closeDueCommercialPeriods(
  service: SupabaseClient,
  runtime: SettlementRuntime,
  options: { limit?: number; shopId?: string; gate?: () => Promise<boolean>; preflight?: () => Promise<boolean> } = {}
): Promise<{ ok: true; report: PeriodCloseReport; overview: PeriodCloseOverview } | { ok: false; reason: "runtime_unavailable" | "worklist_failed" }> {
  if (!runtime.ok) return { ok: false, reason: "runtime_unavailable" }
  const listed = await service.rpc("commercial_settlement_close_due", { p_limit: options.limit ?? 10, p_shop: options.shopId ?? null })
  const parsed = dueSchema.safeParse(listed.data)
  if (listed.error || !parsed.success) return { ok: false, reason: "worklist_failed" }

  const report: PeriodCloseReport = {
    due: parsed.data.length, closed: 0, alreadySettled: 0, blocked: 0, refused: 0, failed: 0, notReady: 0, recordFailed: 0,
  }
  for (const item of parsed.data) {
    if (options.gate && !(await options.gate())) {
      report.stoppedEarly = true
      break
    }
    const record = async (outcome: "blocked" | "refused" | "failed", code: string) => {
      report[outcome]++
      const recorded = await service.rpc("commercial_settlement_close_record", {
        p_shop: item.shop_id, p_period: item.period_id, p_outcome: outcome, p_code: code,
      })
      if (recorded.error) report.recordFailed++
    }

    const w = { shopId: item.shop_id, windowStart: item.window_start, windowEnd: item.window_end }
    const read = await readAndBuild(service, w)
    if (!read.ok) {
      const r = read.result
      if (r.status === "blocked") await record("blocked", r.blocks[0] ?? "preview_invalid")
      else await record("failed", r.status === "forbidden" ? "evidence_forbidden" : `evidence_${r.reason}`)
      continue
    }
    const plan = planDelivery(item.shop_id, read.document, runtime.mapping)
    if (plan.state === "blocked") {
      await record("blocked", plan.reason)
      continue
    }
    if (plan.deliveries.length > 0 && options.preflight && !(await options.preflight())) {
      report.notReady++
      continue
    }
    const begun = await service.rpc("commercial_settlement_close_begin", {
      p_shop: item.shop_id,
      p_period: item.period_id,
      p_catalog_version: APPROVED_COMMERCIAL_CATALOG_VERSION,
      p_plan_key: FOUNDER_PILOT_POLICY.planKey,
      p_as_of: read.evidence.as_of,
      p_evidence_digest: read.evidence.evidence_digest,
      p_document: read.document,
      p_document_digest: read.documentDigest,
      p_mapping_version: runtime.mapping.version,
      p_deliveries: plan.deliveries,
      // The SAME identity an owner request for this window would use: one settlement per period, whoever asks first.
      p_idempotency_key: settlementIdempotencyKey(item.shop_id, item.window_start, item.window_end),
    })
    if (begun.error) {
      const refusal = refusalOf(begun.error)
      await record(refusal.outcome, refusal.code)
      continue
    }
    const result = beginSchema.safeParse(begun.data)
    // An unreadable success is not a success: a settlement may exist. The worklist (not this report) decides what is left.
    if (!result.success) await record("failed", "begin_unreadable")
    else if (result.data.action === "created") report.closed++
    else report.alreadySettled++
  }

  const read = await service.rpc("commercial_settlement_close_overview", { p_shop: options.shopId ?? null })
  const overview = overviewSchema.safeParse(read.data)
  return {
    ok: true,
    report,
    overview:
      read.error || !overview.success
        ? null
        : { unsettled: overview.data.unsettled, missed: overview.data.missed, held: overview.data.held, gaveUp: overview.data.gave_up },
  }
}
