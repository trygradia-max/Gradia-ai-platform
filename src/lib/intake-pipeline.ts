import { z } from "zod"

import { PIPELINE_STAGES, stageFromLegacyStatus } from "@/lib/pipeline"
import type { CrmStage } from "@/lib/types/database"

/** Where one inquiry stands in the pipeline (`read_intake_pipeline`). */
const uuid = z.string().uuid()
const stages = ["new", "needs_quote", "quote_sent", "follow_up", "booked", "lost"] as const

const leadSchema = z.object({
  id: uuid,
  stage: z.enum(stages).nullable(),
  status: z.string(),
  car_info: z.string().nullable(),
  created_at: z.string(),
  has_quote: z.boolean(),
})
export type IntakePipelineLead = z.infer<typeof leadSchema>

export const intakePipelineSchema = z.object({
  workflow_id: uuid,
  revision: z.number().int().positive(),
  state: z.enum(["identity_review", "identity_linked"]),
  customer_id: uuid.nullable(),
  can_file: z.boolean(),
  /** The lead this inquiry became, only while it belongs to the same customer. */
  lead: leadSchema.nullable(),
  /** The lead approval staged by this inquiry's own text message. */
  text_approval: z
    .object({
      action_id: uuid,
      status: z.enum(["waiting", "approved", "unconfirmed", "rejected"]),
      lead_id: uuid.nullable(),
      customer_id: uuid.nullable(),
    })
    .nullable(),
  submitted_vehicle: z.string().nullable(),
  open_leads: z.array(leadSchema),
})
export type IntakePipeline = z.infer<typeof intakePipelineSchema>
export type IntakePipelineResult = { ok: true; data: IntakePipeline } | { ok: false }

/** `leadId: null` files a new lead. `openLeadIds` is the set the owner saw. */
export const fileIntakeLeadSchema = z
  .object({
    shopId: uuid,
    workflowId: uuid,
    revision: z.number().int().positive(),
    commandId: uuid,
    customerId: uuid,
    leadId: uuid.nullable(),
    openLeadIds: z.array(uuid).max(200),
  })
  .strict()

export function leadStage(lead: Pick<IntakePipelineLead, "stage" | "status">): CrmStage {
  return lead.stage ?? stageFromLegacyStatus(lead.status)
}

export function leadStageLabel(lead: Pick<IntakePipelineLead, "stage" | "status">): string {
  const stage = leadStage(lead)
  return PIPELINE_STAGES.find((s) => s.key === stage)?.label ?? stage
}
