"use server"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { requireUser } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import { intakeVehicleAddSchema, intakeVehicleLinkSchema } from "@/lib/intake-vehicle"

const ADD = STRINGS.pages.inquiry.vehicle.result

export async function linkIntakeVehicle(input: unknown): Promise<{ ok: boolean; message: string }> {
  const parsed = intakeVehicleLinkSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: "Choose and confirm a vehicle belonging to the reviewed customer." }
  await requireUser()
  const db = await createClient(), c = parsed.data
  try {
    const result = await db.rpc("link_intake_vehicle", {
      p_shop: c.shopId, p_workflow: c.workflowId, p_revision: c.revision,
      p_customer: c.customerId, p_customer_updated_at: c.customerUpdatedAt,
      p_vehicle: c.vehicle.id, p_snapshot: c.vehicle, p_command: c.commandId,
    })
    if (result.error || result.data?.workflow_id !== c.workflowId || !["linked", "already_recorded"].includes(result.data?.status)) {
      return { ok: false, message: "Vehicle link could not be confirmed. Refresh and review current access, customer and vehicle details." }
    }
    revalidatePath(`/intake/${c.workflowId}`)
    revalidatePath("/intake")
    return { ok: true, message: "Vehicle decision recorded. No message was sent; qualification has not started." }
  } catch { return { ok: false, message: "Result uncertain. Refresh history before retrying." } }
}

/** Adds a vehicle that is not on file to the linked customer and confirms it for
 *  this inquiry, in one database transaction. Never retried on an uncertain result. */
export async function addIntakeVehicle(input: unknown): Promise<{ ok: boolean; message: string }> {
  const parsed = intakeVehicleAddSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: ADD.invalid }
  await requireUser()
  const db = await createClient(), c = parsed.data
  try {
    const result = await db.rpc("add_intake_vehicle", {
      p_shop: c.shopId, p_workflow: c.workflowId, p_revision: c.revision,
      p_customer: c.customerId, p_customer_updated_at: c.customerUpdatedAt,
      p_vehicle: c.vehicle, p_command: c.commandId,
    })
    if (result.error) {
      const duplicate = result.error.code === "PT409" && result.error.message.includes("already on file")
      return { ok: false, message: duplicate ? ADD.duplicate : result.error.code === "PT409" ? ADD.changed : ADD.failed }
    }
    if (result.data?.workflow_id !== c.workflowId || !["added", "already_recorded"].includes(result.data?.status)
      || !z.string().uuid().safeParse(result.data?.vehicle_id).success) return { ok: false, message: ADD.uncertain }
    revalidatePath(`/intake/${c.workflowId}`)
    revalidatePath("/intake")
    revalidatePath(`/customers/${c.customerId}`)
    return { ok: true, message: ADD.added }
  } catch { return { ok: false, message: ADD.uncertain } }
}
