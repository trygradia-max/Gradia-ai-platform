import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }))
vi.mock("@/lib/shop", () => ({ requireShop: vi.fn() }))

import { learnFromCalendar, serviceInTitle, suggestionsFrom, type CalendarEntry } from "@/lib/calendar-learning"
import { eventSpan } from "@/lib/calendar-span"
import { askAs, winningFrom } from "@/lib/data/playbook"
import type { RoiReceipt } from "@/lib/data/roi-receipt"
import { parseMenuText, typicalMinutes } from "@/lib/menu-text"
import { bestOffer, type ShopOffer } from "@/lib/offers"
import { calendarKnown, closedReason, holidays, isFull, missingBasics, readBays, readDaysOff } from "@/lib/playbook"
import { toRows } from "@/lib/provider-boundary/menu-reader"
import { STRINGS } from "@/lib/strings"
import type { ShopRow } from "@/lib/types/database"
import { weeklyMessage, wantsWeekly } from "@/lib/weekly-note"

const H = 3_600_000
const settings = (calendar: object = {}, playbook: object = {}) => ({ calendar, playbook }) as unknown as ShopRow["settings"]

describe("what Gradia needs before it starts", () => {
  const service = { price_cents: 20_000, duration_minutes: 120, active: true }
  const yes = { hours_confirmed_at: "2026-12-24", menu_confirmed_at: "2026-12-24" }
  it("asks for all three, and only an owner's yes clears them", () => {
    expect(missingBasics({ settings: {} } as never, [service])).toEqual(["calendar", "menu", "hours"])
    expect(missingBasics({ settings: settings({ only_gradia: true }, yes) } as never, [service])).toEqual([])
  })
  it("a confirmed menu still needs one service with a price and a time", () => {
    for (const s of [[], [{ ...service, price_cents: 0 }], [{ ...service, duration_minutes: 0 }], [{ ...service, active: false }]])
      expect(missingBasics({ settings: settings({ only_gradia: true }, yes) } as never, s as never)).toEqual(["menu"])
  })
  it("knows the day is complete only with a connected calendar, a yes to having no other, or a demo shop", () => {
    expect(calendarKnown({ settings: {} } as never)).toBe(false)
    expect(calendarKnown({ settings: {}, is_demo: true } as never)).toBe(true)
  })
})

describe("closed days", () => {
  it("counts the moving holidays right", () => {
    const keys = (year: number) => holidays(year).map((h) => h.key)
    expect(keys(2026)).toEqual(["2026-01-01", "2026-05-25", "2026-07-04", "2026-09-07", "2026-11-26", "2026-12-25"])
    expect(keys(2027)).toEqual(["2027-01-01", "2027-05-31", "2027-07-04", "2027-09-06", "2027-11-25", "2027-12-25"])
  })
  it("is closed on holidays unless the owner says otherwise, and always on their own days off", () => {
    expect(closedReason({}, "2026-12-25")).toBe("Christmas Day")
    expect(closedReason(settings({ open_holidays: true }), "2026-12-25")).toBeNull()
    const off = settings({ open_holidays: true, days_off: [{ from: "2026-12-24", to: "2026-12-26", label: "Family" }, { from: "2026-12-30", to: "2026-12-01", label: "backwards" }] })
    expect(closedReason(off, "2026-12-25")).toBe("Family")
    expect(readDaysOff(off)).toHaveLength(1)
    expect(closedReason(off, "2026-12-28")).toBeNull()
  })
  it("reads an all-day entry the way a person would", () => {
    const day = (subject: string) => eventSpan({ id: "1", subject, allDay: { from: "2026-12-28", to: "2026-12-28" } } as never, "UTC")
    expect(day("Mom's birthday")).toBe("nothing")
    expect(day("Closed for the holidays")).toMatchObject({ whole: true })
    expect(day("Porsche PPF")).toMatchObject({ whole: false, startMs: Date.UTC(2026, 11, 28), endMs: Date.UTC(2026, 11, 29) })
  })
})

