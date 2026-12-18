import { intakeVehicleSchema } from "@/lib/intake-vehicle"
import { z } from "zod"
import type { SupabaseClient } from "@supabase/supabase-js"

/** Every reason `lead_workflow_transitions` can record. An unknown one would hide the
 *  whole page, so a test compares this list with the database constraint. */
export const INTAKE_HISTORY_REASONS = [
  "identity_unresolved", "additional_evidence", "identity_confirmed", "vehicle_confirmed", "lead_created", "lead_linked",
  "lead_approved", "closed_by_owner", "reopened_by_owner",
] as const
export type IntakeHistoryReason = (typeof INTAKE_HISTORY_REASONS)[number]

const historySchema = z.object({
  workflow_id: z.string().uuid(),
  state: z.enum(["identity_review", "identity_linked", "closed"]),
  revision: z.number().int().positive(),
  channel: z.enum(["sms", "website_form", "meta", "synthetic"]),
  can_link_vehicle: z.boolean(),
  vehicle_id: z.string().uuid().nullable(),
  vehicle_status: z.enum(["unresolved", "confirmed", "needs_review"]),
  customer_id: z.string().uuid().nullable(),
  total: z.number().int().nonnegative(),
  items: z.array(z.object({
    revision: z.number().int().positive(),
    reason: z.enum(INTAKE_HISTORY_REASONS),
    received_at: z.string(), recorded_at: z.string(), actor_id: z.string().uuid().nullable(),
    payload: z.record(z.string(), z.string()).nullable(),
    reviewed_vehicle: intakeVehicleSchema.nullable(),
    reviewed_customer: z.object({
      id: z.string().uuid(), name: z.string().nullable(),
      phone: z.string().nullable(), email: z.string().nullable(),
    }).nullable(),
  })),
})
export type IntakeHistory = z.infer<typeof historySchema>
export type IntakeHistoryResult = { ok: true; history: IntakeHistory } | { ok: false; changed: boolean }

/** Session-only read. Paging is anchored to a workflow revision, never cached. */
export async function loadIntakeHistory(
  db: SupabaseClient, shopId: string, workflowId: string,
  offset = 0, revision: number | null = null,
): Promise<IntakeHistoryResult> {
  if (![shopId, workflowId].every(id => z.string().uuid().safeParse(id).success)
    || !Number.isSafeInteger(offset) || offset < 0
    || (offset > 0 && revision === null)
    || (revision !== null && (!Number.isSafeInteger(revision) || revision < 1))) {
    return { ok: false, changed: false }
  }
  try {
    const result = await db.rpc("read_lead_intake_history", {
      p_shop: shopId, p_workflow: workflowId, p_offset: offset, p_limit: 20, p_revision: revision,
    })
    if (result.error) return { ok: false, changed: result.error.code === "PT409" }
    const parsed = historySchema.safeParse(result.data)
    if (!parsed.success || parsed.data.workflow_id !== workflowId
      || (revision !== null && parsed.data.revision !== revision)) return { ok: false, changed: false }
    return { ok: true, history: parsed.data }
  } catch { return { ok: false, changed: false } }
}
