// @vitest-environment jsdom
import { createElement, type ReactNode } from "react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  shop: null as Record<string, unknown> | null,
  mirrored: [] as { aurinko_event_id: string }[],
  mirroredError: null as { message: string } | null,
  list: vi.fn(),
  token: vi.fn(),
  upcoming: vi.fn(),
  configure: vi.fn(),
  listForms: vi.fn(),
  complete: vi.fn(),
  push: vi.fn(),
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: h.push }) }))
vi.mock("next/link", () => ({ default: ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => createElement("a", { href, className }, children) }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock("@/app/actions/jobs", () => ({ blockTime: vi.fn(), rescheduleJob: vi.fn(), setJobStatus: vi.fn() }))
vi.mock("@/app/actions/google-calendar", () => ({ getGoogleUpcoming: h.upcoming }))
vi.mock("@/app/actions/onboarding", () => ({ completeOnboarding: h.complete, saveOnboardingProgress: vi.fn() }))
vi.mock("@/app/actions/public-intake-forms", () => ({ configurePublicIntakeForm: h.configure, listPublicIntakeForms: h.listForms }))
vi.mock("@/app/actions/public-intake-tests", () => ({ removePublicIntakeTest: vi.fn(), runPublicIntakeTest: vi.fn() }))
vi.mock("@/app/actions/preview-urable", () => ({ previewUrableCustomers: vi.fn() }))
vi.mock("@/app/actions/recovery", () => ({ approveRecoveryCandidates: vi.fn(), getRecoveryErrorReport: vi.fn() }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-a", name: "Synthetic A" }) }))
vi.mock("@/lib/aurinko", () => ({ getAccessTokenForShop: h.token, listCalendarEvents: h.list }))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {}
      for (const m of ["select", "eq", "gte", "lt", "not", "limit"]) chain[m] = () => chain
      chain.maybeSingle = async () => ({ data: h.shop, error: null })
      chain.then = (resolve: (r: unknown) => unknown) =>
        resolve(table === "appointments" ? { data: h.mirrored, error: h.mirroredError } : { data: null, error: null })
      return chain
    },
  }),
}))

import { CalendarWeekView } from "@/components/gradia/calendar-week"
import { CalendarStep, CustomersStep, LeadsStep } from "@/components/gradia/onboarding-connect-steps"
import { emailReadiness } from "@/lib/channel-readiness"
import { connectionStatus } from "@/lib/data/connections"
import type { CalendarWeek } from "@/lib/data/calendar"
import { loadGoogleWeek } from "@/lib/data/google-week"
import { hasMailCredential } from "@/lib/google-access"
import { googleEventsOnDay, toGoogleWeek, type GoogleWeek } from "@/lib/google-week"
import { weekOfKey } from "@/lib/shop-day"
import { readShopTimeZone } from "@/lib/shop-time-zone"
import { websiteOrigin, webPersonMessage } from "@/lib/website-origin"
import { DEFAULT_WORKING_HOURS } from "@/lib/working-hours"

const ZONE = "America/Los_Angeles"
const RANGE = { startIso: "2026-12-21T08:00:00.000Z", endIso: "2026-12-28T08:00:00.000Z" }
const raw = (id: string, start: string | null, end: string | null, subject: string | null = `Event ${id}`) =>
  ({ id, subject, start, end, location: null })

beforeEach(() => {
  h.shop = { id: "shop-a", aurinko_account_id: 7, aurinko_access_token_enc: "enc", aurinko_token_expires_at: null }
  h.mirrored = []
  h.mirroredError = null
  for (const fn of [h.list, h.token, h.upcoming, h.configure, h.listForms, h.complete, h.push]) fn.mockReset()
  h.token.mockResolvedValue("token")
  h.list.mockResolvedValue([])
})
afterEach(cleanup)

describe("a calendar-only connection never counts as email", () => {
  const both = { aurinko_access_token_enc: "enc", aurinko_account_id: 7, aurinko_subscription_id: "sub", settings: {} }
  const calendarOnly = { ...both, aurinko_subscription_id: null, settings: { google_access: "calendar" } }
  it("connection truth, readiness and the send gate agree", () => {
    expect(connectionStatus(calendarOnly)).toMatchObject({ email: { connected: false, identity: null }, calendar: { connected: true } })
    expect(connectionStatus(both)).toMatchObject({ email: { connected: true }, calendar: { connected: true } })
    expect(hasMailCredential(calendarOnly)).toBe(false)
    expect(hasMailCredential(both)).toBe(true)
    expect(emailReadiness(calendarOnly as never, true).state).toBe("not_set_up")
    expect(emailReadiness(both as never, true).state).toBe("ready")
  })
})

