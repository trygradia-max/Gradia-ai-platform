import { readFileSync } from "node:fs"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { OperatingHomeView } from "@/components/gradia/home/operating-home-view"
import type { OperatingHome } from "@/lib/data/operating-home"
import type { OperationsQueuePage } from "@/lib/operations-queue-reader"
import {
  attentionCount, buildAttention, buildBooked, buildOpenQuotes, buildToday, callSwitch, customerActionPermission,
  type AttentionAction, type HomeShop, type JobRow,
} from "@/lib/operating-home"
import { formatTimeRange, resolveTimeZone, shopDate, shopDay, shopWeek } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"

const ZONE = "America/Los_Angeles"
const NOW = new Date("2026-12-02T03:30:00Z") // Tuesday Dec 1, 7:30 PM in Portland

describe("shop-local windows", () => {
  it("uses the shop's day, not the server's", () => {
    const day = shopDay(NOW, ZONE)
    expect([day.start.toISOString(), day.end.toISOString()]).toEqual(["2026-12-01T08:00:00.000Z", "2026-12-02T08:00:00.000Z"])
    expect(shopDate(NOW, ZONE)).toBe("2026-12-01")
    const week = shopWeek(NOW, ZONE)
    expect([week.start.toISOString(), week.end.toISOString()]).toEqual(["2026-11-30T08:00:00.000Z", "2026-12-07T08:00:00.000Z"])
  })
  it("keeps daylight-saving days 23 and 25 hours, and a Sunday in the week that started Monday", () => {
    const hours = (w: { start: Date; end: Date }) => (w.end.getTime() - w.start.getTime()) / 3_600_000
    expect(hours(shopDay(new Date("2026-03-08T20:00:00Z"), ZONE))).toBe(23)
    expect(hours(shopDay(new Date("2026-11-01T20:00:00Z"), ZONE))).toBe(25)
    expect(shopWeek(new Date("2026-12-06T20:00:00Z"), ZONE).start.toISOString()).toBe("2026-11-30T08:00:00.000Z")
  })
  it("flags an unusable zone and never invents an end time", () => {
    expect(resolveTimeZone("Not/AZone")).toEqual({ zone: "UTC", fallback: true })
    expect(resolveTimeZone(null).fallback).toBe(true)
    expect(formatTimeRange("2026-12-01T16:30:00Z", 150, ZONE)).toBe("8:30–11:00 AM")
    expect(formatTimeRange("2026-12-01T16:30:00Z", null, ZONE)).toBe("8:30 AM")
  })
})

type Item = Extract<OperationsQueuePage, { status: "ready" }>["items"][number]
const item = (id: string, actionType: "book_appointment" | "send_sms" | "create_lead", state: Item["state"] = "needs_review"): Item => ({
  workKey: `pending_action:${id}`, state, observedAt: "2026-12-01T10:00:00Z",
  sources: [{ kind: "pending_action", id, actionType, href: `/approvals/${id}` }],
})
const page = (items: Item[], hasMore = false): OperationsQueuePage => ({
  status: "ready", items, hasMore, observedAt: NOW.toISOString(), nextCursor: null,
  countsInLoadedWindow: { needsReview: 0, outcomeUnconfirmed: 0 },
})
const action = (id: string, payload: Record<string, unknown>, over: Partial<AttentionAction> = {}): [string, AttentionAction] => [
  id, { id, action_type: "book_appointment", status: "pending", payload, ...over },
]

describe("needs your attention", () => {
  it("puts unconfirmed outcomes and recorded conflicts first, and links to the record rather than acting", () => {
    const view = buildAttention(
      page([item("lead", "create_lead"), item("sms", "send_sms", "outcome_unconfirmed"), item("book", "book_appointment")]),
      new Map([action("book", { customer_name: "Alex Morgan", availability: { conflicts: [{}], available: false, calendar: "checked" } })]),
      ZONE
    )
    if (view.status !== "ready") throw new Error("expected ready")
    expect(view.items.map((i) => i.kind)).toEqual(["unconfirmed", "conflict", "approval"])
    expect(view.items.map((i) => i.href)).toEqual(["/approvals/sms", "/approvals/book", "/approvals/lead"])
    expect(view.items[0].title).toBe("Text, delivery not confirmed")
    expect(view.items[0].action).toBe("Check outcome")
  })
  it.each([
    [{ error: true, conflicts: [] }, "unchecked"],
    [{ failure: { kind: "internal" }, conflicts: [] }, "unchecked"],
    [{ calendar: "unchecked", conflicts: [] }, "unchecked"],
    [{ calendar: "checked", conflicts: [] }, "approval"],
    [undefined, "approval"],
  ])("availability %j is %s, never assumed free", (availability, kind) => {
    const view = buildAttention(page([item("b", "book_appointment")]), new Map([action("b", { availability })]), ZONE)
    expect(view.status === "ready" && view.items[0].kind).toBe(kind)
  })
  it("a refused queue is unavailable and a partial window is never a total", () => {
    const refused = buildAttention({ status: "unavailable", items: [], reason: "source_unavailable", observedAt: "", nextCursor: null }, null, ZONE)
    expect(refused).toEqual({ status: "unavailable" })
    expect(attentionCount(refused)).toBeNull()
    expect(attentionCount(buildAttention(page([item("a", "send_sms")], true), null, ZONE))).toBe("1+")
  })
  it("still lists work, without invented details, when payloads could not be read", () => {
    const view = buildAttention(page([item("a", "send_sms")]), null, ZONE)
    expect(view.status === "ready" && view.items[0].detail).toBe("Open the record for details")
  })
})

