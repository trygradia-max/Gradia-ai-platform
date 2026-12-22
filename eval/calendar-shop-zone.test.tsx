import { createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  shopRow: { timezone: "America/Los_Angeles", settings: {} } as Record<string, unknown> | null,
  apptFilters: [] as [string, string, unknown][],
  rows: [] as Record<string, unknown>[],
}))

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock("next/link", () => ({ default: ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => createElement("a", { href, className }, children) }))
vi.mock("sonner", () => ({ toast: { success: () => {}, error: () => {} } }))
vi.mock("@/app/actions/jobs", () => ({ blockTime: vi.fn(), rescheduleJob: vi.fn(), setJobStatus: vi.fn() }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-a", name: "Synthetic A" }) }))
vi.mock("@/lib/vehicles", () => ({ vehiclesByCustomerIds: async () => new Map(), describeVehicle: () => null }))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const chain: Record<string, unknown> = {}
      for (const m of ["select", "order", "limit"]) chain[m] = () => chain
      for (const m of ["eq", "gte", "lt"]) chain[m] = (col: string, v: unknown) => {
        if (table === "appointments") h.apptFilters.push([m, col, v])
        return chain
      }
      chain.maybeSingle = async () => ({ data: h.shopRow, error: null })
      chain.then = (resolve: (r: unknown) => unknown) => resolve({ data: h.rows, error: null })
      return chain
    },
  }),
}))

import { CalendarWeekView } from "@/components/gradia/calendar-week"
import { loadCalendarWeek, type CalendarJob, type CalendarWeek } from "@/lib/data/calendar"
import { DEFAULT_WORKING_HOURS } from "@/lib/working-hours"
import { weekOfKey, shopDate } from "@/lib/shop-day"
import { readShopTimeZone } from "@/lib/shop-time-zone"

beforeEach(() => {
  h.shopRow = { timezone: "America/Los_Angeles", settings: {} }
  h.apptFilters = []
  h.rows = []
})

const job = (id: string, scheduledAt: string, over: Partial<CalendarJob> = {}): CalendarJob => ({
  id, scheduledAt, durationMinutes: 60, status: "confirmed", paymentStatus: "unpaid", serviceName: "Fictional Wash",
  customerId: null, customerName: `Customer ${id}`, customerPhone: null, vehicle: null, locationType: "shop", address: null,
  travelFeeCents: null, accessNotes: null, weatherFlag: false, bay: null, keyTag: null, internalNote: null, isBlock: false,
  confirmed: true, ...over,
})

function week(zone: string, anyDay: string, jobs: CalendarJob[], settings: Record<string, unknown> = {}): CalendarWeek {
  const tz = readShopTimeZone({ timezone: zone, settings })
  const days = weekOfKey(anyDay, tz.zone)
  return {
    weekStartIso: days[0].start.toISOString(),
    weekKey: days[0].key,
    days: days.map((d) => ({ key: d.key, startIso: d.start.toISOString(), endIso: d.end.toISOString() })),
    todayKey: anyDay,
    zone: tz.zone,
    zoneLabel: tz.label,
    zoneConfirmed: tz.confirmed,
    zoneFallback: tz.fallback,
    jobs,
    workingHours: DEFAULT_WORKING_HOURS,
  }
}

const render = (w: CalendarWeek) => renderToStaticMarkup(createElement(CalendarWeekView, { initial: w }))
/** The mobile list: "<day heading>…" sections in drive order. */
function mobileSections(html: string): Record<string, string> {
  const out: Record<string, string> = {}
  const list = html.slice(html.lastIndexOf('class="space-y-6 lg:hidden"'))
  for (const m of list.matchAll(/<section[^>]*><p[^>]*>([^<]+)<\/p>([\s\S]*?)<\/section>/g)) out[m[1]] = m[2]
  return out
}

