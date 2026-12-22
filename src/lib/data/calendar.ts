/**
 * Calendar page data (CRM C4b). One week of jobs with the fields the grid,
 * the day list, and the job card need. Pre-C1 rows surface with derived
 * status (confirmed_at → confirmed, else booked) so the page works before
 * the founder applies the migration.
 */

import { createClient } from "@/lib/supabase/server"
import { requireShop } from "@/lib/shop"
import { parseDateKey, shopDate, weekOfKey, type DateKey } from "@/lib/shop-day"
import { readShopTimeZone } from "@/lib/shop-time-zone"
import { readWorkingHours, type WorkingHours } from "@/lib/working-hours"
import { describeVehicle, leadVehicle, vehiclesByCustomerIds } from "@/lib/vehicles"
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
  /** Only approval-created jobs expect a Google event. Keep provider IDs server-side. */
  calendarLinkMissing?: boolean
}

export type CalendarDay = { key: DateKey; startIso: string; endIso: string }

export type CalendarWeek = {
  weekStartIso: string
  /** Monday of the week, as a calendar date in the shop's zone. */
  weekKey: DateKey
  /** Seven shop-local days (23 or 25 hours on a DST change). */
  days: CalendarDay[]
  /** Today's date in the shop's zone when the page was read. */
  todayKey: DateKey
  /** Every day, time, drop and block on the page uses this zone. */
  zone: string
  zoneLabel: string
  zoneConfirmed: boolean
  /** No usable zone is stored, so UTC is used and said. */
  zoneFallback: boolean
  jobs: CalendarJob[]
  /** Per-day working hours (shops.settings.calendar.working_hours) —
   *  drives the over-capacity warning; closed days = 0 capacity. */
  workingHours: WorkingHours
}

/** Server-local week start. Not used by the Calendar (which reads the shop's
 *  zone, see loadCalendarWeek); kept for the legacy today-money reader. */
export function startOfWeek(d: Date): Date {
  const out = new Date(d)
  out.setHours(0, 0, 0, 0)
  const day = out.getDay() // 0 Sun … 6 Sat
  const diff = day === 0 ? -6 : 1 - day // weeks start Monday
  out.setDate(out.getDate() + diff)
  return out
}

export async function loadCalendarWeek(weekParam?: string): Promise<CalendarWeek> {
  const shop = await requireShop()
  const supabase = await createClient()

  // The shop's zone decides which instants make up "this week", so the server
  // clock (UTC) and the viewer's device clock never change the window.
  const { data: shopRow, error: shopError } = await supabase
    .from("shops")
    .select("timezone, settings")
    .eq("id", shop.id)
    .maybeSingle()
  if (shopError) throw new Error(shopError.message)
  const shopFields = shopRow as Pick<ShopRow, "timezone" | "settings"> | null
  const tz = readShopTimeZone(shopFields)
  const todayKey = shopDate(new Date(), tz.zone)
  const anchorKey = parseDateKey(weekParam) ? weekParam!.trim() : todayKey
  const week = weekOfKey(anchorKey, tz.zone)
  const weekStart = week[0].start
  const weekEnd = week[6].end

  const { data, error } = await supabase
    .from("appointments")
    .select("*, customer:customers(id, name, phone)")
    .eq("shop_id", shop.id)
    .gte("scheduled_at", weekStart.toISOString())
    .lt("scheduled_at", weekEnd.toISOString())
    .order("scheduled_at", { ascending: true })
    .limit(400)
  if (error) throw new Error(error.message)

  type Row = AppointmentRow & {
    customer: { id: string; name: string | null; phone: string | null } | null
  }
  const rows = (data as Row[] | null) ?? []

  const customerIds = rows
    .map((r) => r.customer_id)
    .filter((id): id is string => Boolean(id))
  const vehicles = await vehiclesByCustomerIds(supabase, shop.id, customerIds)

  const workingHours = readWorkingHours(shopFields?.settings)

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
      ? describeVehicle(leadVehicle(vehicles.get(r.customer_id), { vehicle_id: r.vehicle_id }))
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
    calendarLinkMissing: Boolean(r.pending_action_id) && r.internal_note !== "[block-time]" &&
      (!r.aurinko_calendar_id?.trim() || !r.aurinko_event_id?.trim()),
  }))

  return {
    weekStartIso: weekStart.toISOString(),
    weekKey: week[0].key,
    days: week.map((d) => ({ key: d.key, startIso: d.start.toISOString(), endIso: d.end.toISOString() })),
    todayKey,
    zone: tz.zone,
    zoneLabel: tz.label,
    zoneConfirmed: tz.confirmed,
    zoneFallback: tz.fallback,
    jobs,
    workingHours,
  }
}
