import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { listCalendarEvents, listCalendars } from "@/lib/aurinko"
import { calendarConflicts } from "@/lib/availability"
import { eventSpan } from "@/lib/calendar-span"
import { acceptTurn, signed } from "@/lib/conversation-agent/write"
import { calendarKnown } from "@/lib/playbook"
import { calendarOptions, listShopEvents, needsCalendarPick, readCalendars } from "@/lib/shop-calendars"
import type { ShopRow } from "@/lib/types/database"

/** The provider's published format (its swagger file, read 2026-12-24): GET, `records`, `nextPageToken`, `dateOnly`. */
const RANGE = { timeMin: "2027-01-04T00:00:00Z", timeMax: "2027-01-05T00:00:00Z" }
const settings = (google: unknown) => ({ calendar: { google } }) as unknown as ShopRow["settings"]
const three = settings({ read: [{ id: "primary", name: "Shop" }, { id: "bay1", name: "Bay 1" }, { id: "bay2", name: "Bay 2" }], book_in: "bay1" })
const at = (from: string, to: string) => ({ start: { dateTime: `2027-01-04T${from}:00Z`, timezone: "UTC" }, end: { dateTime: `2027-01-04T${to}:00Z`, timezone: "UTC" } })
const fetchMock = vi.fn<typeof fetch>()
const answer = (pages: Record<string, unknown[] | number>) =>
  fetchMock.mockImplementation(async (input) => {
    const url = new URL(String(input))
    const id = decodeURIComponent(url.pathname.split("/calendars/")[1]?.split("/")[0] ?? "list")
    const got = pages[id + (url.searchParams.get("pageToken") ?? "")]
    if (typeof got === "number" || !got) return new Response("{}", { status: typeof got === "number" ? got : 404 })
    return new Response(JSON.stringify({ records: got, nextPageToken: pages[`${id}p2`] && !url.searchParams.get("pageToken") ? "p2" : "" }))
  })
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock) })
afterEach(() => vi.unstubAllGlobals())

describe("reading a calendar", () => {
  it("asks the way the provider accepts, and reads every page", async () => {
    answer({ primary: [{ id: "a", ...at("09:00", "10:00") }], primaryp2: [{ id: "b", ...at("11:00", "12:00") }] })
    expect((await listCalendarEvents("tok", "primary", RANGE)).map((e) => e.id)).toEqual(["a", "b"])
    for (const [, init] of fetchMock.mock.calls) { expect(init?.method ?? "GET").toBe("GET"); expect(init?.body).toBeUndefined() }
    expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get("timeMin")).toBe(RANGE.timeMin)
  })
  it("a calendar that never ends, or an answer with no list, is an error, never an empty day", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ records: [], nextPageToken: "again" })))
    await expect(listCalendarEvents("tok", "primary", RANGE)).rejects.toThrow("too many pages")
    fetchMock.mockImplementation(async () => new Response("{}"))
    await expect(listCalendarEvents("tok", "primary", RANGE)).rejects.toThrow("no list")
  })
  it("reads the provider's all-day entries, and skips free time and cancelled meetings", async () => {
    answer({ primary: [
      { id: "ppf", subject: "Porsche PPF", start: { dateOnly: "2027-01-04" }, end: { dateOnly: "2027-01-06" }, showAs: "free" },
      { id: "free", subject: "Maybe lunch", showAs: "free", ...at("12:00", "13:00") },
      { id: "off", subject: "Detail", meetingInfo: { canceled: true }, ...at("14:00", "15:00") },
    ] })
    const [ppf, free, off] = await listCalendarEvents("tok", "primary", RANGE)
    expect(ppf.allDay).toEqual({ from: "2027-01-04", to: "2027-01-05" })
    expect(eventSpan(ppf, "UTC")).toMatchObject({ allDay: true, whole: false }) // Google calls every all-day entry free
    expect([eventSpan(free, "UTC"), eventSpan(off, "UTC")]).toEqual(["nothing", "nothing"])
  })
  it("lists shared calendars too, and which ones it may add to", async () => {
    answer({ list: [{ id: "me@x.test", name: "Me", primary: true, accessRole: "owner" }, { id: "b1", name: " Bay 1 ", accessRole: "writer" }, { id: "r", accessRole: "reader" }] })
    expect(await listCalendars("tok")).toEqual([{ id: "me@x.test", name: "Me", primary: true, writable: true }, { id: "b1", name: "Bay 1", primary: false, writable: true }, { id: "r", name: "Untitled calendar", primary: false, writable: false }])
    expect(String(fetchMock.mock.calls[0][0])).toContain("withShared=true")
  })
})

