import type { SupabaseClient } from "@supabase/supabase-js"

import {
  closedIntakeSchema,
  intakePipelineSchema,
  type ClosedIntakeResult,
  type IntakePipelineResult,
} from "@/lib/intake-pipeline"

/** Session-only read, anchored to the revision the page already shows. A failed or
 *  mismatched read is a failure, never "not in the pipeline". */
export async function loadIntakePipeline(
  db: SupabaseClient,
  shopId: string,
  workflowId: string,
  revision: number
): Promise<IntakePipelineResult> {
  try {
    const result = await db.rpc("read_intake_pipeline", {
      p_shop: shopId,
      p_workflow: workflowId,
      p_revision: revision,
    })
    const parsed = result.error ? null : intakePipelineSchema.safeParse(result.data)
    if (!parsed?.success || parsed.data.workflow_id !== workflowId || parsed.data.revision !== revision) {
      return { ok: false }
    }
    return { ok: true, data: parsed.data }
  } catch {
    return { ok: false }
  }
}

/** The newest closed inquiries, so a wrong close can be found and undone. */
export async function loadClosedIntake(db: SupabaseClient, shopId: string): Promise<ClosedIntakeResult> {
  try {
    const result = await db.rpc("list_closed_intake", { p_shop: shopId })
    const parsed = result.error ? null : closedIntakeSchema.safeParse(result.data)
    return parsed?.success ? { ok: true, items: parsed.data } : { ok: false }
  } catch {
    return { ok: false }
  }
}
