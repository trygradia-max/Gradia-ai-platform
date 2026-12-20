import "server-only"

import { readShopZone } from "@/lib/data/proposal-context"
import { namesLead, recordedLeadLinkReason } from "@/lib/quote-lead-link"
import { formatPriceUsd } from "@/lib/service-pricing"
import { formatShortDate, formatTime } from "@/lib/shop-day"
import { requireShop } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import type { PendingActionRow, QuoteStatus } from "@/lib/types/database"

const D = STRINGS.pages.approvals.decided
const Q = STRINGS.pages.approvals.quote

export type DecisionLink = { label: string; href: string }

/**
 * What a decided proposal produced, read from the record it created. An approval
 * is not a result: without a recorded result the outcome is "unconfirmed", and a
 * result that cannot be read is said so, never assumed.
 */
export type DecisionOutcome =
  | { kind: "dropped"; decidedAt: string | null }
  | { kind: "unconfirmed"; decidedAt: string | null }
  | {
      kind: "result"
      decidedAt: string | null
      title: string
      facts: string[]
      links: DecisionLink[]
      /** The created record could not be read, or is gone, or Google Calendar did not follow. */
      note: string | null
      /** The note asks the owner to check something. */
      attention?: true
    }

type Decided = Pick<PendingActionRow, "id" | "action_type" | "status" | "result_id" | "payload" | "decided_at">

const customerLink = (id: string | null | undefined): DecisionLink[] =>
  id ? [{ label: STRINGS.pages.approvals.openCustomer, href: `/customers/${id}` }] : []

export async function readDecisionOutcome(pending: Decided): Promise<DecisionOutcome> {
  const shop = await requireShop()
  const db = await createClient()
  const zone = await readShopZone()
  const decidedAt = pending.decided_at
    ? `${formatShortDate(pending.decided_at, zone)}, ${formatTime(pending.decided_at, zone)}`
    : null

  if (pending.status === "rejected") return { kind: "dropped", decidedAt }
  if (pending.status !== "approved" || !pending.result_id) return { kind: "unconfirmed", decidedAt }

  const title = D.done[pending.action_type]
  const payload = pending.payload ?? {}
  const result = (facts: string[], links: DecisionLink[], note: string | null = null): DecisionOutcome => ({
    kind: "result", decidedAt, title, facts, links, note,
  })

  if (pending.action_type === "create_quote") {
    const { data, error } = await db
      .from("quotes")
      .select("id, customer_id, lead_id, total_cents, is_range, status")
      .eq("shop_id", shop.id)
      .eq("id", pending.result_id)
      .maybeSingle()
    const quotes: DecisionLink = { label: D.openQuotes, href: "/customers?tab=quotes" }
    if (error) return result([], [quotes], D.resultUnreadable)
    const q = data as { id: string; customer_id: string; lead_id: string | null; total_cents: number; is_range: boolean; status: QuoteStatus } | null
    if (!q) return result([], [quotes], D.resultGone)
    // Linked only when the draft and the lead point at each other, in this shop.
    const lead = q.lead_id
      ? await db
          .from("leads")
          .select("id, customer_name, quote_id")
          .eq("shop_id", shop.id)
          .eq("id", q.lead_id)
          .maybeSingle()
      : null
    if (lead?.error) return result([], [...customerLink(q.customer_id), quotes], D.resultUnreadable)
    const onLead = lead?.data as { customer_name: string; quote_id: string | null } | null | undefined
    const bothWays = Boolean(onLead && onLead.quote_id === q.id)
    // Why not: only what the approval recorded, or that the proposal named no lead. Never guessed.
    const reason = bothWays ? null : recordedLeadLinkReason(payload) ?? (namesLead(payload) ? null : "no_reference")
    const linkFact = bothWays && onLead
      ? D.quoteLead.linked(onLead.customer_name)
      : reason ? `${D.quoteLead.notLinked} ${D.quoteLead.reason[reason]}` : D.quoteLead.notLinked
    return result(
      [...(q.is_range ? [] : [formatPriceUsd(q.total_cents)]), Q.status[q.status] ?? q.status, linkFact],
      [...customerLink(q.customer_id), ...(bothWays ? [{ label: D.openPipeline, href: "/customers" }] : []), quotes]
    )
  }

  if (pending.action_type === "create_lead") {
    const { data, error } = await db
      .from("leads")
      .select("id, customer_id")
      .eq("shop_id", shop.id)
      .eq("id", pending.result_id)
      .maybeSingle()
    if (error) return result([], [], D.resultUnreadable)
    const lead = data as { customer_id: string | null } | null
    if (!lead) return result([], [], D.resultGone)
    return result([], lead.customer_id ? customerLink(lead.customer_id) : [{ label: STRINGS.pages.approvals.openCustomer, href: "/customers" }])
  }

  // Calendar changes: result_id is not always the appointment (a booking may record its lead),
  // so nothing is read back here; the calendar is the record.
  if (
    pending.action_type === "book_appointment" ||
    pending.action_type === "reschedule_appointment" ||
    pending.action_type === "cancel_appointment"
  ) {
    const sync = payload.calendar_sync as { status?: unknown } | null | undefined
    const calendarNote = sync?.status === "failed" || sync?.status === "unconfirmed"
      ? STRINGS.pages.approvals.calendarUnconfirmed[pending.action_type]
      : null
    const reconciliation = payload.reconciliation as { kind?: unknown } | null | undefined
    const customerNote = pending.action_type === "book_appointment" && reconciliation?.kind === "booking_customer_unverified"
      ? STRINGS.pages.approvals.bookingCustomerUnverified
      : null
    const note = [calendarNote, customerNote].filter(Boolean).join(" ") || null
    return { ...result([], [{ label: D.openCalendar, href: "/calendar" }], note), ...(note ? { attention: true as const } : {}) }
  }

  // Record changes and notes: link the customer the proposal named, when it named one.
  const named = typeof payload.customer_id === "string" ? payload.customer_id : null
  return result([], customerLink(named), D.resultFallback)
}
