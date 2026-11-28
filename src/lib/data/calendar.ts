/**
 * Calendar page data (CRM C4b). The jobs for a range of local days, with the
 * fields the grid, the day list, and the job card need. Pre-C1 rows surface
 * with derived status (confirmed_at → confirmed, else booked) so the page
 * works before the founder applies the migration.
 *
 * The range is local calendar days from the URL; the query window is wide
 * enough for any browser zone (see `calendar-view.ts`). Open approvals are
 * read-only context: the calendar links to Approvals and never approves,
 * stages, or sends anything itself.
 */

import {
  queryWindowFor,
  rangeDays,
  resolveCalendarParams,
  type CalendarSearchParams,
  type CalendarView,
  type DayKey,
} from "@/lib/calendar-view"
import { createClient } from "@/lib/supabase/server"
import { requireShop } from "@/lib/shop"
import { readWorkingHours, type WorkingHours } from "@/lib/working-hours"
import { describeVehicle, vehiclesByCustomerIds } from "@/lib/vehicles"
import type {
  AppointmentRow,
  JobPaymentStatus,
  JobStatus,
  ShopRow,
} from "@/lib/types/database"

export type CalendarJob = {
  id: string
  scheduledAt: string
  durationMinutes: number
  status: JobStatus
  paymentStatus: JobPaymentStatus
  serviceName: string | null
  customerId: string | null
  customerName: string | null
  customerPhone: string | null
  vehicle: string | null
  locationType: "shop" | "mobile"
  address: Record<string, unknown> | null
  travelFeeCents: number | null
  accessNotes: Record<string, unknown> | null
  weatherFlag: boolean
  bay: string | null
  keyTag: string | null
  internalNote: string | null
  isBlock: boolean
  confirmed: boolean
}

/** What an open approval would do, in owner terms. */
export type CalendarPendingKind = "text" | "email" | "reschedule" | "cancel" | "booking"

/** Known system purposes of a staged customer message (payload `source`). */
export type CalendarMessagePurpose =
  | "heads_up"
  | "reminder"
  | "confirmation"
  | "booking_confirmation"

/** An open approval, reduced to labels and references — never a message
 *  body, phone number, or email address. */
export type CalendarPendingItem = {
  id: string
  kind: CalendarPendingKind
  purpose: CalendarMessagePurpose | null
  customerName: string | null
  /** Proposed start of a booking proposal; null for everything else. */
  startIso: string | null
  serviceName: string | null
}

export type CalendarApprovals =
  | {
      status: "ok"
      /** Open approvals about a job in this range, newest first. */
      byJob: Record<string, CalendarPendingItem[]>
      /** Booking proposals whose proposed start falls in this range. */
      proposedBookings: CalendarPendingItem[]
      /** The read hit its row cap; Approvals may hold more. */
      partial: boolean
    }
  /** The read failed: nothing is claimed either way. */
  | { status: "unavailable" }

export type CalendarRange = {
  view: CalendarView
  anchor: DayKey
  /** False when the URL named no valid day (see resolveCalendarParams). */
  explicit: boolean
  /** The local days on screen, in order. */
  days: DayKey[]
  jobs: CalendarJob[]
  /** The job read hit its row cap; some jobs in range are not shown. */
  jobsTruncated: boolean
  /** Per-day working hours (shops.settings.calendar.working_hours) —
   *  drives the over-capacity warning; closed days = 0 capacity. */
  workingHours: WorkingHours
  approvals: CalendarApprovals
}

/** Monday 00:00 of the week containing `d`, in the runtime's zone. Used by
 *  Home's money card; the calendar itself works in local day keys. */
export function startOfWeek(d: Date): Date {
  const out = new Date(d)
  out.setHours(0, 0, 0, 0)
  const day = out.getDay() // 0 Sun … 6 Sat
  const diff = day === 0 ? -6 : 1 - day // weeks start Monday
  out.setDate(out.getDate() + diff)
  return out
}

const JOB_LIMIT = 400
const OPEN_APPROVAL_LIMIT = 300

const PENDING_KIND: Record<string, CalendarPendingKind> = {
  send_sms: "text",
  send_email: "email",
  reschedule_appointment: "reschedule",
  cancel_appointment: "cancel",
  book_appointment: "booking",
}

const MESSAGE_PURPOSE: Record<string, CalendarMessagePurpose> = {
  job_reschedule: "heads_up",
  appointment_reminder: "reminder",
  appointment_confirm: "confirmation",
  booking_confirmation: "booking_confirmation",
}

type OpenApprovalRow = {
  id: string
  action_type: string
  appointment_id: string | null
  source: string | null
  customer_name: string | null
  iso_start_time: string | null
  service: string | null
}

const clean = (v: string | null | undefined): string | null => {
  const t = typeof v === "string" ? v.trim() : ""
  return t ? t : null
}

