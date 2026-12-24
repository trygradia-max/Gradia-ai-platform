// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const actions = vi.hoisted(() => Object.fromEntries(["saveMenu", "confirmMenu", "readMenuFrom", "saveShopHours", "setOnlyGradia", "loadMyCalendars", "pickMyCalendars", "learnFromMyCalendar", "decideSuggestion", "addOffer", "removeOffer", "setWeeklyNote"].map((n) => [n, vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: true }))])))
vi.mock("server-only", () => ({}))
vi.mock("@/app/actions/playbook", () => actions)
vi.mock("@/app/actions/run-mode", () => ({ setRunMode: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { CalendarPanel } from "@/components/gradia/playbook/calendar-panel"
import { MenuFiller } from "@/components/gradia/playbook/menu-filler"
import { Noticed } from "@/components/gradia/playbook/noticed"
import { PlaybookView } from "@/components/gradia/playbook/playbook-view"
import { RunCard } from "@/components/gradia/run-card"
import type { PlaybookView as Data } from "@/lib/data/playbook"
import { STRINGS } from "@/lib/strings"
import { DEFAULT_WORKING_HOURS } from "@/lib/working-hours"

const T = STRINGS.playbook
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }))
beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

describe("filling the menu", () => {
  it("a pasted list is checked on screen, corrected, and saved once", async () => {
    const saved = vi.fn()
    render(<MenuFiller readerOn={false} onSaved={saved} />)
    expect(screen.queryByRole("button", { name: T.menu.ways.website })).toBeNull() // off until its live test passes
    press(T.menu.ways.paste)
    fireEvent.change(screen.getByLabelText(T.menu.pasteLabel), { target: { value: "Full Detail - $250 sedan, $300 SUV, 4 hours\nInterior $140" } })
    press(T.menu.read)
    expect(actions.saveMenu).not.toHaveBeenCalled()
    fireEvent.change(screen.getAllByLabelText(T.menu.price)[1], { target: { value: "150" } })
    fireEvent.change(screen.getAllByLabelText(T.menu.hours)[1], { target: { value: "2" } })
    press(T.looksRight)
    await waitFor(() => expect(saved).toHaveBeenCalledOnce())
    expect(actions.saveMenu).toHaveBeenCalledExactlyOnceWith([
      { name: "Full Detail", priceDollars: 250, bySize: { sedan: 250, truck_suv: 300 }, minutes: 240 },
      { name: "Interior", priceDollars: 150, bySize: {}, minutes: 120 },
    ])
  })
  it("a long list is saved as far as it goes, and says what's left out", async () => {
    render(<MenuFiller readerOn={false} />)
    press(T.menu.ways.paste)
    fireEvent.change(screen.getByLabelText(T.menu.pasteLabel), { target: { value: "Full Detail $250 4 hours\nPet Hair Removal $25\nExtreme Restoration $650" } })
    press(T.menu.read)
    expect(screen.getByText(T.menu.leftOut(1))).toBeTruthy()
    press(T.looksRight)
    await waitFor(() => expect(actions.saveMenu).toHaveBeenCalledOnce())
    expect((actions.saveMenu.mock.calls[0][0] as { name: string; minutes: number }[]).map((r) => [r.name, r.minutes])).toEqual([["Full Detail", 240], ["Pet Hair Removal", 30]])
  })
  it("the common list has no prices in it, and adds only what the owner priced", async () => {
    render(<MenuFiller readerOn={false} />)
    press(T.menu.ways.common)
    const prices = screen.getAllByLabelText(T.menu.price) as HTMLInputElement[]
    expect(prices.length).toBeGreaterThan(3)
    expect(prices.every((p) => p.value === "")).toBe(true)
    press(T.looksRight)
    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(actions.saveMenu).not.toHaveBeenCalled()
    fireEvent.change(prices[0], { target: { value: "$120" } })
    fireEvent.change(screen.getAllByLabelText(T.menu.hours)[0], { target: { value: "2" } })
    press(T.looksRight)
    await waitFor(() => expect(actions.saveMenu).toHaveBeenCalledOnce())
    expect(actions.saveMenu.mock.calls[0][0]).toEqual([expect.objectContaining({ priceDollars: 120, minutes: 120 })])
  })
})

