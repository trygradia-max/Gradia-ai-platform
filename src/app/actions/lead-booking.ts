"use server"

import { revalidatePath } from "next/cache"

import { stagingAvailability } from "@/lib/availability"
import { readLeadBooking } from "@/lib/data/lead-booking"
import { leadBookingSchema, readBookingStart } from "@/lib/lead-booking"
import { requireShop, requireUser } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"

const R = STRINGS.pages.customers.leadBooking.result

export type LeadBookingResult =
  | { ok: true; approvalId: string }
  /** `approvalId` names the card already waiting for this lead, when that is the reason. */
  | { ok: false; message: string; approvalId?: string }

const refuse = (message: string): LeadBookingResult => ({ ok: false, message })

/**
 * Prepares a booking for one lead, for the owner to approve. It books nothing and messages
 * no one: the card goes through the same approval, conflict and calendar checks as every
 * other booking. The customer, quote and car come from the lead, never from the browser.
 */
export async function prepareLeadBooking(input: unknown): Promise<LeadBookingResult> {
  const parsed = leadBookingSchema.safeParse(input)
  if (!parsed.success) return refuse(R.incomplete)
  const { leadId, commandId, service, startsAt, minutes, note } = parsed.data
  const user = await requireUser()
  const shop = await requireShop()
  const db = await createClient()

  /** The card this same request already prepared, if it did. */
  const prepared = async (): Promise<LeadBookingResult | null> => {
    const { data, error } = await db
      .from("pending_actions")
      .select("id")
      .eq("id", commandId)
      .eq("shop_id", shop.id)
      .eq("action_type", "book_appointment")
      .eq("payload->>lead_id", leadId)
      .maybeSingle()
    if (error) return refuse(R.uncertain)
    return data ? { ok: true, approvalId: commandId } : null
  }

  const replay = await prepared()
  if (replay) return replay

  const read = await readLeadBooking(db, shop.id, leadId)
  if (read.status === "missing") return refuse(R.missing)
  if (read.status === "unreadable" || read.booking.state.kind === "unreadable") return refuse(R.unreadable)
  const { booking } = read
  if (booking.state.kind === "booked") return refuse(R.booked)
  if (booking.state.kind === "waiting") return { ok: false, message: R.waiting, approvalId: booking.state.approvalId }
  if (!booking.phone && !booking.email) return refuse(R.noContact)

  const when = readBookingStart(startsAt, booking.zone, new Date())
  if (!when.ok) return refuse(R.time[when.reason])

  // Advisory only: the card shows a conflict, and approval checks again.
  const availability = await stagingAvailability(db, shop.id, {
    start: when.start,
    end: new Date(when.start.getTime() + minutes * 60_000),
    path: "stage:lead_booking",
  })
  const { car } = booking
  const notes = [note, car.label && !car.carInfo ? R.carNote(car.label) : ""].filter(Boolean).join("\n")

  const { error } = await db.from("pending_actions").insert({
    id: commandId,
    shop_id: shop.id,
    action_type: "book_appointment",
    payload: {
      customer_name: booking.name,
      phone: booking.phone ?? "",
      email: booking.email,
      car_info: car.carInfo,
      service,
      iso_start_time: when.start.toISOString(),
      duration_minutes: minutes,
      // The owner saw this length and submitted it.
      duration_source: "owner",
      timezone: booking.zone,
      pin_notes: notes || null,
      lead_id: booking.leadId,
      ...(booking.customerId ? { customer_id: booking.customerId } : {}),
      ...(booking.quote ? { quote_id: booking.quote.id } : {}),
      ...(availability.summary ? { availability: availability.summary } : {}),
    },
    requested_by: user.id,
  })
  if (error) {
    // The same request may have landed a moment ago, from a second click.
    const landed = await prepared()
    if (landed) return landed
    console.error("[lead-booking] prepare failed:", error.code)
    return refuse(error.code === "42501" ? R.notAllowed : R.uncertain)
  }

  revalidatePath("/approvals")
  revalidatePath("/customers")
  revalidatePath("/dashboard")
  return { ok: true, approvalId: commandId }
}
