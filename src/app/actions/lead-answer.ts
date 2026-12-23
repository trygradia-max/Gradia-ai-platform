"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import { createOwnerQuote } from "@/app/actions/quotes"
import { resolveAppOrigin } from "@/lib/app-origin"
import { leadAnswerView, loadLeadAnswer, type LeadAnswerView } from "@/lib/data/lead-answer"
import { QUOTE_LINK } from "@/lib/lead-answer"
import { sendQuoteMessage } from "@/lib/quote-send"
import { VEHICLE_SIZE_CLASSES } from "@/lib/service-pricing"
import { requireShop, requireUser } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import type { VehicleSizeClass } from "@/lib/types/database"
import { upsertCustomerVehicle } from "@/lib/vehicles"

const COPY = STRINGS.pages.inquiry.answer.result
const VALID_DAYS = 14

const targetSchema = z.object({
  shopId: z.string().uuid(),
  workflowId: z.string().uuid(),
  revision: z.number().int().positive(),
  serviceId: z.string().uuid().nullable(),
  size: z.enum(VEHICLE_SIZE_CLASSES as unknown as [VehicleSizeClass, ...VehicleSizeClass[]]).nullable(),
})

/** Re-prices the reply for the service or size the owner picked. Writes nothing. */
export async function previewLeadAnswer(input: unknown): Promise<LeadAnswerView | null> {
  const parsed = targetSchema.strict().safeParse(input)
  if (!parsed.success) return null
  await requireUser()
  const { serviceId, size, ...target } = parsed.data
  const view = await loadLeadAnswer(await createClient(), target, { serviceId, size })
  return view ? leadAnswerView(view) : null
}

const sendSchema = targetSchema
  .extend({ serviceId: z.string().uuid(), commandId: z.string().uuid(), digest: z.string().regex(/^[0-9a-f]{64}$/) })
  .strict()

export type LeadAnswerResult =
  | { status: "sent" | "saved"; message: string; customerId: string }
  /** The lead and quote are saved. The message was not confirmed sent. */
  | { status: "held"; message: string; customerId: string }
  | { status: "changed"; message: string; view: LeadAnswerView | null }
  | { status: "failed"; message: string }

/**
 * The owner's one approval of one lead. In order: add the person and lead, save the
 * quote, send the reply they just read. Each step is the existing owner command, so
 * its own checks still apply. A step that fails stops the rest and says what was saved.
 */
export async function approveLeadAnswer(input: unknown): Promise<LeadAnswerResult> {
  const parsed = sendSchema.safeParse(input)
  if (!parsed.success) return { status: "failed", message: COPY.invalid }
  const { serviceId, size, commandId, digest, ...target } = parsed.data
  const user = await requireUser()
  const shop = await requireShop()
  // Quotes and sends run in the active shop, so the inquiry must be that shop's.
  if (shop.id !== target.shopId) return { status: "failed", message: COPY.otherShop }
  const db = await createClient()

  const view = await loadLeadAnswer(db, target, { serviceId, size })
  if (!view?.answer || view.answer.digest !== digest) {
    return { status: "changed", message: view ? COPY.changed : COPY.handled, view: view ? leadAnswerView(view) : null }
  }
  const { answer, channel, vehicle } = view

  const accepted = await db.rpc("accept_public_intake_lead", {
    p_shop: target.shopId, p_workflow: target.workflowId, p_revision: target.revision, p_command: commandId,
  })
  const ids = z.object({ status: z.string(), customer_id: z.string().uuid(), lead_id: z.string().uuid() }).safeParse(accepted.data)
  if (accepted.error || !ids.success) {
    return { status: "failed", message: accepted.error?.code === "PT409" ? COPY.handled : COPY.leadFailed }
  }
  const { customer_id: customerId, lead_id: leadId } = ids.data
  // The same approval already ran, or is running now. Going on would send a second reply.
  if (ids.data.status === "already_recorded") return { status: "held", message: COPY.uncertain, customerId }
  revalidatePath("/intake")
  revalidatePath("/dashboard")
  revalidatePath("/customers")

  try {
    const vehicleId = await upsertCustomerVehicle(db, shop.id, customerId, vehicle)
    if (vehicleId && size) {
      await db.from("vehicles").update({ size_class: size }).eq("id", vehicleId).eq("shop_id", shop.id).is("size_class", null)
    }
    const quote = await createOwnerQuote({
      customerId, leadId, vehicleId, sizeClass: size, validDays: VALID_DAYS,
      selections: [{ serviceId, multiplierKeys: [] }],
    })
    // The saved quote must be the price in the message, or nothing goes out.
    if (!quote.ok || quote.totalCents !== answer.totalCents) return { status: "held", message: COPY.quoteFailed, customerId }
    if (!channel) return { status: "saved", message: COPY.saved, customerId }

    const sent = await sendQuoteMessage(db, shop, user, {
      quoteId: quote.quoteId,
      via: channel,
      baseUrl: await resolveAppOrigin(),
      compose: (url) => ({ subject: answer.subject, body: answer.body.replace(QUOTE_LINK, () => url) }),
    })
    return sent.ok
      ? { status: "sent", message: COPY.sent[channel], customerId }
      : { status: "held", message: COPY.held(sent.error), customerId }
  } catch {
    return { status: "held", message: COPY.uncertain, customerId }
  }
}
