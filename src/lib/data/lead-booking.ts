import "server-only"

import type { SupabaseClient } from "@supabase/supabase-js"

import { normalizeEmail, normalizePhone } from "@/lib/customers"
import { connectionStatus } from "@/lib/data/connections"
import { bookingCar, bookingChoices, isBookableQuote, suggestedChoice, type BookingChoice } from "@/lib/lead-booking"
import { resolveTimeZone } from "@/lib/shop-day"
import type { CustomerRow, LeadRow, QuoteRow, ServiceRow, ShopRow } from "@/lib/types/database"
import { vehiclesByCustomerIds } from "@/lib/vehicles"

/**
 * Whether this lead already has a job on the calendar or a booking card waiting. A read
 * that failed is "unreadable": showing it as "none" would invite a second booking.
 */
export type LeadBookingState =
  | { kind: "none" }
  | { kind: "waiting"; approvalId: string }
  | { kind: "booked"; appointmentId: string; scheduledAt: string }
  | { kind: "unreadable" }

export async function readLeadBookingState(db: SupabaseClient, shopId: string, leadId: string): Promise<LeadBookingState> {
  const [jobs, cards] = await Promise.all([
    // A cancelled job is deleted, so any row here is a job that stands.
    db
      .from("appointments")
      .select("id, scheduled_at")
      .eq("shop_id", shopId)
      .eq("lead_id", leadId)
      .order("scheduled_at", { ascending: false })
      .limit(1),
    db
      .from("pending_actions")
      .select("id")
      .eq("shop_id", shopId)
      .eq("action_type", "book_appointment")
      .in("status", ["pending", "edit_requested"])
      .eq("payload->>lead_id", leadId)
      .order("created_at", { ascending: false })
      .limit(1),
  ])
  if (jobs.error || cards.error) {
    console.error("[data/lead-booking] state read failed:", jobs.error?.message ?? cards.error?.message)
    return { kind: "unreadable" }
  }
  const job = (jobs.data as { id: string; scheduled_at: string }[] | null)?.[0]
  if (job) return { kind: "booked", appointmentId: job.id, scheduledAt: job.scheduled_at }
  const card = (cards.data as { id: string }[] | null)?.[0]
  return card ? { kind: "waiting", approvalId: card.id } : { kind: "none" }
}

export type LeadBookingContext = {
  leadId: string
  customerId: string | null
  name: string
  /** Only destinations the approval step can match to a customer. */
  phone: string | null
  email: string | null
  car: ReturnType<typeof bookingCar>
  quote: { id: string; totalCents: number } | null
  choices: BookingChoice[]
  suggested: string
  state: LeadBookingState
  zone: string
  calendarConnected: boolean
}

export type LeadBookingRead =
  | { status: "ok"; booking: LeadBookingContext }
  | { status: "missing" }
  | { status: "unreadable" }

type BookableLead = Pick<LeadRow, "id" | "customer_id" | "customer_name" | "phone" | "car_info" | "vehicle_id" | "pin_notes"> & {
  quote_id: string | null
}

/** Everything the booking form shows and the booking action re-checks, read from the lead itself. */
export async function readLeadBooking(db: SupabaseClient, shopId: string, leadId: string): Promise<LeadBookingRead> {
  const leadRes = await db
    .from("leads")
    .select("id, customer_id, customer_name, phone, car_info, vehicle_id, pin_notes, quote_id")
    .eq("id", leadId)
    .eq("shop_id", shopId)
    .maybeSingle()
  if (leadRes.error) {
    console.error("[data/lead-booking] lead read failed:", leadRes.error.message)
    return { status: "unreadable" }
  }
  const lead = leadRes.data as BookableLead | null
  if (!lead) return { status: "missing" }

  const none = { data: null, error: null }
  const [shopRes, servicesRes, customerRes, quoteRes, vehicles, state] = await Promise.all([
    db.from("shops").select("timezone, aurinko_access_token_enc, aurinko_account_id").eq("id", shopId).maybeSingle(),
    db
      .from("services")
      .select("id, name, duration_minutes, duration_by_size, active")
      .eq("shop_id", shopId)
      .order("created_at", { ascending: true }),
    lead.customer_id
      ? db.from("customers").select("id, name, phone, email").eq("id", lead.customer_id).eq("shop_id", shopId).maybeSingle()
      : none,
    lead.quote_id
      ? db.from("quotes").select("id, status, lead_id, customer_id, line_items, total_cents").eq("id", lead.quote_id).eq("shop_id", shopId).maybeSingle()
      : none,
    vehiclesByCustomerIds(db, shopId, lead.customer_id ? [lead.customer_id] : []),
    readLeadBookingState(db, shopId, lead.id),
  ])
  const failed = shopRes.error ?? servicesRes.error ?? customerRes.error ?? quoteRes.error
  if (failed || !shopRes.data) {
    console.error("[data/lead-booking] context read failed:", failed?.message ?? "shop not returned")
    return { status: "unreadable" }
  }

  const shop = shopRes.data as Pick<ShopRow, "timezone" | "aurinko_access_token_enc" | "aurinko_account_id">
  const services = (servicesRes.data as Pick<ServiceRow, "id" | "name" | "duration_minutes" | "duration_by_size" | "active">[] | null) ?? []
  // The customer's own record wins: the approval step finds the customer by these.
  const customer = customerRes.data as Pick<CustomerRow, "id" | "name" | "phone" | "email"> | null
  const row = quoteRes.data as Pick<QuoteRow, "id" | "status" | "lead_id" | "customer_id" | "line_items" | "total_cents"> | null
  const quote = row && row.lead_id === lead.id && row.customer_id === lead.customer_id && isBookableQuote(row.status) ? row : null
  const car = bookingCar(vehicles.get(lead.customer_id ?? "") ?? [], lead)
  const choices = bookingChoices(services, car.size, quote)

  return {
    status: "ok",
    booking: {
      leadId: lead.id,
      customerId: customer?.id ?? null,
      name: customer?.name?.trim() || lead.customer_name,
      phone: normalizePhone(customer ? customer.phone : lead.phone),
      email: normalizeEmail(customer?.email),
      car,
      quote: quote ? { id: quote.id, totalCents: quote.total_cents } : null,
      choices,
      suggested: suggestedChoice(choices, services, lead.pin_notes),
      state,
      zone: resolveTimeZone(shop.timezone).zone,
      calendarConnected: connectionStatus(shop).calendar.connected,
    },
  }
}
