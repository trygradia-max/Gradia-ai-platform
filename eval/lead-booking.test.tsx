import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ db: null as unknown, availability: vi.fn() }))
vi.mock("server-only", () => ({}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mocks.db }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-a", name: "Shop A" }), requireUser: async () => ({ id: "owner-a" }) }))
vi.mock("@/lib/availability", () => ({ stagingAvailability: mocks.availability }))

import NewBookingPage from "@/app/(dashboard)/customers/bookings/new/page"
import { prepareLeadBooking } from "@/app/actions/lead-booking"
import { bookingCar, bookingChoices, readBookingStart, suggestedChoice } from "@/lib/lead-booking"
import type { VehicleLite } from "@/lib/vehicles"

/**
 * "Book this job" on a lead. It prepares one card for Approvals that names the lead, so
 * approval books that lead instead of making a second one. It never books, never sends,
 * and never prepares a second booking while one waits or stands.
 */

const LEAD = "11111111-1111-4111-8111-111111111111"
const COMMAND = "22222222-2222-4222-8222-222222222222"
const ZONE = "America/Los_Angeles"
const NOW = new Date("2026-12-14T20:00:00Z")

type Row = Record<string, unknown>
const at = (row: Row, column: string) => {
  const [head, key] = column.split("->>")
  return key ? (row[head] as Row | undefined)?.[key] : row[column]
}
/** In-memory tables that really apply eq/in, so a missing shop filter would leak a row. */
function database(over: Record<string, Row[]> = {}, opts: { fail?: string; insertError?: { code: string }; landsAnyway?: boolean } = {}) {
  const tables: Record<string, Row[]> = {
    leads: [{ id: LEAD, shop_id: "shop-a", customer_id: "cust-1", customer_name: "Dana", phone: "+15035550100", car_info: null, vehicle_id: "car-2", pin_notes: "full detail please", quote_id: null }],
    customers: [{ id: "cust-1", shop_id: "shop-a", name: "Dana Reyes", phone: "+15035550142", email: "dana@example.test" }],
    shops: [{ id: "shop-a", timezone: ZONE, aurinko_access_token_enc: "x", aurinko_account_id: 7 }],
    services: [{ id: "svc-1", shop_id: "shop-a", name: "Full detail", duration_minutes: 180, duration_by_size: null, active: true }],
    vehicles: [car("car-1", 2012, "Honda", "Civic"), car("car-2", 2021, "Tesla", "Model 3")],
    quotes: [], appointments: [], pending_actions: [],
    ...over,
  }
  const inserts: Row[] = []
  const db = {
    from(table: string) {
      const filters: ((row: Row) => boolean)[] = []
      const rows = () => (opts.fail === table ? { data: null, error: { message: "offline" } } : { data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null })
      const q = {
        select: () => q, order: () => q, limit: () => q,
        eq: (c: string, v: unknown) => (filters.push((r) => at(r, c) === v), q),
        in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(at(r, c))), q),
        maybeSingle: async () => { const r = rows(); return r.error ? r : { data: r.data![0] ?? null, error: null } },
        insert: async (row: Row) => {
          if (opts.landsAnyway || !opts.insertError) { inserts.push(row); tables[table].push({ status: "pending", ...row }) }
          return { error: opts.insertError ?? null }
        },
        then: (done: (value: unknown) => unknown) => Promise.resolve(rows()).then(done),
      }
      return q
    },
  }
  mocks.db = db
  return { inserts, tables }
}
const car = (id: string, year: number | null, make: string | null, model: string | null, over: Partial<VehicleLite> = {}) =>
  ({ id, shop_id: "shop-a", customer_id: "cust-1", year, make, model, color: null, size_class: null, ...over }) as VehicleLite & Row