describe("picking the shop's calendars", () => {
  const options = [{ id: "primary", name: "office@example.test", main: true, writable: true, picked: true }, { id: "bay1", name: "Bay 1", main: false, writable: true, picked: true }, { id: "sam", name: "Sam's personal", main: false, writable: false, picked: false }]
  const facts = { connected: true, available: true, onlyGradia: false, demo: false, choose: true, names: [], lastRead: null }
  it("asks right after connecting when there's more than one, saves the ticked ones, then reads them", async () => {
    actions.learnFromMyCalendar.mockResolvedValueOnce({ state: "choose" }).mockResolvedValue({ state: "ok", entries: 40, suggestions: 1 })
    actions.loadMyCalendars.mockResolvedValue({ ok: true, options, bookIn: "primary" })
    render(<CalendarPanel facts={facts} back="/playbook" />)
    fireEvent.click(await screen.findByRole("checkbox", { name: /office@example/ }))
    // The main one was unticked, so bookings move to the one that's left.
    press(T.calendar.savePick)
    await waitFor(() => expect(actions.pickMyCalendars).toHaveBeenCalledExactlyOnceWith({ ids: ["bay1"], bookIn: "bay1" }))
    await waitFor(() => expect(actions.learnFromMyCalendar).toHaveBeenCalledTimes(2))
  })
  it("never books on one it can only read", async () => {
    actions.learnFromMyCalendar.mockResolvedValue({ state: "choose" })
    actions.loadMyCalendars.mockResolvedValue({ ok: true, options: options.map((o) => ({ ...o, picked: o.id === "sam" })), bookIn: "primary" })
    render(<CalendarPanel facts={facts} back="/playbook" />)
    await screen.findByRole("checkbox", { name: /Sam's personal/ })
    press(T.calendar.savePick)
    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(actions.pickMyCalendars).not.toHaveBeenCalled()
  })
})

describe("what Gradia noticed", () => {
  it("a yes and a no each send one answer", async () => {
    render(<Noticed items={[{ id: "s1", kind: "bays", question: "Two at a time?", from: "From 30 calendar entries", minutes: null }]} />)
    press(T.noticed.no)
    await waitFor(() => expect(actions.decideSuggestion).toHaveBeenCalledOnce())
    expect(JSON.stringify(actions.decideSuggestion.mock.calls[0])).toMatch(/s1.*false/)
  })
})

describe("the page", () => {
  const data = (over: Partial<Data> = {}): Data => ({
    missing: ["calendar", "menu", "hours"], noticed: [], calendar: { connected: false, available: true, onlyGradia: false, demo: false, choose: false, names: [], lastRead: null },
    hours: { hours: DEFAULT_WORKING_HOURS, openHolidays: false, bays: 1, daysOff: [] }, services: [], menuConfirmed: false, offers: [], winning: [], rules: [], weekly: true, today: "2026-12-24", ...over,
  })
  it("says what's left, and that it's ready only when nothing is", () => {
    const { rerender } = render(<PlaybookView p={data()} readerOn={false} emailOn={false} />)
    expect(screen.getByText(T.needs(3))).toBeTruthy()
    expect(screen.getByText(T.weekly.notYet)).toBeTruthy()
    rerender(<PlaybookView p={data({ missing: [], menuConfirmed: true, services: [{ id: "a", name: "Wash", price: "$50", time: "1 hour", ready: true }] })} readerOn={false} emailOn />)
    expect(screen.getByText(T.ready.title)).toBeTruthy()
    expect(screen.queryByText(T.weekly.notYet)).toBeNull()
  })
  it("Home offers the Playbook, not Start, until the basics are there", () => {
    const state = { run_mode: "paused", is_demo: false } as never
    const { rerender } = render(<RunCard state={state} today={null} needs={2} />)
    expect(screen.getByRole("link", { name: STRINGS.runs.openPlaybook }).getAttribute("href")).toBe("/playbook")
    expect(screen.queryByRole("button", { name: STRINGS.runs.start })).toBeNull()
    rerender(<RunCard state={state} today={null} needs={0} />)
    expect(screen.getByRole("button", { name: STRINGS.runs.start })).toBeTruthy()
  })
})
