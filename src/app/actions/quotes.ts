"use server"

import { resolveAppOrigin } from "@/lib/app-origin"
import { sendQuoteMessage, type SendQuoteResult } from "@/lib/quote-send"
import { validQuoteReferences } from "@/lib/tenant-references"
import { revalidatePath } from "next/cache"
import { z } from "zod"

import { finishQuoteSent, QUOTE_SENT_FROM_STAGES } from "@/lib/approvals"
import { recordInteraction } from "@/lib/memory"
import { moveLeadToStage } from "@/lib/pipeline"
import {
  buildQuoteLineItem,
  computeQuoteTotals,
  type QuotableService,
} from "@/lib/quotes"
import { quoteSendState, readQuoteSends, type QuoteSendState } from "@/lib/quote-send-state"
import { VEHICLE_SIZE_CLASSES } from "@/lib/service-pricing"
import { requireShop, requireUser } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import { parseVehicle } from "@/lib/vehicle"
import { upsertCustomerVehicle, vehiclesByCustomerIds, type VehicleLite } from "@/lib/vehicles"
import type {
  CustomerRow,
  QuoteRow,
  ServiceRow,
  VehicleSizeClass,
} from "@/lib/types/database"

/**
 * Quote actions (CRM C3b). Prices resolve through lib/service-pricing at
 * creation time; sending REUSES the one send path — the owner's click stages
 * a send_sms/send_email pending action and approves it in the same breath,
 * so the A2P gate, quiet hours, opt-out, and cooldown machinery all apply
 * exactly as they do to every other outbound message. A held send stays in
 * /approvals rather than silently dropping.
 */

const createQuoteSchema = z.object({
  customerId: z.string().uuid(),
  vehicleId: z.string().uuid().nullable().optional(),
  leadId: z.string().uuid().nullable().optional(),
  selections: z
    .array(
      z.object({
        serviceId: z.string().uuid(),
        multiplierKeys: z.array(z.string().max(60)).max(12).default([]),
      })
    )
    .min(1, "Pick at least one service."),
  discountDollars: z.number().min(0).max(1_000_000).optional(),
  customerNote: z.string().max(2000).nullable().optional(),
  internalNote: z.string().max(2000).nullable().optional(),
  validDays: z.number().int().min(1).max(365).optional(),
  /** The size the owner chose, for a vehicle with none saved. */
  sizeClass: z.enum(VEHICLE_SIZE_CLASSES as unknown as [VehicleSizeClass, ...VehicleSizeClass[]]).nullable().optional(),
})

export type CreateQuoteResult =
  | { ok: true; quoteId: string; publicToken: string | null; totalCents: number }
  | { ok: false; error: string }