const input = (over: Row = {}) => ({ source: { leadId: LEAD }, commandId: COMMAND, service: "Full detail", startsAt: "2026-12-16T10:00", minutes: 180, note: "", ...over })

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] })
  vi.spyOn(console, "error").mockImplementation(() => {})
  mocks.availability.mockReset().mockResolvedValue({ summary: null, blocking: [], failure: null })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe("what can be booked, and for how long", () => {
  const service = (id: string, name: string, duration: number, sizes: Row | null = null, active = true) => ({ id, name, duration_minutes: duration, duration_by_size: sizes, active })
  const menu = [service("a", "Full detail", 180), service("b", "Ceramic coating", 480, { sedan: 480, truck_suv: 600 }), service("c", "Old wash", 30, null, false)]
  it("uses the menu length, and leaves it blank when it depends on a size nobody recorded", () => {
    expect(bookingChoices(menu, null, null)).toEqual([{ service: "Full detail", minutes: 180, quoted: false }, { service: "Ceramic coating", minutes: null, quoted: false }])
    expect(bookingChoices(menu, "truck_suv", null)[1].minutes).toBe(600)
  })
  it("puts quoted work first with the whole length, or none when one line is unknown", () => {
    const quote = (...ids: (string | null)[]) => ({ line_items: ids.map((id) => ({ service_id: id, name: menu.find((s) => s.id === id)?.name ?? "Custom work", base_cents: 1, price_cents: 1 })) })
    expect(bookingChoices(menu, "truck_suv", quote("a", "b"))[0]).toEqual({ service: "Full detail + Ceramic coating", minutes: 780, quoted: true })
    expect(bookingChoices(menu, "truck_suv", quote("a", null))[0].minutes).toBeNull()
    expect(bookingChoices(menu, null, quote("a")).map((c) => c.service)).toEqual(["Full detail", "Ceramic coating"])
  })
  it("suggests a job only when their words name exactly one", () => {
    const choices = bookingChoices(menu, null, null)
    expect(suggestedChoice(choices, menu, "full detail please")).toBe("Full detail")
    for (const words of [null, "", "full detail and ceramic coating", "something shiny"]) expect(suggestedChoice(choices, menu, words)).toBe("")
  })
})

describe("the car", () => {
  const cars = [car("car-1", 2012, "Honda", "Civic"), car("car-2", 2021, "Tesla", "Model 3", { color: "White", size_class: "sedan" })]
  it("hands over text only when it reads back to this same car", () => {
    expect(bookingCar(cars, { vehicle_id: "car-2" })).toEqual({ label: "2021 Tesla Model 3, White", carInfo: "2021 Tesla Model 3, White", size: "sedan" })
    // A make the reader does not know would be attached to the first car on file.
    const unknown = [...cars, car("car-3", 2024, "Zzyzx", "One")]
    expect(bookingCar(unknown, { vehicle_id: "car-3" })).toEqual({ label: "2024 Zzyzx One", carInfo: null, size: null })
    // Twins on file: the text would find the other one.
    const twins = [car("t-1", 2021, "Tesla", "Model 3"), car("t-2", 2021, "Tesla", "Model 3")]
    expect(bookingCar(twins, { vehicle_id: "t-2" }).carInfo).toBeNull()
  })
  it("a car that is not on file keeps the customer's words", () => {
    expect(bookingCar(cars, { car_info: "2019 Ford F-150" })).toMatchObject({ label: "2019 Ford F-150", carInfo: "2019 Ford F-150" })
    expect(bookingCar(cars, { car_info: "my old red truck" })).toMatchObject({ label: "my old red truck", carInfo: null })
  })
})

describe("the start time", () => {
  it("is wall time in the shop's zone, and must exist, be ahead and be within a year", () => {
    expect(readBookingStart("2026-12-16T10:00", ZONE, NOW)).toEqual({ ok: true, start: new Date("2026-12-16T18:00:00Z") })
    const reason = (value: string) => readBookingStart(value, ZONE, NOW)
    expect(reason("2026-12-14T11:59")).toEqual({ ok: false, reason: "past" })
    expect(reason("2028-01-01T10:00")).toEqual({ ok: false, reason: "far" })
    // 2:30 AM does not exist on the day clocks jump forward.
    for (const bad of ["", "tomorrow", "2026-13-01T10:00", "2027-03-14T02:30"]) expect(reason(bad)).toEqual({ ok: false, reason: "invalid" })
  })
})