const job = (over: Partial<JobRow>): JobRow => ({
  id: "j", scheduled_at: "2026-12-01T18:00:00Z", duration_minutes: 60, service_name: "Wash", confirmed_at: null, status: "booked",
  quote_id: null, pending_action_id: null, quoted_amount_cents: null, internal_note: null, vehicle_id: null, customer: { name: "A" }, ...over,
})

describe("business impact from recorded rows only", () => {
  const week = shopWeek(NOW, ZONE)
  it("uses the job amount, then the exact linked quote; unpriced and range quotes are never guessed", () => {
    const quotes = new Map([["q", { id: "q", total_cents: 5000, is_range: false }], ["r", { id: "r", total_cents: 9000, is_range: true }]])
    const { all, fromCalls } = buildBooked(
      [job({ quoted_amount_cents: 1000, pending_action_id: "call" }), job({ quote_id: "q" }), job({ quote_id: "r" }), job({}),
        job({ internal_note: "[block-time]", quoted_amount_cents: 99 }), job({ scheduled_at: "2026-12-08T18:00:00Z", quoted_amount_cents: 99 })],
      week, quotes, new Set(["call"])
    )
    expect(all).toEqual({ count: 4, priced: 2, cents: 6000 })
    expect(fromCalls).toEqual({ count: 1, priced: 1, cents: 1000 })
  })
  it("no recorded amount is null, not zero dollars; unreadable call links are null, not none", () => {
    const r = buildBooked([job({})], week, new Map(), null)
    expect(r.all.cents).toBeNull()
    expect(r.fromCalls).toBeNull()
    expect(buildBooked([], week, new Map(), new Set()).all.cents).toBe(0)
  })
  it("excludes quotes past their own validity date", () => {
    const q = (valid_until: string | null, is_range = false) => ({ id: "x", total_cents: 100, is_range, valid_until })
    expect(buildOpenQuotes([q("2026-11-30"), q("2026-12-01"), q(null), q(null, true)], "2026-12-01")).toEqual({ count: 3, priced: 2, cents: 200 })
  })
  it("today counts every job, shows only open ones, and labels only linked vehicles", () => {
    const today = buildToday([job({ id: "done", status: "completed" }), job({ id: "open", vehicle_id: "v", confirmed_at: "x" }), job({ id: "block", internal_note: "[block-time]" })],
      shopDay(NOW, ZONE), { vehicles: new Map([["v", "2020 Ford Transit"]]), assignees: new Map() })
    expect(today.total).toBe(2)
    expect(today.open).toMatchObject([{ id: "open", status: "confirmed", vehicle: "2020 Ford Transit", assignee: null }])
  })
})

const shop = (over: Partial<HomeShop> = {}): HomeShop => ({ timezone: ZONE, settings: {}, plan: "active", tier: "scale", voice_addon: true, voice_live: false, simulation_mode: false, ...over })

describe("agent status never claims more than the settings prove", () => {
  it("reports approval-first only when every widening switch was read", () => {
    expect(customerActionPermission(shop(), 0)).toBe("approval_required")
    expect(customerActionPermission(shop(), null)).toBe("unknown")
    expect(customerActionPermission(shop(), 1)).toBe("some_automatic")
    expect(customerActionPermission(shop({ settings: { autonomy: { overrides: { send_sms: "autonomous" } } } }), 0)).toBe("some_automatic")
    // The entitlement floor in code still forces suggest.
    expect(customerActionPermission(shop({ voice_addon: false, settings: { autonomy: { default: "autonomous" } } }), 0)).toBe("approval_required")
    // Where Gradia has its one switch, the switch is the whole answer.
    expect(customerActionPermission(shop({ run_mode: "run" }), 0)).toBe("routine_alone")
    expect(customerActionPermission(shop({ run_mode: "paused", settings: { autonomy: { default: "autonomous" } } }), 3)).toBe("approval_required")
    expect(customerActionPermission(shop({ run_mode: "run", plan: "past_due" }), 0)).toBe("approval_required")
  })
  it("a call switch is on only with passing checks, and never 'answering'", () => {
    const calls = (state: "ready" | "action_needed") => ({ channel: "calls" as const, state, reasons: [], message: "" })
    expect(callSwitch({ voice_live: false }, calls("ready"))).toBe("off")
    expect(callSwitch({ voice_live: true }, calls("ready"))).toBe("on")
    expect(callSwitch({ voice_live: true }, calls("action_needed"))).toBe("on_incomplete")
    expect(callSwitch({ voice_live: true }, null)).toBe("unknown")
  })
})