export async function createOwnerQuote(
  input: z.infer<typeof createQuoteSchema>
): Promise<CreateQuoteResult> {
  const parsed = createQuoteSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the quote." }
  }
  const shop = await requireShop()
  const supabase = await createClient()

  if (!await validQuoteReferences(supabase, shop.id, {
    customer_id: parsed.data.customerId, vehicle_id: parsed.data.vehicleId, lead_id: parsed.data.leadId,
  })) return { ok: false, error: "Quote references could not be verified for this customer and shop." }

  const { data: svcData } = await supabase
    .from("services")
    .select("*")
    .eq("shop_id", shop.id)
    .in(
      "id",
      parsed.data.selections.map((s) => s.serviceId)
    )
  const services = (svcData as ServiceRow[] | null) ?? []
  if (services.length === 0 || parsed.data.selections.some(sel => !services.some(svc => svc.id === sel.serviceId))) return { ok: false, error: "Those services weren't found." }

  let sizeClass: VehicleSizeClass | null = null
  if (parsed.data.vehicleId) {
    const { data: veh } = await supabase
      .from("vehicles")
      .select("size_class")
      .eq("id", parsed.data.vehicleId)
      .eq("shop_id", shop.id)
      .maybeSingle()
    sizeClass = (veh as { size_class: VehicleSizeClass | null } | null)?.size_class ?? null
  }
  sizeClass ??= parsed.data.sizeClass ?? null

  const lineItems = parsed.data.selections
    .map((sel) => {
      const svc = services.find((s) => s.id === sel.serviceId)
      if (!svc) return null
      return buildQuoteLineItem(svc as QuotableService, sizeClass, sel.multiplierKeys)
    })
    .filter((li): li is NonNullable<typeof li> => li !== null)
  const totals = computeQuoteTotals(
    lineItems,
    Math.round((parsed.data.discountDollars ?? 0) * 100)
  )

  const validUntil = parsed.data.validDays
    ? new Date(Date.now() + parsed.data.validDays * 86_400_000)
        .toISOString()
        .slice(0, 10)
    : null

  const { data: quote, error } = await supabase
    .from("quotes")
    .insert({
      shop_id: shop.id,
      customer_id: parsed.data.customerId,
      vehicle_id: parsed.data.vehicleId ?? null,
      lead_id: parsed.data.leadId ?? null,
      status: "draft",
      line_items: lineItems,
      ...totals,
      customer_note: parsed.data.customerNote?.trim() || null,
      internal_note: parsed.data.internalNote?.trim() || null,
      valid_until: validUntil,
      created_by: "owner",
    })
    .select("id, public_token, total_cents")
    .single()
  if (error || !quote) {
    return {
      ok: false,
      error: error?.message ?? "Couldn't save the quote (is the C1 migration applied?)",
    }
  }
  const q = quote as { id: string; public_token: string | null; total_cents: number }

  if (parsed.data.leadId) {
    // Link the pipeline card to its quote (best-effort, C1 column).
    await supabase
      .from("leads")
      .update({ quote_id: q.id })
      .eq("id", parsed.data.leadId)
      .eq("shop_id", shop.id)
  }

  await recordInteraction(supabase, {
    shopId: shop.id,
    customerId: parsed.data.customerId,
    channel: "note",
    role: "system",
    content: `Quote drafted — ${lineItems.length} item${lineItems.length === 1 ? "" : "s"}.`,
    metadata: { kind: "quote", quote_id: q.id, event: "drafted", source: "owner" },
  })

  revalidatePath("/customers")
  return { ok: true, quoteId: q.id, publicToken: q.public_token, totalCents: q.total_cents }
}

export type { SendQuoteResult }

const SEND = STRINGS.pages.customers.quoteSend

/**
 * Send a quote — the owner's click is the approval. If the send path holds it
 * (quiet hours, A2P pending, opt-out), it stays waiting in /approvals and we say so.
 */
export async function sendQuote(
  quoteId: string,
  via: "sms" | "email"
): Promise<SendQuoteResult> {
  const user = await requireUser()
  const shop = await requireShop()
  const supabase = await createClient()
  const result = await sendQuoteMessage(supabase, shop, user, { quoteId, via, baseUrl: await resolveAppOrigin() })
  if (result.ok) revalidatePath("/customers")
  return result
}

/**
 * The quote's message went out, but the quote still says draft, so its link refuses an
 * answer. Marks it as sent from the recorded send. Sends nothing.
 */
export async function markQuoteAsSent(quoteId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireUser()
  const shop = await requireShop()
  if (!z.string().uuid().safeParse(quoteId).success) return { ok: false, error: SEND.markFailed }
  const supabase = await createClient()
  const sends = await readQuoteSends(supabase, shop.id, [quoteId])
  const send = sends ? quoteSendState(sends.get(quoteId) ?? []) : null
  if (send?.state !== "unmarked" || !await finishQuoteSent(supabase, shop.id, send.actionId)) {
    return { ok: false, error: SEND.markFailed }
  }
  revalidatePath("/customers")
  return { ok: true }
}

/**
 * The owner sent the link themselves, for example in a Facebook message. Marks the draft as
 * sent on their word, so the customer can answer. Sends nothing and records no channel.
 */
