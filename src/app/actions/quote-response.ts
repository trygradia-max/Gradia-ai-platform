"use server"

import { validQuoteReferences } from "@/lib/tenant-references"
import { stagingAvailability } from "@/lib/availability"
import { recordInteraction } from "@/lib/memory"
import { moveLeadToStage } from "@/lib/pipeline"
import { isQuoteExpired, quoteDurationMinutes, type QuotableService } from "@/lib/quotes"
import { checkRateLimit } from "@/lib/rate-limit"
import { formatDateTime, resolveTimeZone } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import { createServiceClient } from "@/lib/supabase/service"
import type { QuoteRow, ShopRow, VehicleSizeClass } from "@/lib/types/database"

/**
 * Public quote responses (CRM C3b) — the /q/[token] page's actions. The
 * token IS the auth (128-bit, unguessable, single quote scope); everything
 * runs under the service client with shop_id taken from the quote row.
 * No public request field is ever trusted for tenant linkage — the quote
 * row resolves shop/customer/lead server-side (P0-009).
 *
 * Book Now inherits the shop's EXISTING booking rule (resolved decision #3):
 *   - calendar_link → the page links out; nothing staged.
 *   - propose_booking (default) → accepting with a time stages the same
 *     `book_appointment` pending action the voice agent uses. Calendar
 *     writes stay HITL — the owner approves before anything lands.
 */

type QuoteWithShop = QuoteRow & {
  shops: Pick<ShopRow, "id" | "name" | "phone" | "location" | "owner_id" | "voice_config" | "timezone"> | null
  customers: { id: string; name: string | null; phone: string | null; email: string | null } | null
  vehicles: { year: number | null; make: string | null; model: string | null; color: string | null } | null
}

export async function loadPublicQuote(token: string) {
  if (!token || token.length < 16) return null
  const supabase = createServiceClient()
  const { data } = await supabase
    .from("quotes")
    .select(
      // The composite FK also checks the shop and customer. An unqualified
      // embed is ambiguous because quotes also has a vehicle_id-only FK.
      "id, shop_id, customer_id, lead_id, vehicle_id, status, viewed_at, line_items, total_cents, discount_cents, customer_note, valid_until, shops(name, phone, location, voice_config), customers(name), vehicles!quotes_vehicle_customer_consistency(year, make, model, color)"
    )
    .eq("public_token", token)
    .maybeSingle()
  const quote = data as unknown as (Pick<QuoteRow, "id" | "shop_id" | "customer_id" | "lead_id" | "vehicle_id" | "status" | "viewed_at" | "line_items" | "total_cents" | "discount_cents" | "customer_note" | "valid_until"> & {
    shops: Pick<ShopRow, "name" | "phone" | "location" | "voice_config"> | null
    customers: { name: string | null } | null
    vehicles: QuoteWithShop["vehicles"]
  }) | null
  if (!quote?.shops || !await validQuoteReferences(supabase, quote.shop_id, quote)) return null

  // Opening two tabs must not emit two first views. A late page load must
  // never move an accepted, declined or booked quote back to viewed.
  if (!quote.viewed_at && (quote.status === "sent" || quote.status === "viewed")) {
    const viewedAt = new Date().toISOString()
    const { data: viewed } = await supabase
      .from("quotes")
      .update({ viewed_at: viewedAt, status: "viewed", updated_at: viewedAt })
      .eq("id", quote.id)
      .eq("shop_id", quote.shop_id)
      .eq("public_token", token)
      .is("viewed_at", null)
      .in("status", ["sent", "viewed"])
      .select("id")
      .maybeSingle()
    if (viewed) {
      await recordInteraction(supabase, {
        shopId: quote.shop_id,
        customerId: quote.customer_id,
        channel: "note",
        role: "system",
        content: "Quote opened by the customer.",
        metadata: { kind: "quote", quote_id: quote.id, event: "viewed" },
      })
      quote.status = "viewed"
    } else {
      const { data: latest } = await supabase.from("quotes").select("status")
        .eq("id", quote.id).eq("shop_id", quote.shop_id).eq("public_token", token).maybeSingle()
      if (!latest) return null
      quote.status = latest.status
    }
  }

  // The server action returns just the public page fields. Keep contact
  // details, internal notes, wholesale prices and shop settings server-side.
  const config = quote.shops.voice_config
  return {
    shops: {
      name: quote.shops.name, phone: quote.shops.phone, location: quote.shops.location,
      voice_config: {
        booking_mode: config?.booking_mode,
        calendar_link: config?.booking_mode === "calendar_link" ? config.calendar_link : null,
      },
    },
    customers: quote.customers ? { name: quote.customers.name } : null,
    vehicles: quote.vehicles,
    status: quote.status,
    line_items: (quote.line_items ?? []).map(({ name, price_cents }) => ({ name, price_cents })),
    discount_cents: quote.discount_cents,
    total_cents: quote.total_cents,
    customer_note: quote.customer_note,
    valid_until: quote.valid_until,
    bookingStaged: quote.status === "accepted" && await hasStagedQuoteBooking(supabase, quote.shop_id, quote.id),
  }
}