/** Pure: file open approvals under this range's jobs and days. */
export function groupOpenApprovals(
  rows: OpenApprovalRow[],
  jobIds: Set<string>,
  window: { fromIso: string; toIso: string },
  limitHit: boolean
): CalendarApprovals {
  const byJob: Record<string, CalendarPendingItem[]> = {}
  const proposedBookings: CalendarPendingItem[] = []
  const fromMs = Date.parse(window.fromIso)
  const toMs = Date.parse(window.toIso)

  for (const row of rows) {
    const kind = PENDING_KIND[row.action_type]
    if (!kind) continue
    const item: CalendarPendingItem = {
      id: row.id,
      kind,
      purpose: kind === "text" || kind === "email" ? (MESSAGE_PURPOSE[row.source ?? ""] ?? null) : null,
      customerName: clean(row.customer_name),
      startIso: null,
      serviceName: clean(row.service),
    }
    if (kind === "booking") {
      const startMs = row.iso_start_time ? Date.parse(row.iso_start_time) : Number.NaN
      if (Number.isNaN(startMs) || startMs < fromMs || startMs >= toMs) continue
      proposedBookings.push({ ...item, startIso: new Date(startMs).toISOString() })
      continue
    }
    const jobId = row.appointment_id
    if (!jobId || !jobIds.has(jobId)) continue
    ;(byJob[jobId] ??= []).push(item)
  }

  proposedBookings.sort((a, b) => (a.startIso ?? "").localeCompare(b.startIso ?? ""))
  return { status: "ok", byJob, proposedBookings, partial: limitHit }
}

async function loadOpenApprovals(
  supabase: Awaited<ReturnType<typeof createClient>>,
  shopId: string,
  jobIds: Set<string>,
  window: { fromIso: string; toIso: string }
): Promise<CalendarApprovals> {
  // Labels and references only: the select names each payload field it
  // needs, so message bodies and contact details never reach the page.
  const { data, error } = await supabase
    .from("pending_actions")
    .select(
      "id, action_type, appointment_id:payload->>appointment_id, source:payload->>source, customer_name:payload->>customer_name, iso_start_time:payload->>iso_start_time, service:payload->>service"
    )
    .eq("shop_id", shopId)
    .in("status", ["pending", "edit_requested"])
    .in("action_type", Object.keys(PENDING_KIND))
    .order("created_at", { ascending: false })
    .limit(OPEN_APPROVAL_LIMIT)
  if (error) {
    console.error("[data/calendar] open approvals read failed:", error.message)
    return { status: "unavailable" }
  }
  const rows = (data as OpenApprovalRow[] | null) ?? []
  return groupOpenApprovals(rows, jobIds, window, rows.length >= OPEN_APPROVAL_LIMIT)
}

export async function loadCalendar(params: CalendarSearchParams): Promise<CalendarRange> {
  const shop = await requireShop()
  const supabase = await createClient()

  // The server's UTC date is only a fallback: the browser moves a range the
  // URL did not name to its own local today.
  const { view, anchor, explicit } = resolveCalendarParams(
    params,
    new Date().toISOString().slice(0, 10)
  )
  const days = rangeDays(view, anchor)
  const window = queryWindowFor(days)

  const { data, error } = await supabase
    .from("appointments")
    .select("*, customer:customers(id, name, phone)")
    .eq("shop_id", shop.id)
    .gte("scheduled_at", window.fromIso)
    .lt("scheduled_at", window.toIso)
    .order("scheduled_at", { ascending: true })
    .limit(JOB_LIMIT)
  if (error) throw new Error(error.message)

  type Row = AppointmentRow & {
    customer: { id: string; name: string | null; phone: string | null } | null
  }
  const rows = (data as Row[] | null) ?? []

  const customerIds = rows
    .map((r) => r.customer_id)
    .filter((id): id is string => Boolean(id))
  const vehicles = await vehiclesByCustomerIds(supabase, shop.id, customerIds)

  const { data: shopRow } = await supabase
    .from("shops")
    .select("settings")
    .eq("id", shop.id)
    .maybeSingle()
  const workingHours = readWorkingHours(
    (shopRow as Pick<ShopRow, "settings"> | null)?.settings
  )

  const jobs: CalendarJob[] = rows.map((r) => ({
    id: r.id,
    scheduledAt: r.scheduled_at,
    durationMinutes: r.duration_minutes ?? 90,
    status: r.status ?? (r.confirmed_at ? "confirmed" : "booked"),
    paymentStatus: r.payment_status ?? "unpaid",
    serviceName: r.service_name,
    customerId: r.customer_id,
    customerName: r.customer?.name ?? null,
    customerPhone: r.customer?.phone ?? null,
    vehicle: r.customer_id
      ? describeVehicle(vehicles.get(r.customer_id)?.[0])
      : null,
    locationType: r.location_type ?? "shop",
    address: r.address ?? null,
    travelFeeCents: r.travel_fee_cents ?? null,
    accessNotes: r.access_notes ?? null,
    weatherFlag: r.weather_flag ?? false,
    bay: typeof r.access_notes?.bay === "string" ? (r.access_notes.bay as string) : null,
    keyTag: r.key_tag ?? null,
    internalNote: r.internal_note ?? null,
    isBlock: r.internal_note === "[block-time]",
    confirmed: Boolean(r.confirmed_at),
  }))

  const approvals = await loadOpenApprovals(
    supabase,
    shop.id,
    new Set(jobs.map((j) => j.id)),
    window
  )

  return {
    view,
    anchor,
    explicit,
    days,
    jobs,
    jobsTruncated: rows.length >= JOB_LIMIT,
    workingHours,
    approvals,
  }
}