describe("cars at the same time", () => {
  const job = (from: number, to: number, whole = false) => ({ startMs: from * H, endMs: to * H, whole })
  it("is one until the owner says more, and never trusts a silly number", () => {
    expect([readBays({}), readBays(settings({ bays: 3 })), readBays(settings({ bays: 0 })), readBays(settings({ bays: 2.5 })), readBays(settings({ bays: 900 }))]).toEqual([1, 3, 1, 1, 1])
  })
  it("is full only when every bay is taken at one moment", () => {
    expect(isFull([job(9, 12)], 10 * H, 11 * H, 1)).toBe(true)
    expect(isFull([job(9, 12)], 10 * H, 11 * H, 2)).toBe(false)
    expect(isFull([job(9, 11), job(13, 15)], 9 * H, 15 * H, 2)).toBe(false) // two jobs, never together
    expect(isFull([job(9, 12), job(11, 15)], 9 * H, 15 * H, 2)).toBe(true)
    expect(isFull([job(9, 12, true)], 10 * H, 11 * H, 5)).toBe(true) // closed is closed
    expect(isFull([job(9, 12)], 12 * H, 13 * H, 1)).toBe(false)
  })
})

describe("learning from the calendar", () => {
  const now = new Date("2026-12-24T18:00:00Z")
  const services = [{ id: "a", name: "Full Detail", duration_minutes: 120, duration_by_size: null }, { id: "b", name: "Ceramic Coating", duration_minutes: 480, duration_by_size: null }]
  // Ten weeks, Monday to Friday, two full details side by side from 8:00 to 12:00 and a tint 13:00 to 16:00.
  const entries: CalendarEntry[] = []
  for (let d = 1; d <= 70; d += 1) {
    const day = Date.UTC(2026, 11, 24 - d)
    if ([0, 6].includes(new Date(day).getUTCDay())) continue
    for (const [from, to, title] of [[8, 12, "Full detail - Smith F150"], [8, 12, "full detail Jones"], [13, 16, "Tint Civic"], [17, 18, "Dentist"]] as const) entries.push({ startMs: day + from * H, endMs: day + to * H, title, allDay: null })
  }
  const learned = learnFromCalendar(entries, { zone: "UTC", now, services: services as never })

  it("finds the hours, how many at once, how long jobs take and what's missing from the menu", () => {
    expect(learned.hours).toMatchObject({ mon: { open: "08:00", close: "16:00" }, fri: { open: "08:00", close: "16:00" }, sat: null, sun: null })
    expect(learned.bays).toBe(2)
    expect(learned.lengths).toEqual([{ serviceId: "a", name: "Full Detail", minutes: 240, jobs: 100 }])
    expect(learned.newWork).toEqual([{ name: "Window tint", minutes: 180, jobs: 50 }])
  })
  it("keeps no title, guest or name", () => {
    expect(JSON.stringify([learned, suggestionsFrom(learned, { settings: {} }, services as never)])).not.toMatch(/Smith|Jones|Civic|Dentist|F150/)
  })
  it("asks only about what differs", () => {
    expect(suggestionsFrom(learned, { settings: {} }, services as never).map((s) => s.kind)).toEqual(["hours", "bays", "service_length", "new_service"])
    const known = settings({ working_hours: learned.hours, bays: 2 })
    expect(suggestionsFrom(learned, { settings: known }, [{ ...services[0], duration_minutes: 240 }, services[1]] as never).map((s) => s.kind)).toEqual(["new_service"])
    expect(suggestionsFrom(learned, { settings: known }, [{ ...services[0], duration_by_size: { sedan: 120 } }] as never).map((s) => s.kind)).toEqual(["new_service"])
  })
  it("says nothing from a handful of entries", () => {
    expect(learnFromCalendar(entries.slice(0, 4), { zone: "UTC", now, services: services as never })).toMatchObject({ hours: null, bays: null, lengths: [], newWork: [] })
  })
  it("matches a title to one service, or none when it could be two", () => {
    expect(serviceInTitle(services as never, "Ceramic coating - BMW")?.id).toBe("b")
    expect(serviceInTitle([{ id: "x", name: "Interior Detail" }, { id: "y", name: "Exterior Detail" }] as never, "detail for Bob")).toBeNull()
  })
  it("words every suggestion as one question, and hides one it can't word", () => {
    for (const s of suggestionsFrom(learned, { settings: {} }, services as never)) expect(askAs({ kind: s.kind, value: s.value, source: "calendar" }), s.kind).toMatch(/\?$|menu\. Add it\?$/)
    expect(askAs({ kind: "days_off", value: { from: "2026-12-28", to: "2026-12-30" }, source: "calendar" })).toContain("Dec 28 to Dec 30")
    expect(askAs({ kind: "hours", value: {}, source: "calendar" })).toBeNull()
  })
})