export type QuoteResponseResult =
  | { ok: true; status: "accepted" | "declined"; bookingStaged: boolean }
  | { ok: false; error: string }

/** Has THIS quote already staged its booking approval? (Replay echo +
 *  exactly-once staging evidence; shop-scoped.) */
async function hasStagedQuoteBooking(
  supabase: ReturnType<typeof createServiceClient>,
  shopId: string,
  quoteId: string
): Promise<boolean> {
  const { data } = await supabase
    .from("pending_actions")
    .select("id")
    .eq("shop_id", shopId)
    .eq("action_type", "book_appointment")
    .eq("payload->>quote_id", quoteId)
    .in("status", ["pending", "edit_requested"])
    .limit(1)
  return ((data as { id: string }[] | null)?.length ?? 0) > 0
}

/** Booking length when a quote has no usable menu duration (the pre-existing
 *  fixed value). Labelled `duration_source: "default"` on the card. */
const DEFAULT_QUOTE_BOOKING_MINUTES = 120

/**
 * How long the accepted work takes, from the shop's CURRENT menu: each line
 * item's service duration (sized to the quote's vehicle when the service has
 * size-class durations), summed. Every line must resolve to a shop-scoped
 * service with a configured duration; otherwise a partial sum would understate
 * the job, so the existing default is used and labelled as such.
 */
async function quotedDurationMinutes(
  supabase: ReturnType<typeof createServiceClient>,
  quote: QuoteWithShop
): Promise<{ minutes: number; source: "menu" | "default" }> {
  const fallback = { minutes: DEFAULT_QUOTE_BOOKING_MINUTES, source: "default" as const }
  const ids = (quote.line_items ?? []).map((li) => li.service_id)
  if (ids.length === 0 || ids.some((id) => !id)) return fallback
  const { data: svcData } = await supabase
    .from("services")
    .select("id, name, duration_minutes, duration_by_size")
    .eq("shop_id", quote.shop_id)
    .in("id", [...new Set(ids as string[])])
  const services = (svcData as QuotableService[] | null) ?? []
  const quoted = ids.map((id) => services.find((s) => s.id === id))
  if (quoted.some((s) => !s || s.duration_minutes == null)) return fallback
  let sizeClass: VehicleSizeClass | null = null
  if (quote.vehicle_id) {
    const { data: veh } = await supabase
      .from("vehicles")
      .select("size_class")
      .eq("id", quote.vehicle_id)
      .eq("shop_id", quote.shop_id)
      .maybeSingle()
    sizeClass = (veh as { size_class: VehicleSizeClass | null } | null)?.size_class ?? null
  }
  const minutes = quoteDurationMinutes(quoted as QuotableService[], sizeClass)
  return minutes > 0 ? { minutes, source: "menu" } : fallback
}

