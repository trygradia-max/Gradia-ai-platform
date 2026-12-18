"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import { findOrCreateCustomer } from "@/lib/customers"
import { readLeadBookingState } from "@/lib/data/lead-booking"
import { readLeadInquiry, type LeadInquiry } from "@/lib/data/lead-inquiry"
import { readShopZone } from "@/lib/data/proposal-context"
import { recordInteraction } from "@/lib/memory"
import {
  LOST_REASONS,
  moveLeadToStage,
  nextActionAt,
  type LostReason,
} from "@/lib/pipeline"
import { quotePath } from "@/lib/quotes"
import { requireShop, requireUser } from "@/lib/shop"
import { formatDateTime, shopDate } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import { describeVehicle, leadVehicle, vehiclesByCustomerIds } from "@/lib/vehicles"
import type { CrmStage, InteractionRow, QuoteRow, QuoteStatus } from "@/lib/types/database"

/** Pipeline actions (CRM C2). Owner drag/tap = stage change with history. */

const STAGES: CrmStage[] = [
  "new",
  "needs_quote",
  "quote_sent",
  "follow_up",
  "booked",
  "lost",
]

export type StageMoveResult = { ok: true } | { ok: false; error: string }

export async function setLeadStage(
  leadId: string,
  stage: CrmStage,
  lostReason?: LostReason | null
): Promise<StageMoveResult> {
  if (!STAGES.includes(stage)) return { ok: false, error: "Unknown stage." }
  if (stage === "lost" && (!lostReason || !LOST_REASONS.includes(lostReason))) {
    // Spec C2: an explicit Lost requires a reason — enforced in code.
    return { ok: false, error: "Pick a reason before marking a card lost." }
  }
  const shop = await requireShop()
  await requireUser()
  const supabase = await createClient()
  const moved = await moveLeadToStage(supabase, shop.id, leadId, stage, {
    by: "owner",
    lostReason: lostReason ?? null,
  })
  if (!moved) {
    return {
      ok: false,
      error: "Couldn't move that card. It may have just changed; reload and try again.",
    }
  }
  revalidatePath("/customers")
  return { ok: true }
}

const quickLeadSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  phone: z.string().trim().min(3, "Phone is required").max(40),
  interest: z.string().trim().max(200).optional(),
})

export type QuickLeadResult = { ok: true; leadId: string } | { ok: false; error: string }

/** New Lead modal — 3 fields, ≤10 seconds (spec C2). */
export async function quickCreateLead(
  input: z.infer<typeof quickLeadSchema>
): Promise<QuickLeadResult> {
  const parsed = quickLeadSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." }
  }
  const shop = await requireShop()
  const supabase = await createClient()

  const customerResult = await findOrCreateCustomer(supabase, shop.id, {
    name: parsed.data.name,
    phone: parsed.data.phone,
  })

  const { data: lead, error } = await supabase
    .from("leads")
    .insert({
      shop_id: shop.id,
      customer_id: customerResult.ok ? customerResult.customer.id : null,
      customer_name: parsed.data.name,
      phone: parsed.data.phone,
      pin_notes: parsed.data.interest || null,
      status: "new",
    })
    .select("id")
    .single()
  if (error || !lead) {
    return { ok: false, error: error?.message ?? "Couldn't save that lead." }
  }
  const leadId = (lead as { id: string }).id

  // Stage + timer + manual source, best-effort (pre-C1 tolerance).
  await moveLeadToStage(supabase, shop.id, leadId, "new", { by: "owner" })
  const { error: srcErr } = await supabase
    .from("leads")
    .update({ source: "manual", next_action_at: nextActionAt("new") })
    .eq("id", leadId)
    .eq("shop_id", shop.id)
  if (srcErr) console.warn("[pipeline] source stamp skipped (pre-C1?):", srcErr.message)

  revalidatePath("/customers")
  return { ok: true, leadId }
}

export type LeadPanelBooking =
  | { kind: "none" }
  | { kind: "waiting"; approvalId: string }
  /** `when` and `dateKey` are in the shop's own zone. */
  | { kind: "booked"; when: string; dateKey: string }
  | { kind: "unreadable" }

export type LeadDetail = {
  id: string
  name: string
  phone: string
  email: string | null
  customerId: string | null
  vehicle: string | null
  quote: { id: string; totalCents: number; status: QuoteStatus; publicPath: string | null } | null
  booking: LeadPanelBooking
  /** What the person asked for, as first recorded. */
  request: string | null
  source: string | null
  /** The inquiry it came from, and what is still unknown. */
  inquiry: LeadInquiry
  /** When the next step is due, on the shop's clock. */
  nextActionWhen: string | null
  /** Newest first, on the shop's clock. Null when the history could not be read. */
  timeline: { id: string; channel: string; when: string; content: string }[] | null
}