describe("preparing a booking", () => {
  it("prepares one pending card from the lead's own records, and nothing else", async () => {
    const { inserts } = database()
    mocks.availability.mockResolvedValue({ summary: { marker: "conflict" }, blocking: [], failure: null })
    expect(await prepareLeadBooking(input({ note: "Gate code at the desk" }))).toEqual({ ok: true, approvalId: COMMAND })
    expect(inserts).toEqual([{
      id: COMMAND, shop_id: "shop-a", action_type: "book_appointment", requested_by: "owner-a",
      payload: {
        customer_name: "Dana Reyes", phone: "+15035550142", email: "dana@example.test", car_info: "2021 Tesla Model 3", service: "Full detail",
        iso_start_time: "2026-12-16T18:00:00.000Z", duration_minutes: 180, duration_source: "owner", timezone: ZONE, pin_notes: "Gate code at the desk",
        lead_id: LEAD, customer_id: "cust-1", availability: { marker: "conflict" },
      },
    }])
  })
  it("names the quote only when the customer has seen it and it belongs to this lead", async () => {
    const quote = (over: Row) => ({ id: "q-1", shop_id: "shop-a", status: "accepted", lead_id: LEAD, customer_id: "cust-1", line_items: [], total_cents: 70000, ...over })
    const named = async (over: Row) => {
      const { inserts, tables } = database({ quotes: [quote(over)] })
      tables.leads[0].quote_id = "q-1"
      await prepareLeadBooking(input())
      return (inserts[0].payload as Row).quote_id
    }
    expect(await named({})).toBe("q-1")
    expect(await named({ status: "viewed" })).toBe("q-1")
    for (const over of [{ status: "draft" }, { status: "declined" }, { status: "expired" }, { lead_id: "other" }, { customer_id: "other" }, { shop_id: "shop-b" }]) expect(await named(over)).toBeUndefined()
  })
  describe("from a quote", () => {
    const QUOTE = "33333333-3333-4333-8333-333333333333"
    const quote = (over: Row = {}) => ({ id: QUOTE, shop_id: "shop-a", status: "accepted", lead_id: null, customer_id: "cust-1", vehicle_id: "car-1", line_items: [{ service_id: "svc-1", name: "Full detail" }], total_cents: 70000, ...over })
    const bookQuote = (over: Row = {}) => prepareLeadBooking(input({ source: { quoteId: QUOTE }, ...over }))
    it("one made without a lead is booked from its own customer and car, naming no lead", async () => {
      const { inserts } = database({ quotes: [quote()] })
      expect((await bookQuote()).ok).toBe(true)
      expect(inserts[0].payload).toMatchObject({ customer_name: "Dana Reyes", phone: "+15035550142", car_info: "2012 Honda Civic", quote_id: QUOTE, customer_id: "cust-1" })
      expect(inserts[0].payload).not.toHaveProperty("lead_id")
    })
    it("one with a lead books that lead, with this quote even when the lead has a newer one", async () => {
      const { inserts, tables } = database({ quotes: [quote({ lead_id: LEAD })] })
      tables.leads[0].quote_id = "newer"
      expect((await bookQuote()).ok).toBe(true)
      expect(inserts[0].payload).toMatchObject({ lead_id: LEAD, quote_id: QUOTE, car_info: "2021 Tesla Model 3" })
    })
    it("never a second booking, a refused quote or another shop's", async () => {
      const card = { id: "card-9", shop_id: "shop-a", action_type: "book_appointment", status: "pending", payload: { quote_id: QUOTE } }
      for (const [tables, message] of [
        [{ quotes: [quote()], pending_actions: [card] }, "already waiting"],
        [{ quotes: [quote({ status: "booked" })], appointments: [{ id: "job-1", shop_id: "shop-a", quote_id: QUOTE, scheduled_at: "2026-12-20T18:00:00Z" }] }, "already on the calendar"],
        [{ quotes: [quote({ status: "declined" })] }, "no longer on file"],
        [{ quotes: [quote({ status: "draft" })] }, "no longer on file"],
        [{ quotes: [quote({ shop_id: "shop-b" })] }, "no longer on file"],
      ] as const) {
        const { inserts } = database(tables as unknown as Record<string, Row[]>)
        expect(await bookQuote()).toMatchObject({ ok: false, message: expect.stringContaining(message) })
        expect(inserts).toEqual([])
      }
    })
  })
  it("names a car it cannot hand over in the notes, so approval never attaches another one", async () => {
    const { inserts } = database({ vehicles: [car("car-1", 2012, "Honda", "Civic"), car("car-2", 2024, "Zzyzx", "One")] })
    await prepareLeadBooking(input({ note: "Call first" }))
    expect(inserts[0].payload).toMatchObject({ car_info: null, pin_notes: "Call first\nVehicle: 2024 Zzyzx One" })
  })
  it("the same request twice is one card, also when the first answer was lost", async () => {
    const { inserts } = database()
    expect(await prepareLeadBooking(input())).toEqual({ ok: true, approvalId: COMMAND })
    expect(await prepareLeadBooking(input())).toEqual({ ok: true, approvalId: COMMAND })
    expect(inserts).toHaveLength(1)
    const lost = database({}, { insertError: { code: "" }, landsAnyway: true })
    expect(await prepareLeadBooking(input())).toEqual({ ok: true, approvalId: COMMAND })
    expect(lost.inserts).toHaveLength(1)
  })
  it.each([
    ["another shop's lead", { leads: [{ id: LEAD, shop_id: "shop-b", customer_id: "cust-1", customer_name: "X", phone: "+15035550100" }] }, "no longer on file"],
    ["a job already on the calendar", { appointments: [{ id: "job-1", shop_id: "shop-a", lead_id: LEAD, scheduled_at: "2026-12-20T18:00:00Z" }] }, "already on the calendar"],
    ["no way to reach them", { customers: [{ id: "cust-1", shop_id: "shop-a", name: "Dana", phone: null, email: "not an address" }] }, "Add a phone number or an email"],
  ])("refuses %s and prepares nothing", async (_label, tables, message) => {
    const { inserts } = database(tables as Record<string, Row[]>)
    expect(await prepareLeadBooking(input())).toMatchObject({ ok: false, message: expect.stringContaining(message) })
    expect(inserts).toEqual([])
  })
  it("points to the card already waiting, whoever prepared it, and ignores another shop's", async () => {
    const card = (shop: string, status = "pending") => ({ id: "card-9", shop_id: shop, action_type: "book_appointment", status, payload: { lead_id: LEAD } })
    database({ pending_actions: [card("shop-a")] })
    expect(await prepareLeadBooking(input())).toMatchObject({ ok: false, approvalId: "card-9", message: expect.stringContaining("already waiting") })
    for (const other of [card("shop-b"), card("shop-a", "rejected")]) {
      database({ pending_actions: [other] })
      expect((await prepareLeadBooking(input())).ok).toBe(true)
    }
  })
  it("an unreadable lead, quote, calendar or queue is never read as free to book", async () => {
    for (const fail of ["leads", "customers", "shops", "services", "appointments"]) {
      const { inserts } = database({}, { fail })
      expect(await prepareLeadBooking(input())).toMatchObject({ ok: false, message: expect.stringContaining("could not be read") })
      expect(inserts).toEqual([])
    }
    const { inserts } = database({}, { fail: "pending_actions" })
    expect((await prepareLeadBooking(input())).ok).toBe(false)
    expect(inserts).toEqual([])
  })
  it("refuses bad input, and says which kind of failure a refused write was", async () => {
    const { inserts } = database()
    for (const bad of [{ minutes: 0 }, { service: " " }, { startsAt: "2026-12-01T10:00" }, { source: { leadId: "x" } }, { source: {} }, { source: { leadId: LEAD, quoteId: LEAD } }, { shopId: "shop-b" }]) expect((await prepareLeadBooking(input(bad))).ok).toBe(false)
    expect(inserts).toEqual([])
    database({}, { insertError: { code: "42501" } })
    expect(await prepareLeadBooking(input())).toMatchObject({ message: "Your current settings do not allow bookings. Nothing was prepared." })
    database({}, { insertError: { code: "57014" } })
    expect(await prepareLeadBooking(input())).toMatchObject({ message: expect.stringContaining("may not have saved") })
  })
})