export async function respondToQuote(
  token: string,
  response: "accept" | "decline",
  preferredIsoTime?: string | null
): Promise<QuoteResponseResult> {
  // Same token sanity-check as loadPublicQuote (L-3 parity, P0-009).
  if (!token || token.length < 16) {
    return { ok: false, error: STRINGS.quotePublic.invalidLink }
  }
  const supabase = createServiceClient()
  const { data } = await supabase
    .from("quotes")
    .select("*, shops(id, name, owner_id, voice_config, timezone), customers(id, name, phone, email)")
    .eq("public_token", token)
    .maybeSingle()
  const quote = data as QuoteWithShop | null
  if (!quote || !quote.shops || !await validQuoteReferences(supabase, quote.shop_id, quote)) return { ok: false, error: STRINGS.quotePublic.invalidLink }

  // Burst guard on the public money surface (P0-009). Fail-open by design
  // (lib/rate-limit.ts) — a limiter outage never blocks a real customer.
  const limit = await checkRateLimit(quote.shop_id, "quote_response")
  if (!limit.allowed) {
    console.warn(
      `[quote-response] rate limited — shop ${quote.shop_id} quote ${quote.id}`
    )
    return { ok: false, error: STRINGS.quotePublic.rateLimited }
  }

  // Server-enforced expiry at the mutation boundary (P0-009): a stale tab
  // opened before expiry cannot accept (or decline) a dead price. Zero side
  // effects on refusal. Expiry binds at the CUSTOMER-facing moment only — an
  // owner approving an already-accepted quote's booking is not re-gated.
  if (isQuoteExpired(quote.valid_until)) {
    console.warn(
      `[quote-response] expired ${response} refused — quote ${quote.id} shop ${quote.shop_id} valid_until ${quote.valid_until}`
    )
    return { ok: false, error: STRINGS.quotePublic.expiredRefusal }
  }

  const nextStatus = response === "accept" ? "accepted" : "declined"

  // Replay echo: a double-click / stale tab repeating the SAME response is
  // harmless — report the standing state, mutate nothing, stage nothing.
  if (quote.status === nextStatus) {
    const bookingStaged =
      response === "accept" &&
      (await hasStagedQuoteBooking(supabase, quote.shop_id, quote.id))
    return { ok: true, status: nextStatus, bookingStaged }
  }
  if (quote.status === "draft") return { ok: false, error: STRINGS.quotePublic.notReady }
  if (quote.status !== "sent" && quote.status !== "viewed") {
    return { ok: false, error: STRINGS.quotePublic.alreadyDecided }
  }

  // Atomic transition claim: only the request that actually flips
  // sent/viewed → accepted/declined runs the side effects below, so a
  // concurrent double-submit can never stage two booking cards.
  const now = new Date().toISOString()
  const { data: claimedRows, error: claimErr } = await supabase
    .from("quotes")
    .update({ status: nextStatus, responded_at: quote.responded_at ?? now, updated_at: now })
    .eq("id", quote.id)
    .eq("shop_id", quote.shop_id)
    .in("status", ["sent", "viewed"])
    .select("id")
  if (claimErr) {
    console.error(
      `[quote-response] status update failed — quote ${quote.id} shop ${quote.shop_id}: ${claimErr.message}`
    )
    return { ok: false, error: STRINGS.quotePublic.saveFailed }
  }
  if (!claimedRows || claimedRows.length === 0) {
    // Lost a race — echo whatever actually landed.
    const { data: current } = await supabase
      .from("quotes")
      .select("status")
      .eq("id", quote.id)
      .maybeSingle()
    const landed = (current as { status: QuoteRow["status"] } | null)?.status
    if (landed === nextStatus) {
      const bookingStaged =
        response === "accept" &&
        (await hasStagedQuoteBooking(supabase, quote.shop_id, quote.id))
      return { ok: true, status: nextStatus, bookingStaged }
    }
    return { ok: false, error: STRINGS.quotePublic.alreadyDecided }
  }

  await recordInteraction(supabase, {
    shopId: quote.shop_id,
    customerId: quote.customer_id,
    channel: "note",
    role: "customer",
    content:
      response === "accept"
        ? "Quote accepted by the customer."
        : "Quote declined by the customer.",
    metadata: { kind: "quote", quote_id: quote.id, event: nextStatus },
  })

  // Pipeline auto-move (C2, in code): decline → lost; accept keeps the card
  // hot (next_action_at = now) until the booking is approved → booked.
  if (quote.lead_id) {
    if (response === "decline") {
      await moveLeadToStage(supabase, quote.shop_id, quote.lead_id, "lost", {
        by: "system",
        lostReason: "other",
      })
    } else {
      const { error } = await supabase
        .from("leads")
        .update({ next_action_at: now })
        .eq("id", quote.lead_id)
        .eq("shop_id", quote.shop_id)
      if (error) console.warn("[quote-response] nudge skipped (pre-C1?):", error.message)
    }
  }

  if (response === "decline") {
    return { ok: true, status: "declined", bookingStaged: false }
  }

  // Book Now — stage the booking for owner approval when a time was picked.
  let bookingStaged = false
  let stagingIssue: "no_phone" | "staging_failed" | null = null
  const start = preferredIsoTime ? new Date(preferredIsoTime) : null
  if (start && !Number.isNaN(start.getTime())) {
    if (!quote.customers?.phone) {
      stagingIssue = "no_phone"
    } else {
      const serviceNames = (quote.line_items ?? [])
        .map((li) => li.name)
        .filter(Boolean)
        .join(" + ")
      // P0-004 advisory snapshot: the customer picked this time, the owner
      // decides — the card shows any conflict, and the executor re-checks
      // authoritatively at approve time.
      const duration = await quotedDurationMinutes(supabase, quote)
      const availability = await stagingAvailability(supabase, quote.shop_id, {
        start,
        end: new Date(start.getTime() + duration.minutes * 60_000),
        path: "stage:quote_accept",
      })
      const { data: pending, error } = await supabase
        .from("pending_actions")
        .insert({
          shop_id: quote.shop_id,
          action_type: "book_appointment",
          payload: {
            customer_name: quote.customers.name ?? "Quote customer",
            phone: quote.customers.phone,
            car_info: null,
            service: serviceNames || "Quoted work",
            iso_start_time: start.toISOString(),
            duration_minutes: duration.minutes,
            duration_source: duration.source,
            timezone: null,
            email: quote.customers.email,
            pin_notes: `Booked from quote — total ${quote.total_cents / 100}`,
            source: "quote_page",
            // P0-009: server-resolved refs the executor re-validates
            // (shop-scoped) to reuse the quote's EXISTING lead.
            quote_id: quote.id,
            lead_id: quote.lead_id,
            ...(availability.summary ? { availability: availability.summary } : {}),
          },
          requested_by: quote.shops.owner_id,
        })
        .select("id")
        .single()
      if (!error && pending) bookingStaged = true
      else stagingIssue = "staging_failed"
      if (error) {
        console.error(
          `[quote-response] booking staging failed — quote ${quote.id} shop ${quote.shop_id}: ${error.message}`
        )
      }
    }
  }

  // P0-009: never a silent drop — the customer accepted and asked for a
  // time we could not stage; the owner learns it from the timeline.
  if (stagingIssue && start) {
    const asked = formatDateTime(start, resolveTimeZone(quote.shops.timezone).zone, { withZone: true })
    console.warn(
      `[quote-response] acceptance without booking (${stagingIssue}) — quote ${quote.id} shop ${quote.shop_id}`
    )
    await recordInteraction(supabase, {
      shopId: quote.shop_id,
      customerId: quote.customer_id,
      channel: "note",
      role: "system",
      content:
        stagingIssue === "no_phone"
          ? `Customer accepted and asked for ${asked}, but no phone is on file — no booking was staged. Reach out to schedule.`
          : `Customer accepted and asked for ${asked}, but staging the booking failed — no booking was staged. Reach out to schedule.`,
      metadata: {
        kind: "quote",
        quote_id: quote.id,
        event: "accepted_no_booking",
        reason: stagingIssue,
        // The booking form starts from the time they asked for.
        asked_for: start.toISOString(),
      },
    })
  }

  return { ok: true, status: "accepted", bookingStaged }
}
