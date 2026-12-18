import { z } from "zod"

import { intakeCustomerSchema } from "@/lib/intake-identity"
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
  state: z.enum(["identity_review", "identity_linked", "closed"]),
  channel: z.enum(["sms", "website_form", "meta", "synthetic"]),
  customer_id: uuid.nullable(),
  /** A test the owner sent from website setup. It is removed there. */
  is_test: z.boolean(),
  /** Whether the sender can be added as a new customer, by the rules the command enforces. */
  new_person: z.enum(["ready", "on_file", "no_contact", "unavailable"]),
  /** Customers with the same phone or email. Offered to the owner, never selected. */
  contact_matches: z.array(intakeCustomerSchema),
  /** The submitted contact details as a new customer would be saved with them. */
  contact: z.object({ phone: z.string().nullable(), email: z.string().nullable() }),
  can_file: z.boolean(),
  can_close: z.boolean(),
  can_reopen: z.boolean(),
  closed_reason: z.enum(["not_a_job", "already_handled", "spam", "lead_dismissed"]).nullable(),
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

/** Why an owner closes an inquiry. `lead_dismissed` is recorded by Approvals, never chosen. */
export const INTAKE_CLOSE_REASONS = ["not_a_job", "already_handled", "spam"] as const

const intakeCommandSchema = z
  .object({ shopId: uuid, workflowId: uuid, revision: z.number().int().positive(), commandId: uuid })
  .strict()
export const reopenIntakeSchema = intakeCommandSchema
export const closeIntakeSchema = intakeCommandSchema.extend({ reason: z.enum(INTAKE_CLOSE_REASONS) })

export const closedIntakeSchema = z
  .array(
    z.object({
      id: uuid,
      channel: z.enum(["sms", "website_form", "meta", "synthetic"]),
      closed_at: z.string(),
      reason: z.enum([...INTAKE_CLOSE_REASONS, "lead_dismissed"]),
      sender: z.string().nullable(),
      message: z.string().nullable(),
    })
  )
  .max(20)
export type ClosedIntake = z.infer<typeof closedIntakeSchema>
export type ClosedIntakeResult = { ok: true; items: ClosedIntake } | { ok: false }

export function leadStage(lead: Pick<IntakePipelineLead, "stage" | "status">): CrmStage {
  return lead.stage ?? stageFromLegacyStatus(lead.status)
}

export function leadStageLabel(lead: Pick<IntakePipelineLead, "stage" | "status">): string {
  const stage = leadStage(lead)
  return PIPELINE_STAGES.find((s) => s.key === stage)?.label ?? stage
}