describe("Calendar reads the week in the shop's zone", () => {
  it("flags incomplete approval links without exposing calendar IDs or flagging manual jobs and blocks", async () => {
    const linked = { pending_action_id: "action-private", aurinko_calendar_id: "cal-private", aurinko_event_id: "event-private" }
    h.rows = [
      { ...linked, id: "linked" },
      { ...linked, id: "missing", aurinko_event_id: " " },
      { ...linked, id: "partial", aurinko_calendar_id: null },
      { id: "manual" },
      { id: "block", pending_action_id: "action-private", internal_note: "[block-time]" },
    ]
    const { jobs } = await loadCalendarWeek("2026-12-21")
    expect(jobs.filter((j) => j.calendarLinkMissing).map((j) => j.id)).toEqual(["missing", "partial"])
    expect(JSON.stringify(jobs)).not.toContain("-private")
  })
  it("queries exactly the shop-local Monday-to-Monday window, not the server's", async () => {
    const w = await loadCalendarWeek("2026-12-02")
    expect(w.weekKey).toBe("2026-11-30")
    expect(w.zone).toBe("America/Los_Angeles")
    expect(h.apptFilters).toContainEqual(["gte", "scheduled_at", "2026-11-30T08:00:00.000Z"])
    expect(h.apptFilters).toContainEqual(["lt", "scheduled_at", "2026-12-07T08:00:00.000Z"])
    expect(h.apptFilters).toContainEqual(["eq", "shop_id", "shop-a"])
  })
  it("a DST week is 167 hours and still starts and ends at local midnight", async () => {
    const w = await loadCalendarWeek("2026-03-08")
    expect(w.days).toHaveLength(7)
    expect(w.days[0].startIso).toBe("2026-03-02T08:00:00.000Z")
    expect(w.days[6].endIso).toBe("2026-03-09T07:00:00.000Z")
  })
  it("an invalid week parameter falls back to the shop's today, never a server-zone parse", async () => {
    const w = await loadCalendarWeek("not-a-date")
    expect(w.days.map((d) => d.key)).toContain(shopDate(new Date(), "America/Los_Angeles"))
  })
  it("a legacy unconfirmed shop says so; an unusable zone falls back to UTC and says so", async () => {
    h.shopRow = { timezone: "America/New_York", settings: {} }
    expect(await loadCalendarWeek("2026-12-02")).toMatchObject({ zone: "America/New_York", zoneConfirmed: false, zoneFallback: false })
    h.shopRow = { timezone: "", settings: {} }
    expect(await loadCalendarWeek("2026-12-02")).toMatchObject({ zone: "UTC", zoneFallback: true })
  })
})

describe("Calendar shows each job on the shop's day and clock", () => {
  // 11:30 PM Wednesday in Los Angeles is 2:30 AM Thursday in New York.
  const late = job("late", "2026-12-03T07:30:00.000Z")
  it("Pacific shop: Wednesday, 11:30 PM", () => {
    const sections = mobileSections(render(week("America/Los_Angeles", "2026-12-02", [late])))
    expect(Object.keys(sections)).toEqual(["Wednesday, Dec 2"])
    expect(sections["Wednesday, Dec 2"]).toContain("11:30 PM")
  })
  it("Eastern shop: the same stored instant is Thursday, 2:30 AM", () => {
    const sections = mobileSections(render(week("America/New_York", "2026-12-02", [late])))
    expect(Object.keys(sections)).toEqual(["Thursday, Dec 3"])
    expect(sections["Thursday, Dec 3"]).toContain("2:30 AM")
  })
  it("across spring-forward the Sunday job keeps its local hour", () => {
    const sunday = job("sun", "2026-03-08T17:00:00.000Z") // 10:00 AM PDT
    const sections = mobileSections(render(week("America/Los_Angeles", "2026-03-08", [sunday])))
    expect(sections["Sunday, Mar 8"]).toContain("10:00 AM")
  })
  it("names the clock it uses, and flags an unconfirmed default", () => {
    const confirmed = render(week("America/Los_Angeles", "2026-12-02", [], { timezone_confirmed: { zone: "America/Los_Angeles", at: "x" } }))
    expect(confirmed).toContain("Times in Pacific Time")
    expect(confirmed).not.toContain("Not confirmed yet")
    const legacy = render(week("America/New_York", "2026-12-02", []))
    expect(legacy).toContain("Times in Eastern Time")
    expect(legacy).toContain('href="/settings#time-zone"')
    expect(legacy).toContain("Not confirmed yet")
  })
  it("an unusable zone is written out as UTC, not passed off as local time", () => {
    const html = render(week("Mars/Olympus", "2026-12-02", []))
    expect(html).toContain("No usable time zone is saved, so times show in UTC.")
  })
  it("renders identically on any server clock (no device-zone formatting in the markup)", () => {
    const w = week("America/Los_Angeles", "2026-12-02", [late])
    const before = process.env.TZ
    try {
      process.env.TZ = "Asia/Tokyo"
      const tokyo = render(w)
      process.env.TZ = "UTC"
      expect(render(w)).toBe(tokyo)
    } finally {
      process.env.TZ = before
    }
  })
})