const blank: OperatingHome = {
  wrapUp: null,
  observedAt: NOW.toISOString(), zone: ZONE, zoneFallback: false, zoneLabel: "Pacific Time", zoneConfirmed: true, attention: { status: "unavailable" }, callsToday: null,
  today: null, booked: null, openQuotes: null, channels: null, agent: null, activity: null,
}
const render = (home: OperatingHome) => renderToStaticMarkup(createElement(OperatingHomeView, { home }))

describe("Operating Home render", () => {
  it("every failed read is written out: no zero, no empty-day claim, no all-clear", () => {
    const html = render(blank)
    for (const copy of ["Work status could not be verified.", "Today&#x27;s schedule could not be read.", "Unavailable", "Channel checks could not be read."]) expect(html).toContain(copy)
    expect(html).not.toMatch(/\$0|No jobs scheduled|Nothing is waiting|Nothing logged yet/)
    expect(html).not.toMatch(/>0</)
  })
  it("a verified quiet shop reads as checked and empty", () => {
    const none = { cents: 0, count: 0, priced: 0 }
    const html = render({ ...blank, attention: buildAttention(page([]), new Map(), ZONE), callsToday: 0, today: { total: 0, open: [] },
      booked: { all: none, fromCalls: none }, openQuotes: none, agent: { calls: "off", permission: "approval_required", practice: false }, activity: { items: [], incomplete: false } })
    for (const copy of ["Nothing is waiting in this view.", "No jobs scheduled today.", "Calls switched off", "Customer actions need approval"]) expect(html).toContain(copy)
    expect(html.match(/<h1/g)).toHaveLength(1)
    expect(html.match(/bg-primary text-primary-foreground/g)).toHaveLength(1) // one accent action per screen
  })
  it("a partly failed activity read is never a quiet log", () => {
    const html = render({ ...blank, activity: { items: [], incomplete: true } })
    expect(html).toContain("Some activity could not be read")
    expect(html).not.toContain("Nothing logged yet")
  })
})

describe("source locks", () => {
  const src = (p: string) => readFileSync(p, "utf8")
  const home = ["operating-home-view", "attention-panel", "today-panel", "side-panels", "recent-panel"].map((f) => src(`src/components/gradia/home/${f}.tsx`)).join("\n")
  it("Home is server-rendered, reads only, and cannot approve, send or book", () => {
    expect(home + src("src/components/gradia/operating-panel.tsx")).not.toContain('"use client"')
    expect(home).not.toMatch(/approveFromDashboard|rejectFromDashboard|onClick|<form/)
    const loader = src("src/lib/data/operating-home.ts")
    expect(loader).toContain('import "server-only"')
    expect(loader).not.toMatch(/\.(insert|update|upsert|delete)\(|createServiceClient|fetch\(/)
    expect(loader).toContain("unstable_rethrow(err)")
    for (const table of ["appointments", "call_records", "quotes", "automations", "pending_actions", "vehicles", "shop_assignments", "shop_memberships"])
      expect(loader).toMatch(new RegExp(`from\\("${table}"\\)[\\s\\S]{0,160}?\\.eq\\("shop_id", shop\\.id\\)`))
  })
  it("no Figma sample data and no unprovable claim reached the product", () => {
    const copy = JSON.stringify(STRINGS.pages.home) + JSON.stringify(STRINGS.pages.setup)
    expect(home + copy).not.toMatch(/Northside|Alex Morgan|Subaru|4,860|2,940/)
    expect(copy).not.toMatch(/Answering calls|All channels live|Delivered|!"/)
  })
  it("the header pill says what Gradia still needs, links to the Playbook, and never says live", () => {
    const pill = src("src/components/gradia/setup-progress-pill.tsx")
    expect(pill).toContain('href="/playbook"')
    expect(pill).not.toContain("All channels live")
    expect(pill).not.toContain("status-success")
  })
  it("the calm rail keeps every destination, its collapsed icons, and one current page", () => {
    const rail = src("src/components/gradia/app-sidebar.tsx")
    for (const href of ["/dashboard", "/approvals", "/activity", "/conversations", "/customers", "/calendar", "/agents", "/playbook", "/team", "/billing", "/settings"])
      expect(rail).toContain(`{ href: "${href}"`)
    expect(rail).toContain('aria-current={isActive ? "page" : undefined}')
    expect(rail).toContain("group-data-[collapsible=icon]:block")
    expect(rail).toContain("h-11")
    expect(rail).not.toContain("status-") // status tokens are for status only
  })
})