describe("the booking page", () => {
  const open = async (lead?: string) => renderToStaticMarkup(await NewBookingPage({ searchParams: Promise.resolve({ lead }) }))
  const links = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
  it("fills in what the lead already says", async () => {
    database()
    const html = await open(LEAD)
    for (const text of ["Dana Reyes", "+15035550142 · dana@example.test", "2021 Tesla Model 3", "Times are Pacific Time.", "Nothing is booked and no one is messaged until you approve it."]) expect(html).toContain(text)
    expect(html).toMatch(/<option value="Full detail" selected="">/)
    expect(html).toMatch(/id="booking-minutes"[^>]*value="180"|value="180"[^>]*id="booking-minutes"/)
    expect(html).toContain('min="2026-12-14T12:00"')
    expect(links(html)).toEqual([])
  })
  describe("the time a customer asked for when they accepted", () => {
    const QUOTE = "33333333-3333-4333-8333-333333333333"
    const quotes = [{ id: QUOTE, shop_id: "shop-a", status: "accepted", lead_id: LEAD, customer_id: "cust-1", line_items: [], total_cents: 70000 }]
    const note = (asked_for: unknown, over: Row = {}, about: Row = {}) => ({ shop_id: "shop-a", customer_id: "cust-1", metadata: { quote_id: QUOTE, event: "accepted_no_booking", asked_for, ...about }, ...over })
    const page = async () => (renderToStaticMarkup(await NewBookingPage({ searchParams: Promise.resolve({ quote: QUOTE }) }))).replace(/\s/g, " ")
    it("is shown on the shop's clock and starts the form, where the owner can change it", async () => {
      database({ quotes, interactions: [note("2026-12-18T22:00:00.000Z")] })
      const html = await page()
      expect(html).toContain("They asked for")
      expect(html).toContain("Fri, Dec 18, 2:00 PM PST")
      expect(html).toContain('value="2026-12-18T14:00"')
    })
    it("is only shown, not filled in, once it has passed", async () => {
      database({ quotes, interactions: [note("2026-12-12T22:00:00.000Z")] })
      const html = await page()
      expect(html).toContain("Sat, Dec 12, 2:00 PM PST")
      expect(html).not.toContain('value="2026-12-12T14:00"')
    })
    it("is never taken from another shop or quote, a different event, or a note that holds no time", async () => {
      const time = "2026-12-18T22:00:00.000Z"
      for (const other of [note(time, { shop_id: "shop-b" }), note(time, {}, { quote_id: "other" }), note(time, {}, { event: "accepted" }), note(undefined), note("soon")]) {
        database({ quotes, interactions: [other] })
        const html = await page()
        expect(html).toContain("<form")
        expect(html).not.toContain("They asked for")
        expect(html).not.toContain("2026-12-18T14:00")
      }
    })
    it("that could not be read stops the page, so a request is never missed in silence", async () => {
      database({ quotes }, { fail: "interactions" })
      const html = await page()
      expect(html).toContain("This job could not be read")
      expect(html).not.toContain("<form")
    })
  })
  it("says the calendar is needed before approval, and where to connect it", async () => {
    database({ shops: [{ id: "shop-a", timezone: ZONE, aurinko_access_token_enc: null, aurinko_account_id: null }] })
    const html = await open(LEAD)
    expect(html).toContain("it cannot be approved until you connect one")
    expect(links(html)).toEqual(["/settings#email"])
  })
  it.each([
    ["no lead chosen", undefined, {}, "Choose a job to book", "/customers"],
    ["another shop's lead", LEAD, { leads: [{ id: LEAD, shop_id: "shop-b", customer_name: "Hidden", phone: "+15035550100" }] }, "Choose a job to book", "/customers"],
    ["a booking waiting", LEAD, { pending_actions: [{ id: "card-9", shop_id: "shop-a", action_type: "book_appointment", status: "pending", payload: { lead_id: LEAD } }] }, "A booking is waiting for you", "/approvals/card-9"],
    ["a job booked", LEAD, { appointments: [{ id: "job-1", shop_id: "shop-a", lead_id: LEAD, scheduled_at: "2026-12-21T02:00:00Z" }] }, "This job is already on the calendar", "/calendar?week=2026-12-20"],
    ["no contact", LEAD, { customers: [{ id: "cust-1", shop_id: "shop-a", name: "Dana", phone: null, email: null }] }, "Add a way to reach them first", "/customers/cust-1"],
  ])("%s: says so and offers one way on", async (_label, lead, tables, title, href) => {
    database(tables as Record<string, Row[]>)
    const html = await open(lead)
    expect(html).toContain(title)
    expect(links(html)).toEqual([href])
    expect(html).not.toContain("<form")
    expect(html).not.toContain("Hidden")
  })
  it("an unreadable lead says so, with no form", async () => {
    database({}, { fail: "appointments" })
    const html = await open(LEAD)
    expect(html).toContain("This job could not be read")
    expect(html).not.toContain("<form")
  })
})