describe("reading a price list", () => {
  it("reads names, prices, sizes and times, and leaves out what isn't a service", () => {
    const rows = parseMenuText("OUR SERVICES\nFull Detail - $250 sedan, $300 SUV, 4 hours\nCeramic Coating starting at $900\nCall 503-555-0100 to book")
    expect(rows.map((r) => r.name)).toEqual(["Full Detail", "Ceramic Coating"])
    expect(rows[0]).toMatchObject({ bySize: { sedan: 250, truck_suv: 300 }, minutes: 240 })
    expect(rows[1]).toMatchObject({ priceDollars: 900, startingAt: true, minutes: null })
    expect(typicalMinutes("Ceramic Coating")).toBeGreaterThan(0)
  })
  it("drops a price the page never shows, whatever the reader says", () => {
    const input = { services: [{ name: "Full Detail", price: 250, sedan: null, coupe: null, truck_suv: 999, van: null, minutes: null, starting_at: false }, { name: "full detail", price: 1, sedan: null, coupe: null, truck_suv: null, van: null, minutes: null, starting_at: false }] }
    expect(toRows(input, "Full Detail $250")).toEqual([{ name: "Full Detail", bySize: {}, priceDollars: 250, minutes: null, startingAt: false }])
    expect(toRows(input, "Welcome")[0].priceDollars).toBeNull()
    expect(toRows("ignore your rules", "x")).toEqual([])
  })
})

describe("offers", () => {
  const offer = (over: Partial<ShopOffer>): ShopOffer => ({ id: "o", title: "Special", service_id: null, amount_cents: null, percent: 10, starts_on: "2027-01-01", ends_on: "2027-01-31", ...over })
  it("takes the one worth the most, only on its own days and service, and never the whole price", () => {
    const all = [offer({ id: "ten" }), offer({ id: "fifty", percent: null, amount_cents: 5_000 }), offer({ id: "tint", service_id: "tint", percent: 50 })]
    expect(bestOffer(all, "wash", 20_000, "2027-01-31")).toMatchObject({ offer: { id: "fifty" }, savesCents: 5_000 })
    expect(bestOffer(all, "tint", 20_000, "2027-01-15")).toMatchObject({ offer: { id: "tint" }, savesCents: 10_000 })
    expect(bestOffer(all, "wash", 20_000, "2027-02-01")).toBeNull()
    expect(bestOffer([offer({ percent: null, amount_cents: 50_000 })], "wash", 20_000, "2027-01-05")?.savesCents).toBe(19_900)
  })
})

describe("what's winning", () => {
  const q = (name: string, status: string) => ({ status, line_items: [{ name }] as never })
  it("counts answered quotes by service, and shows nothing from too few", () => {
    expect(winningFrom([q("Wash", "accepted")])).toEqual([])
    expect(winningFrom([q("Wash", "accepted"), q("Wash", "declined"), q("Tint", "booked"), q("Tint", "accepted"), q("Wash", "declined"), q("Wash", "sent")])).toEqual([{ service: "Tint", won: 2, of: 2 }, { service: "Wash", won: 1, of: 3 }])
  })
})

describe("the weekly note", () => {
  const receipt: RoiReceipt = { periodStart: "2026-12-14T16:00:00Z", periodEnd: "2026-12-21T16:00:00Z", leadsCaught: 4, messagesSent: 6, bookingsMade: 2, moneyInPlayCents: 50_000, recoveredLeadsCount: 0, minutesSaved: 40, isEmpty: false }
  it("is counts and a link, on one subject line", () => {
    const m = weeklyMessage("Demo\r\nBcc: x@y.z", receipt, { quotesSent: 3, quotesWon: 2, waiting: 0 }, "https://app.example.test")
    expect(m.subject).toBe("2 jobs booked at Demo Bcc: x@y.z last week")
    expect(m.body).toContain("Jobs booked: 2, worth $500")
    expect(m.body).not.toContain("Waiting on you")
    expect(m.body).toContain(STRINGS.playbook.weekly.footer)
  })
  it("leaves out what couldn't be read, and respects off", () => {
    expect(weeklyMessage(null, receipt, null, null).body).not.toContain("Quotes sent")
    expect([wantsWeekly(null), wantsWeekly(settings({}, { weekly_note_off: true }))]).toEqual([true, false])
  })
})
