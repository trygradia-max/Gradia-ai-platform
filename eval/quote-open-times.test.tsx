// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const TOKEN = "synthetic-quote-token-0001"
const h = vi.hoisted(() => ({
  quote: null as Record<string, unknown> | null,
  appointments: [] as Record<string, unknown>[],
  services: [] as Record<string, unknown>[],
  filters: [] as [string, string, unknown][],
  events: vi.fn(),
  token: vi.fn(),
  respond: vi.fn(),
}))
vi.mock("@/app/actions/quote-response", () => ({ respondToQuote: h.respond }))
vi.mock("@/lib/aurinko", () => ({ getAccessTokenForShop: h.token, listCalendarEvents: h.events }))
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ["select", "in", "limit", "gte", "lt"]) q[m] = () => q
      q.eq = (col: string, v: unknown) => (h.filters.push([table, col, v]), q)
      q.maybeSingle = async () => ({ data: table === "quotes" ? h.quote : null, error: null })
      q.then = (resolve: (r: unknown) => unknown) =>
        resolve({ data: table === "appointments" ? h.appointments : table === "services" ? h.services : [], error: null })
      return q
    },
  }),
}))

import { QuoteResponsePanel } from "@/components/gradia/quote-response-panel"
import { loadQuoteOpenTimes } from "@/lib/data/quote-times"
import { openTimes } from "@/lib/open-times"
import { DEFAULT_WORKING_HOURS, type WorkingHours } from "@/lib/working-hours"

const ZONE = "America/Los_Angeles"
const NOW = new Date("2026-12-22T22:00:00.000Z") // Tue 2 PM in Los Angeles
const WEEKDAYS_9_TO_5: WorkingHours = {
  ...DEFAULT_WORKING_HOURS,
  ...Object.fromEntries(["mon", "tue", "wed", "thu", "fri"].map((d) => [d, { open: "09:00", close: "17:00" }])),
  sat: null, sun: null,
}
const at = (iso: string) => Date.parse(iso)
const slots = (over: Partial<Parameters<typeof openTimes>[0]> = {}) =>
  openTimes({ now: NOW, zone: ZONE, hours: WEEKDAYS_9_TO_5, durationMinutes: 120, busy: [], ...over })

beforeEach(() => {
  h.filters = []
  h.appointments = []
  h.services = [{ id: "svc", name: "Coating", duration_minutes: 120, duration_by_size: null }]
  h.quote = {
    shop_id: "shop-a", status: "sent", valid_until: null, vehicle_id: null, line_items: [{ service_id: "svc", name: "Coating" }],
    shops: { id: "shop-a", timezone: ZONE, settings: { calendar: { working_hours: WEEKDAYS_9_TO_5 } }, voice_config: null, aurinko_account_id: null, aurinko_access_token_enc: null, aurinko_token_expires_at: null },
  }
  for (const fn of [h.events, h.token, h.respond]) fn.mockReset()
  h.token.mockResolvedValue("token")
  h.events.mockResolvedValue([])
})
afterEach(cleanup)

