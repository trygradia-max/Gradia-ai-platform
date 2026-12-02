import type { PendingActionType } from "@/lib/types/database"

/**
 * Plain facts a proposal surface may show, read from the stored payload only.
 * Pure: no I/O, no prices, no inference. A missing field is null and is simply
 * not shown.
 */

type Payload = Record<string, unknown> | null | undefined

function text(value: unknown): string | null {
  if (typeof value !== "string") return null
  const t = value.replace(/\s+/g, " ").trim()
  return t || null
}

export type QuoteProposalView = {
  customerName: string | null
  phone: string | null
  vehicle: string | null
  services: string[]
  notes: string | null
}

export function readQuoteProposal(payload: Payload): QuoteProposalView {
  const p = payload ?? {}
  return {
    customerName: text(p.customer_name),
    phone: text(p.phone),
    vehicle: text(p.car_info),
    services: Array.isArray(p.services)
      ? p.services.map(text).filter((s): s is string => s !== null)
      : [],
    notes: text(p.notes),
  }
}

export type AppointmentChangeView = {
  customerName: string | null
  phone: string | null
  service: string | null
  /** ISO instants, or null when the proposal carries no exact time. */
  currentAt: string | null
  requestedAt: string | null
  /** The customer's own words for the new time. */
  requestedText: string | null
  reason: string | null
}

function iso(value: unknown): string | null {
  const t = text(value)
  return t && Number.isFinite(Date.parse(t)) ? t : null
}

export function readAppointmentChange(payload: Payload): AppointmentChangeView {
  const p = payload ?? {}
  return {
    customerName: text(p.customer_name),
    phone: text(p.phone),
    service: text(p.service),
    currentAt: iso(p.current_scheduled_at),
    requestedAt: iso(p.iso_new_start_time),
    requestedText: text(p.new_when),
    reason: text(p.reason),
  }
}

/**
 * What was written down with a proposal (a caller's ask, a drafter's reason).
 * It is shown as a note. It is never the decision log's "because" line, which
 * exists only where a decision row exists.
 */
export function proposalNote(type: PendingActionType, payload: Payload): string | null {
  const p = payload ?? {}
  switch (type) {
    case "create_lead":
    case "book_appointment":
      return text(p.pin_notes)
    case "create_quote":
      return text(p.notes)
    case "cancel_appointment":
    case "send_sms":
    case "send_email":
      return text(p.reason)
    case "reschedule_appointment":
      return text(p.new_when)
    default:
      return null
  }
}

/** Proposal types that can be edited in place. Everything else is reviewed as shown. */
const EDITABLE: ReadonlySet<PendingActionType> = new Set([
  "create_lead",
  "add_note",
  "book_appointment",
  "send_sms",
  "send_email",
])

export function hasProposalEditor(type: PendingActionType): boolean {
  return EDITABLE.has(type)
}
