"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import { fileIntakeLeadSchema } from "@/lib/intake-pipeline"
import { requireUser } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"

const COPY = STRINGS.pages.inquiry.pipeline.result

/**
 * The owner's decision about where a linked inquiry belongs: one new lead, or one
 * the customer already has. The database re-checks ownership and everything the
 * owner reviewed. An uncertain result is never retried here.
 */
export async function fileIntakeLead(input: unknown): Promise<{ ok: boolean; message: string }> {
  const parsed = fileIntakeLeadSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: COPY.invalid }
  await requireUser()
  const db = await createClient()
  const c = parsed.data
  try {
    const result = await db.rpc("file_intake_lead", {
      p_shop: c.shopId,
      p_workflow: c.workflowId,
      p_revision: c.revision,
      p_customer: c.customerId,
      p_lead: c.leadId,
      p_open_leads: c.openLeadIds,
      p_command: c.commandId,
    })
    if (result.error) {
      return { ok: false, message: result.error.code === "PT409" ? COPY.changed : COPY.failed }
    }
    const data = result.data as Record<string, unknown> | null
    if (
      !data ||
      !["created", "linked", "already_recorded"].includes(String(data.status)) ||
      data.workflow_id !== c.workflowId ||
      data.customer_id !== c.customerId ||
      !z.string().uuid().safeParse(data.lead_id).success ||
      (c.leadId !== null && data.lead_id !== c.leadId)
    ) {
      return { ok: false, message: COPY.uncertain }
    }
    revalidatePath(`/intake/${c.workflowId}`)
    revalidatePath("/intake")
    revalidatePath("/dashboard")
    revalidatePath("/customers")
    revalidatePath(`/customers/${c.customerId}`)
    return { ok: true, message: c.leadId === null ? COPY.created : COPY.linked }
  } catch {
    return { ok: false, message: COPY.uncertain }
  }
}