describe("open start times", () => {
  it("starts tomorrow, stays inside hours and skips closed days", () => {
    const days = slots()
    expect(days.map((d) => d.key)).toEqual(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-28", "2026-12-29", "2026-12-30"])
    expect(days[0].times[0]).toBe("2026-12-23T17:00:00.000Z") // 9 AM Pacific
    expect(slots({ durationMinutes: 420 })[0].times).toHaveLength(2) // 9 or 10 finishes by 5
  })
  it("leaves out anything overlapping busy time, but not a job that ends as the next begins", () => {
    const busy = [{ startMs: at("2026-12-23T19:00:00Z"), endMs: at("2026-12-23T21:00:00Z") }] // 11 AM–1 PM
    expect(slots({ busy })[0].times).toEqual(["2026-12-23T17:00:00.000Z", "2026-12-23T21:00:00.000Z", "2026-12-23T22:00:00.000Z", "2026-12-23T23:00:00.000Z"])
  })
  it("offers work longer than a day as an opening-time drop-off, checked for its whole length", () => {
    const days = slots({ durationMinutes: 1500, busy: [{ startMs: at("2026-12-24T17:00:00Z"), endMs: at("2026-12-24T18:00:00Z") }] })
    expect(days.map((d) => d.key)).not.toContain("2026-12-23") // would run into the 24th
    for (const day of days) expect(day.times).toHaveLength(1)
  })
  it("keeps 9 AM at 9 AM across a clock change", () => {
    const days = slots({ now: new Date("2026-03-05T20:00:00Z") })
    expect(days.find((d) => d.key === "2026-03-06")!.times[0]).toBe("2026-03-06T17:00:00.000Z")
    expect(days.find((d) => d.key === "2026-03-09")!.times[0]).toBe("2026-03-09T16:00:00.000Z")
  })
})

describe("times on a public quote", () => {
  const connect = () => Object.assign(h.quote!.shops as object, { aurinko_account_id: 7, aurinko_access_token_enc: "enc" })

  it("combines Gradia jobs and Google events, and returns only times and a zone", async () => {
    connect()
    h.appointments = [{ scheduled_at: "2026-12-23T17:00:00Z", duration_minutes: 120, ends_at: null, status: "booked" }]
    h.events.mockResolvedValue([{ id: "g", subject: "Private dentist", start: "2026-12-23T19:00:00Z", end: "2026-12-23T21:00:00Z", location: "Secret St" }])
    const result = (await loadQuoteOpenTimes(TOKEN, NOW))!
    expect(result.days[0].times[0]).toBe("2026-12-23T21:00:00.000Z")
    expect(Object.keys(result).sort()).toEqual(["days", "zone", "zoneName"])
    expect(JSON.stringify(result)).not.toMatch(/dentist|Secret/)
  })
  it("reads only the quote's own shop", async () => {
    connect()
    await loadQuoteOpenTimes(TOKEN, NOW)
    for (const [table, col, value] of h.filters) expect([table, col, value]).toEqual(table === "quotes" ? ["quotes", "public_token", TOKEN] : [table, "shop_id", "shop-a"])
    expect(h.filters.some(([t]) => t === "appointments")).toBe(true)
  })
  it("offers nothing when nobody set the hours or connected a calendar: those times would be a guess", async () => {
    expect(await loadQuoteOpenTimes(TOKEN, NOW)).toBeNull()
    connect()
    expect(await loadQuoteOpenTimes(TOKEN, NOW)).not.toBeNull()
    Object.assign(h.quote!.shops as object, { settings: {} })
    expect(await loadQuoteOpenTimes(TOKEN, NOW)).toBeNull()
  })
  it("a connected calendar that can't be read in full offers nothing instead of guessing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    connect()
    h.events.mockRejectedValue(new Error("timeout"))
    expect(await loadQuoteOpenTimes(TOKEN, NOW)).toBeNull()
    h.events.mockResolvedValue([{ id: "x", subject: null, start: null, end: null, location: null }])
    expect(await loadQuoteOpenTimes(TOKEN, NOW)).toBeNull()
    h.token.mockResolvedValue(null)
    expect(await loadQuoteOpenTimes(TOKEN, NOW)).toBeNull()
    warn.mockRestore()
  })
  it.each([
    ["answered", { status: "accepted" }],
    ["draft", { status: "draft" }],
    ["expired", { valid_until: "2020-01-01" }],
  ])("offers nothing on a quote that is %s", async (_label, patch) => {
    Object.assign(h.quote!, patch)
    expect(await loadQuoteOpenTimes(TOKEN, NOW)).toBeNull()
  })
  it("offers nothing without a usable shop time zone, or for a short token", async () => {
    Object.assign(h.quote!.shops as object, { timezone: null })
    expect(await loadQuoteOpenTimes(TOKEN, NOW)).toBeNull()
    expect(await loadQuoteOpenTimes("short", NOW)).toBeNull()
  })
})

describe("picking a time", () => {
  const show = async (value: Awaited<ReturnType<typeof loadQuoteOpenTimes>>) => {
    const promise = Promise.resolve(value)
    render(<QuoteResponsePanel token={TOKEN} status="sent" expired={false} calendarLink={null} openTimes={promise} shopPhone={null} />)
    await act(async () => { await promise })
  }
  const OFFER = { zone: ZONE, zoneName: "Pacific Time", days: [{ key: "2026-12-23", times: ["2026-12-23T17:00:00.000Z"] }] }

  it("sends the exact instant, shown in the shop's zone, and never calls it booked", async () => {
    h.respond.mockResolvedValue({ ok: true, status: "accepted", bookingStaged: true })
    await show(OFFER)
    expect(screen.getByText(/The shop confirms your time before it's booked/)).toBeTruthy()
    const slot = screen.getByRole("button", { name: /9:00\sAM/ })
    fireEvent.click(slot)
    expect(slot.getAttribute("aria-pressed")).toBe("true")
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Accept quote and request time" })) })
    expect(h.respond).toHaveBeenCalledWith(TOKEN, "accept", "2026-12-23T17:00:00.000Z")
    expect(screen.getByText(/waiting for confirmation/)).toBeTruthy()
  })
  it("falls back to a preferred time when none can be offered or none fits", async () => {
    await show(null)
    expect(screen.getByLabelText("When works best? (optional)")).toBeTruthy()
    cleanup()
    await show(OFFER)
    fireEvent.click(screen.getByRole("button", { name: "Suggest another time" }))
    expect(screen.getByLabelText("When works best? (optional)")).toBeTruthy()
  })
})