export async function markQuoteSharedByOwner(quoteId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireUser()
  const shop = await requireShop()
  if (!z.string().uuid().safeParse(quoteId).success) return { ok: false, error: SEND.markFailed }
  const supabase = await createClient()
  const now = new Date().toISOString()
  // Only a draft moves: an answer or a send that landed first is kept.
  const { data, error } = await supabase
    .from("quotes")
    .update({ status: "sent", sent_at: now, updated_at: now })
    .eq("id", quoteId)
    .eq("shop_id", shop.id)
    .eq("status", "draft")
    .select("id, customer_id, lead_id")
  const quote = (data as Pick<QuoteRow, "id" | "customer_id" | "lead_id">[] | null)?.[0]
  if (error || !quote) return { ok: false, error: SEND.markFailed }
  if (quote.lead_id) {
    await moveLeadToStage(supabase, shop.id, quote.lead_id, "quote_sent", { by: "owner", from: QUOTE_SENT_FROM_STAGES })
  }
  await recordInteraction(supabase, {
    shopId: shop.id,
    customerId: quote.customer_id,
    channel: "note",
    role: "system",
    content: "Quote marked as sent by the owner, who shared the link themselves.",
    metadata: { kind: "quote", quote_id: quote.id, event: "sent", via: "owner" },
  })
  revalidatePath("/customers")
  return { ok: true }
}

export type QuoteListEntry = QuoteRow & {
  customer_name: string | null
  /** Which messages could reach this customer: a phone or an email is on file. Not a permission to send. */
  reach: { sms: boolean; email: boolean }
  /** For a draft: where its own message stands. "unreadable" is not "none". */
  send: QuoteSendState | "unreadable" | null
}

/** Quotes tab — status-grouped list data. Null when the quotes could not be read. */
export async function listQuotesForCurrentShop(): Promise<QuoteListEntry[] | null> {
  const shop = await requireShop()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("quotes")
    .select("*, customers(name, phone, email)")
    .eq("shop_id", shop.id)
    .order("created_at", { ascending: false })
    .limit(200)
  if (error) {
    console.warn("[quotes] list could not be read:", error.message)
    return null
  }
  const quotes = (data as (QuoteRow & { customers: Pick<CustomerRow, "name" | "phone" | "email"> | null })[] | null) ?? []
  const sends = await readQuoteSends(supabase, shop.id, quotes.filter((q) => q.status === "draft").map((q) => q.id))
  return quotes.map(({ customers, ...q }) => ({
    ...q,
    customer_name: customers?.name ?? null,
    reach: { sms: Boolean(customers?.phone?.trim()), email: Boolean(customers?.email?.trim()) },
    send: q.status !== "draft" ? null : sends ? quoteSendState(sends.get(q.id) ?? []) : "unreadable",
  }))
}

/** Vehicles for the builder's picker. */
export async function getCustomerVehicles(customerId: string): Promise<VehicleLite[]> {
  const shop = await requireShop()
  const supabase = await createClient()
  const map = await vehiclesByCustomerIds(supabase, shop.id, [customerId])
  return map.get(customerId) ?? []
}

/** Inline vehicle create from the builder ("2021 Tesla Model Y, white"). */
export async function addCustomerVehicleFromText(
  customerId: string,
  text: string
): Promise<{ ok: true; vehicles: VehicleLite[] } | { ok: false; error: string }> {
  const shop = await requireShop()
  const supabase = await createClient()
  const parsed = parseVehicle(text)
  if (!parsed.make && !parsed.model) {
    return { ok: false, error: "Couldn't read that — try \"2021 Tesla Model Y, white\"." }
  }
  await upsertCustomerVehicle(supabase, shop.id, customerId, parsed)
  const map = await vehiclesByCustomerIds(supabase, shop.id, [customerId])
  return { ok: true, vehicles: map.get(customerId) ?? [] }
}