describe("the shop's own Google events", () => {
  it("drops copies of Gradia bookings, sorts, and counts events with no usable time", () => {
    const week = toGoogleWeek(
      [raw("b", "2026-12-22T20:00:00Z", "2026-12-22T21:00:00Z"), raw("a", "2026-12-22T17:00:00Z", "2026-12-22T18:00:00Z"),
        raw("mine", "2026-12-22T17:00:00Z", "2026-12-22T18:00:00Z"), raw("x", null, null), raw("y", "2026-12-22T18:00:00Z", "2026-12-22T17:00:00Z")],
      new Set(["mine"])
    )
    expect(week.events.map((e) => e.id)).toEqual(["a", "b"])
    expect(week.unplaced).toBe(2)
  })
  it("clamps an overnight event to each day and marks a full day", () => {
    const days = weekOfKey("2026-12-21", ZONE).map((d) => ({ startIso: d.start.toISOString(), endIso: d.end.toISOString() }))
    const { events } = toGoogleWeek([raw("trip", "2026-12-22T06:00:00Z", "2026-12-23T20:00:00Z")], new Set())
    expect(googleEventsOnDay(events, days[0])[0]).toMatchObject({ allDay: false, startMinutes: 22 * 60, endMinutes: 24 * 60 })
    expect(googleEventsOnDay(events, days[1])[0].allDay).toBe(true)
    expect(googleEventsOnDay(events, days[2])[0]).toMatchObject({ allDay: false, startMinutes: 0, endMinutes: 12 * 60 })
    expect(googleEventsOnDay(events, days[3])).toEqual([])
  })
  it("reads the shop's calendar and leaves out Gradia's own bookings", async () => {
    h.list.mockResolvedValue([raw("a", "2026-12-22T17:00:00Z", "2026-12-22T18:00:00Z"), raw("mine", "2026-12-22T19:00:00Z", "2026-12-22T20:00:00Z")])
    h.mirrored = [{ aurinko_event_id: "mine" }]
    const week = await loadGoogleWeek(RANGE)
    expect(week).toMatchObject({ state: "ok", events: [{ id: "a" }] })
    expect(h.list.mock.calls[0].slice(0, 3)).toEqual(["token", "primary", { timeMin: RANGE.startIso, timeMax: RANGE.endIso }])
  })
  it("a failed read is never an empty week, and nothing from the provider is logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    h.list.mockRejectedValue(new Error("owner@example.test secret event"))
    expect(await loadGoogleWeek(RANGE)).toEqual({ state: "unavailable" })
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret")
    warn.mockRestore()
    h.list.mockResolvedValue([])
    h.mirroredError = { message: "x" } // can't tell copies apart, so don't guess
    expect(await loadGoogleWeek(RANGE)).toEqual({ state: "unavailable" })
    h.shop = { id: "shop-a", aurinko_account_id: null, aurinko_access_token_enc: null }
    expect(await loadGoogleWeek(RANGE)).toEqual({ state: "not_connected" })
  })
})

describe("Calendar page", () => {
  const week = (): CalendarWeek => {
    const tz = readShopTimeZone({ timezone: ZONE, settings: {} })
    const days = weekOfKey("2026-12-21", ZONE)
    return {
      weekStartIso: days[0].start.toISOString(), weekKey: days[0].key,
      days: days.map((d) => ({ key: d.key, startIso: d.start.toISOString(), endIso: d.end.toISOString() })),
      todayKey: "2026-12-22", zone: tz.zone, zoneLabel: tz.label, zoneConfirmed: tz.confirmed, zoneFallback: tz.fallback,
      jobs: [], workingHours: DEFAULT_WORKING_HOURS,
    }
  }
  const show = async (google: GoogleWeek, googleAvailable = true) => {
    const promise = Promise.resolve(google)
    const view = render(<CalendarWeekView initial={week()} google={promise} googleAvailable={googleAvailable} />)
    await act(async () => { await promise })
    return view.container
  }
  it("shows Google events as events that can't be dragged or opened as jobs", async () => {
    const out = await show(toGoogleWeek([raw("a", "2026-12-22T17:00:00Z", "2026-12-22T18:00:00Z", "Dentist")], new Set()))
    const block = out.querySelector("[data-google-event]")!
    expect(block.textContent).toContain("9:00 AM Dentist")
    expect(block.tagName).toBe("DIV")
    expect(block.getAttribute("draggable")).toBeNull()
    expect(out.textContent).toContain("1 from Google Calendar")
    expect(out.textContent).not.toContain("Nothing on the books")
  })
  it("offers one click to connect, returning to the same week", async () => {
    await show({ state: "not_connected" })
    expect(screen.getByRole("link", { name: "Connect Google Calendar" }).getAttribute("href")).toBe(
      "/api/aurinko/auth/start?access=calendar&next=%2Fcalendar%3Fweek%3D2026-12-21"
    )
  })
  it("offers no connect button the deployment can't honor", async () => {
    await show({ state: "not_connected" }, false)
    expect(screen.queryByRole("link", { name: "Connect Google Calendar" })).toBeNull()
  })
  it("says a failed read is a failed read", async () => {
    const out = await show({ state: "unavailable" })
    expect(out.textContent).toContain("only Gradia jobs are shown")
    expect(out.textContent).not.toContain("Nothing else is on it")
  })
})