/** Slide-over card detail — fetched on open, not with the board. */
export async function getLeadDetail(leadId: string): Promise<LeadDetail | null> {
  const shop = await requireShop()
  const supabase = await createClient()

  const { data } = await supabase
    .from("leads")
    .select("*")
    .eq("id", leadId)
    .eq("shop_id", shop.id)
    .maybeSingle()
  const lead = data as
    | (Record<string, unknown> & {
        id: string
        customer_id: string | null
        customer_name: string
        phone: string
        car_info: string | null
        vehicle_id?: string | null
        pin_notes?: string | null
        source?: string | null
      })
    | null
  if (!lead) return null

  let email: string | null = null
  let vehicle: string | null = lead.car_info
  if (lead.customer_id) {
    const { data: cust } = await supabase
      .from("customers")
      .select("email")
      .eq("id", lead.customer_id)
      .maybeSingle()
    email = (cust as { email: string | null } | null)?.email ?? null
    const vehicles = await vehiclesByCustomerIds(supabase, shop.id, [lead.customer_id])
    vehicle = describeVehicle(leadVehicle(vehicles.get(lead.customer_id), lead)) ?? lead.car_info
  }

  let quote: LeadDetail["quote"] = null
  const quoteId = (lead as { quote_id?: string | null }).quote_id
  if (quoteId) {
    const { data: q } = await supabase
      .from("quotes")
      .select("id, total_cents, status, public_token")
      .eq("shop_id", shop.id)
      .eq("id", quoteId)
      .maybeSingle()
    const row = q as Pick<QuoteRow, "id" | "total_cents" | "status" | "public_token"> | null
    if (row) {
      quote = {
        id: row.id,
        totalCents: row.total_cents,
        status: row.status,
        publicPath: row.public_token ? quotePath(row.public_token) : null,
      }
    }
  }

  const [bookingState, zone, inquiry] = await Promise.all([
    readLeadBookingState(supabase, shop.id, { leadId: lead.id }),
    readShopZone(),
    readLeadInquiry(supabase, shop.id, lead.id),
  ])
  const booking: LeadPanelBooking =
    bookingState.kind === "booked"
      ? {
          kind: "booked",
          when: formatDateTime(bookingState.scheduledAt, zone),
          dateKey: shopDate(new Date(bookingState.scheduledAt), zone),
        }
      : bookingState

  let timeline: LeadDetail["timeline"] = []
  if (lead.customer_id) {
    const { data: interactions, error: historyError } = await supabase
      .from("interactions")
      .select("id, channel, content, occurred_at")
      .eq("shop_id", shop.id)
      .eq("customer_id", lead.customer_id)
      .order("occurred_at", { ascending: false })
      .limit(12)
    const rows = interactions as Pick<InteractionRow, "id" | "channel" | "content" | "occurred_at">[] | null
    timeline = historyError || !rows
      ? null
      : rows.map((t) => ({
          id: t.id,
          channel: STRINGS.pages.customers.leadHistory.channel[t.channel] ?? STRINGS.pages.customers.leadHistory.other,
          when: formatDateTime(t.occurred_at, zone, { withZone: true }),
          content: t.content,
        }))
  }
  const dueAt = (lead as { next_action_at?: string | null }).next_action_at

  return {
    id: lead.id,
    name: lead.customer_name,
    phone: lead.phone,
    email,
    customerId: lead.customer_id,
    vehicle,
    quote,
    booking,
    request: lead.pin_notes?.trim() || null,
    source: lead.source ?? null,
    inquiry,
    nextActionWhen: dueAt ? formatDateTime(dueAt, zone, { withZone: true }) : null,
    timeline,
  }
}

/** Note from the slide-over — lands on the shared timeline. */
export async function addLeadNote(
  leadId: string,
  content: string
): Promise<{ ok: boolean }> {
  const trimmed = content.trim()
  if (!trimmed) return { ok: false }
  const shop = await requireShop()
  const supabase = await createClient()
  const { data } = await supabase
    .from("leads")
    .select("customer_id, customer_name")
    .eq("id", leadId)
    .eq("shop_id", shop.id)
    .maybeSingle()
  const lead = data as { customer_id: string | null; customer_name: string } | null
  if (!lead) return { ok: false }
  await recordInteraction(supabase, {
    shopId: shop.id,
    customerId: lead.customer_id,
    channel: "note",
    role: "system",
    content: trimmed,
    metadata: { source: "pipeline_card", lead_id: leadId, customer_name: lead.customer_name },
  })
  revalidatePath("/customers")
  return { ok: true }
}