describe("the shop's calendars together", () => {
  it("is the main one until the owner picks, and books only on one it reads", () => {
    expect(readCalendars({})).toEqual({ read: [{ id: "primary", name: "" }], bookIn: "primary" })
    expect(readCalendars(three)).toMatchObject({ bookIn: "bay1" })
    expect(readCalendars(settings({ read: [{ id: "bay2", name: "" }], book_in: "gone" })).bookIn).toBe("bay2")
    expect(readCalendars(settings({ read: [null, { id: 4 }] })).read).toEqual([{ id: "primary", name: "" }])
  })
  it("sees a job on any of them, and counts one shared by two only once", async () => {
    const shared = { id: "s", subject: "Tint", ...at("09:00", "12:00") }
    answer({ primary: [], bay1: [shared], bay2: [shared, { id: "x", subject: "Detail", ...at("13:00", "15:00") }] })
    const events = await listShopEvents("tok", three, RANGE)
    expect(events.map((e) => e.id)).toEqual(["s", "x"])
    const start = Date.parse("2027-01-04T13:30:00Z")
    expect(calendarConflicts(events, start, start + 3_600_000, new Set())).toHaveLength(1)
  })
  it("one that can't be read fails the whole read, so a missing bay never looks free", async () => {
    answer({ primary: [], bay1: 500, bay2: [] })
    await expect(listShopEvents("tok", three, RANGE)).rejects.toThrow()
  })
  it("one person's vacation takes one bay; closed on the main calendar closes the shop", async () => {
    const day = { start: { dateOnly: "2027-01-04" }, end: { dateOnly: "2027-01-05" } }
    answer({ primary: [{ id: "c", subject: "Closed", ...day }], bay1: [{ id: "v", subject: "Mike vacation", ...day }], bay2: [] })
    expect((await listShopEvents("tok", three, RANGE)).map((e) => [e.id, (eventSpan(e, "UTC") as { whole: boolean }).whole])).toEqual([["c", true], ["v", false]])
  })
})

describe("choosing them", () => {
  const list = [{ id: "me@x.test", name: "Me", primary: true, writable: true }, { id: "b1", name: "Bay 1", primary: false, writable: true }, { id: "sam", name: "Sam", primary: false, writable: false }, { id: "en.usa#holiday@group.v.calendar.google.com", name: "Holidays in United States", primary: false, writable: false }]
  it("offers what could hold jobs, ticked where Gradia can add to it, then remembers the owner's choice", () => {
    expect(calendarOptions(list, {}).map((o) => [o.id, o.picked])).toEqual([["primary", true], ["b1", true], ["sam", false]])
    expect(calendarOptions(list, settings({ read: [{ id: "sam", name: "Sam" }] })).filter((o) => o.picked).map((o) => o.id)).toEqual(["sam"])
  })
  it("a freshly connected account isn't enough until they've picked", () => {
    const shop = (google: unknown) => ({ settings: settings(google), aurinko_account_id: 1, aurinko_access_token_enc: "x" }) as never
    expect([needsCalendarPick(settings({ choose: true })), needsCalendarPick(three), needsCalendarPick({})]).toEqual([true, false, false])
    expect([calendarKnown(shop({ choose: true })), calendarKnown(shop({ read: [{ id: "primary", name: "" }] })), calendarKnown(shop(undefined))]).toEqual([false, true, true])
  })
})

describe("a reply always says who it's from", () => {
  it("adds the shop's name once, only when the reply left it out", () => {
    expect(signed("What's the car?", "Demo Detail")).toBe("What's the car? — Gradia at Demo Detail")
    expect(signed("Thanks from demo detail!", "Demo Detail")).toBe("Thanks from demo detail!")
    expect(signed("Hi", null)).toBe("Hi")
  })
})

describe("a time that isn't open", () => {
  const facts = "Open times:\n1. Wed, Dec 23, 9:00 AM PST"
  const says = (reply: string, asked = "can you do Saturday at 6pm?") => acceptTurn({ action: "reply", reply, opening: null, owner_reason: null }, { openings: [], facts, asked }).ok
  it("may be named only to say no to it", () => {
    expect(says("Saturday at 6pm isn't open, but we have Wed at 9 AM. Does that work?")).toBe(true)
    expect(says("We don't have 6pm Saturday open. Wed at 9 AM?")).toBe(true)
    for (const bad of ["Saturday at 6pm works!", "6pm isn't open, but 7pm is.", "6pm isn't a problem.", "Wed isn't open, 6pm is great"]) expect(says(bad), bad).toBe(false)
    expect(says("5pm isn't open. Wed at 9 AM?")).toBe(false) // nobody asked about 5
  })
})