describe("setup steps", () => {
  const noop = () => {}
  it("the calendar step connects in one click and explains a refusal", () => {
    render(<CalendarStep connected={false} available problem="calendar_denied" zone={ZONE} onBack={noop} onContinue={noop} />)
    expect(screen.getByRole("link", { name: "Connect Google Calendar" }).getAttribute("href")).toContain("access=calendar")
    expect(screen.getByRole("alert").textContent).toContain("leave the calendar box ticked")
    expect(screen.getByRole("button", { name: "Do this later" })).toBeTruthy()
  })
  it("proves the connection with the owner's real events", async () => {
    h.upcoming.mockResolvedValue(toGoogleWeek([raw("a", "2026-12-22T17:00:00Z", "2026-12-22T18:00:00Z", "Tesla coating")], new Set()))
    render(<CalendarStep connected available problem={null} zone={ZONE} onBack={noop} onContinue={noop} />)
    expect(await screen.findByText("Tesla coating")).toBeTruthy()
    expect(screen.getByText("1 event in the next seven days:")).toBeTruthy()
  })
  it("doesn't offer an import the plan would refuse", () => {
    render(<CustomersStep shopId={SHOP} shopName="Synthetic A" canImport={false} onBack={noop} onContinue={noop} />)
    expect(screen.queryByText("Drop your file here")).toBeNull()
    expect(screen.getByText(/starts once your plan is active/)).toBeTruthy()
    cleanup()
    render(<CustomersStep shopId={SHOP} shopName="Synthetic A" canImport onBack={noop} onContinue={noop} />)
    expect(screen.getByText("Drop your file here")).toBeTruthy()
    const source = screen.getByLabelText("Where is your customer list?")
    fireEvent.change(source, { target: { value: "housecall" } })
    expect(screen.getByRole("link", { name: "How to export from Housecall Pro" })).toBeTruthy()
    expect(screen.getByText("Import into Synthetic A")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Do this later" })).toBeTruthy()
    fireEvent.change(source, { target: { value: "urable" } })
    expect(screen.queryByLabelText("Read-only API key")).toBeNull()
    expect(screen.queryByRole("link", { name: "How to export from Housecall Pro" })).toBeNull()
  })

  const SHOP = "11111111-1111-4111-8111-111111111111"
  const leads = () => render(
    <LeadsStep shopId={SHOP} shopName="Synthetic A" website={{ ok: true, forms: [] }} evidence={{ ok: true, evidence: [] }} appOrigin="https://app.example" onBack={noop} />
  )
  const turnOn = async (address: string) => {
    fireEvent.change(screen.getByLabelText("Your website address"), { target: { value: address } })
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Turn on website leads" })) })
  }
  it("turns on one form from a pasted address, and a lost answer retries the same form", async () => {
    h.configure.mockRejectedValueOnce(new Error("lost"))
    leads()
    await turnOn("www.synthetic-shop.com/contact")
    expect(screen.getByRole("alert").textContent).toContain("Try again")
    const first = h.configure.mock.calls[0][0]
    expect(first).toMatchObject({ shopId: SHOP, origin: "https://www.synthetic-shop.com", enabled: true, revision: 0 })
    h.configure.mockResolvedValue({ ok: false, message: "Configuration could not be confirmed." }) // already saved the first time
    h.listForms.mockResolvedValue({ ok: true, forms: [{ id: first.formId, shop_id: SHOP, allowed_origin: first.origin, enabled: true, revision: 1 }] })
    await turnOn("www.synthetic-shop.com/contact")
    expect(h.configure.mock.calls[1][0].formId).toBe(first.formId)
    expect(screen.getByText("Website leads are on for https://www.synthetic-shop.com")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Copy message for your web person" })).toBeTruthy()
  })
  it("refuses something that isn't a website without calling the server", async () => {
    leads()
    await turnOn("my shop")
    expect(screen.getByRole("alert").textContent).toContain("Enter your website address")
    expect(h.configure).not.toHaveBeenCalled()
  })
  it("finishes without a website, and only on a confirmed save", async () => {
    h.complete.mockResolvedValueOnce({ ok: false, error: "Settings changed." }).mockResolvedValueOnce({ ok: true })
    leads()
    const finish = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Finish setup" })) })
    await finish()
    expect(h.push).not.toHaveBeenCalled()
    await finish()
    expect(h.push).toHaveBeenCalledWith("/dashboard?welcome=1")
  })
})

describe("website address", () => {
  it.each([
    ["myshop.com", "https://myshop.com"],
    [" https://www.MyShop.com/contact?x=1 ", "https://www.myshop.com"],
    ["http://myshop.com", "https://myshop.com"],
  ])("reads %s as an exact origin", (input, origin) => expect(websiteOrigin(input)).toBe(origin))
  it.each(["", "my shop", "localhost", "javascript:alert(1)", "ftp://myshop.com", "https://user:pw@myshop.com"])(
    "refuses %s", (input) => expect(websiteOrigin(input)).toBeNull()
  )
  it("tells the web person the one address the form works on", () => {
    const message = webPersonMessage({ shopName: "Synthetic A", origin: "https://www.myshop.com", snippet: "<form></form>" })
    expect(message).toContain("It only works on that exact address.")
    expect(message.endsWith("<form></form>")).toBe(true)
  })
})
