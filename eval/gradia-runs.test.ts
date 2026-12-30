import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
import { AUTOMATION_KEYS, loadAutomationConfigs } from "@/lib/automations"
import { LEAD_CHASE_DAYS } from "@/lib/automation-sweeps"
import { goesOutAlone, runLine } from "@/lib/data/run-status"
import type { QuotableService } from "@/lib/quotes"
import { askedFor, firstMessage, optionsFor, workShop } from "@/lib/run-new-leads"
import { askWhy, isRunning, runWaitingWork, type RunShop } from "@/lib/runs"
import { STRINGS } from "@/lib/strings"
import { knownSize } from "@/lib/vehicle-size"

const T = STRINGS.runs
const running = { id: "s", owner_id: "o", name: "Cascade", plan: "active", run_mode: "run", run_since: "2026-12-24T00:00:00Z" } as unknown as RunShop

describe("what Gradia does by itself, and what it always asks about", () => {
  it.each([
    ["send_sms", { source: "sms_auto_draft" }],
    ["send_email", { source: "email_auto_draft" }],
    ["send_sms", { source: "automation:quote_followup" }],
    ["send_sms", { source: "automation:lead_chase" }],
    ["send_email", { source: "booking_confirmation" }],
    ["send_sms", { source: "gradia_quote" }],
    ["create_lead", { source: "voice" }],
    ["book_appointment", { source: "quote_page", duration_minutes: 180, duration_source: "menu" }],
  ] as const)("%s %o is routine", (type, payload) => expect(askWhy(type, payload)).toBeNull())
  it.each([
    ["send_sms", { source: "sms_auto_draft", needs_owner: true }, "needsYou"],
    ["send_sms", { source: "sms_auto_draft", purpose_review: "x" }, "edited"],
    ["send_sms", { source: "win_back" }, "campaign"],
    ["send_sms", {}, "notRoutine"],
    ["send_sms", { source: "mcp" }, "notRoutine"],
    ["send_email", { source: "owner_agent" }, "notRoutine"],
    ["book_appointment", { source: "quote_page" }, "noLength"],
    ["book_appointment", { source: "quote_page", duration_minutes: 120, duration_source: "default" }, "noLength"],
    ["book_appointment", { source: "owner_agent", duration_minutes: 60 }, "notRoutine"],
    ["cancel_appointment", { source: "voice" }, "calendarChange"],
    ["reschedule_appointment", { source: "voice" }, "calendarChange"],
    ["update_customer", { source: "sms" }, "record"],
    ["resolve_customer", {}, "record"],
    ["something_new" as never, { source: "sms_auto_draft" }, "record"],
  ] as const)("%s %o waits: %s", (type, payload, why) => expect(askWhy(type, payload)).toBe(why))

  it("is off unless released, started, not paused and paid", () => {
    expect(isRunning(running)).toBe(true)
    for (const off of [{ run_mode: null }, { run_mode: "paused" }, { run_since: null }, { plan: "past_due" }, { plan: "free" }]) expect(isRunning({ ...running, ...off } as never), JSON.stringify(off)).toBe(false)
  })
  it("a shop it isn't on for is never even read", async () => {
    const db = { from: vi.fn(), rpc: vi.fn() } as never
    for (const mode of [null, "paused"]) {
      expect(await workShop(db, { ...running, run_mode: mode } as RunShop)).toEqual({ done: 0, waiting: 0, asked: 0, leads: 0 })
      expect(await runWaitingWork(db, { ...running, run_mode: mode } as RunShop)).toEqual({ done: 0, waiting: 0, asked: 0 })
    }
    expect((db as { from: unknown }).from).not.toHaveBeenCalled()
  })
  it("each card says why it needs a person, or that it goes out by itself", () => {
    const card = (over: object) => ({ status: "pending", action_type: "send_sms", payload: { source: "sms_auto_draft" }, run_attempts: 0, run_note: null, ...over }) as never
    expect(runLine(card({}))).toBe(T.waiting)
    expect(runLine(card({ run_note: T.wait.quietHours }))).toBe(T.wait.quietHours)
    expect(goesOutAlone(card({ run_attempts: 3 }))).toBe(false)
    expect(runLine(card({ run_attempts: 3, run_note: T.why.answered }))).toBe(T.why.answered)
    expect(goesOutAlone(card({ status: "edit_requested" }))).toBe(false)
    expect(runLine(card({ payload: { source: "win_back" } }))).toBe(T.why.campaign)
  })
})

describe("the first reply to a new lead", () => {
  const flat = { id: "1", name: "Full Detail", price_cents: 25_000, duration_minutes: 180, base_price_by_size: null, duration_by_size: null, condition_multipliers: null } as unknown as QuotableService
  const sized = { ...flat, id: "2", name: "Ceramic Coating", base_price_by_size: { sedan: 90_000, truck_suv: 120_000 } } as unknown as QuotableService
  const free = { ...flat, id: "3", name: "Paint Correction", price_cents: 0 } as unknown as QuotableService
  const y = { year: 2022, make: "Tesla", model: "Model Y" } as never
  const none = { year: null, make: null, model: null } as never
  const say = (service: QuotableService | null, vehicle: never, size: "truck_suv" | null = null) => firstMessage({ shopName: "Cascade", name: "Ada Rivera", vehicle, service, size })

  it("quotes only when the menu gives one exact price", () => {
    expect(say(flat, none)).toMatchObject({ kind: "quote", size: null })
    expect(say(sized, y, "truck_suv")).toMatchObject({ kind: "quote", size: "truck_suv" })
  })
  it("asks for what is missing, and leaves an unknown price to a person", () => {
    expect(say(null, y)).toMatchObject({ kind: "ask", body: expect.stringContaining("What would you like done on your") })
    expect(say(sized, none)).toMatchObject({ kind: "ask", body: expect.stringContaining("$900 to $1200") })
    expect(say(sized, y)).toMatchObject({ kind: "confirmPrice" })
    expect(say(free, y)).toMatchObject({ kind: "confirmPrice" })
  })
  it("never leaves a blank to fill in, or a price it made up", () => {
    for (const m of [say(null, y), say(null, none), say(sized, none), say(sized, y), say(free, y)]) {
      if (m.kind === "quote") throw new Error("not a message")
      expect(m.body).not.toMatch(/[[\]{}]|undefined|null/)
      expect((m.body.match(/\$[\d,]+/g) ?? []).every((p) => ["$900", "$1200"].includes(p))).toBe(true)
    }
  })
  it("reads the service from the form's own line, and doesn't guess", () => {
    expect(askedFor([flat, sized], "Requested service: ceramic coating\nHow much?")?.id).toBe("2")
    expect(askedFor([flat, sized], "Just looking around")).toBeNull()
    expect(askedFor([flat, sized], null)).toBeNull()
  })
  it("offers the choice when the shop sells more than one of what they asked for", () => {
    const two = { ...sized, id: "4", name: "Ceramic coating, 2 year", base_price_by_size: { sedan: 95_000, truck_suv: 120_000 } } as unknown as QuotableService
    const five = { ...sized, id: "5", name: "Ceramic coating, 5 year", base_price_by_size: { sedan: 165_000, truck_suv: 195_000 } } as unknown as QuotableService
    const tint = { ...flat, id: "6", name: "Ceramic window tint" } as unknown as QuotableService
    const menu = [two, five, tint, flat]
    const notes = "Requested service: Ceramic coating\nHow much?"
    expect(askedFor(menu, notes)).toBeNull()
    expect(optionsFor(menu, notes)).toEqual([two, five])
    const ask = (vehicle: never, size: "truck_suv" | null) => {
      const m = firstMessage({ shopName: "Cascade", name: "Ada Rivera", vehicle, service: null, options: optionsFor(menu, notes), size })
      if (m.kind !== "ask") throw new Error("should ask")
      return m.body
    }
    expect(ask(y, "truck_suv")).toBe("Hi Ada, thanks for reaching out to Cascade! Here's what we offer for your 2022 Tesla Model Y:\n- Ceramic coating, 2 year: $1200\n- Ceramic coating, 5 year: $1950\nWhich one sounds right? — Cascade")
    expect(ask(none, null)).toContain("- Ceramic coating, 5 year: $1650 to $1950\nWhich one sounds right, and what vehicle is it for?")
    expect(askedFor(menu, "Requested service: 5-year ceramic coating")?.id).toBe("5")
    for (const other of ["Requested service: Full Detail", "Requested service: Headlights", "Ceramic coating?", null]) expect(optionsFor(menu, other)).toEqual([])
    expect(optionsFor([sized, two, five], notes)).toEqual([])
  })
  it("doesn't tell the owner a service is missing when they sell two kinds of it", () => {
    const code = readFileSync("src/lib/run-new-leads.ts", "utf8")
    const note = code.slice(code.indexOf("async function noteMissing"))
    expect(note.indexOf("serviceOptions(menu, asked).length > 0) return")).toBeGreaterThan(0)
    expect(note.indexOf("serviceOptions(")).toBeLessThan(note.indexOf("put_shop_suggestion"))
  })
  it("knows the size of common vehicles and leaves the rest alone", () => {
    expect(knownSize({ make: "Tesla", model: "Model Y" })).toBe("truck_suv")
    expect(knownSize({ make: "Jeep", model: "Grand Cherokee L" })).toBe("truck_suv")
    expect(knownSize({ make: "Honda", model: "Civic" })).toBe("sedan")
    for (const v of [{ make: "Tesla", model: null }, { make: null, model: "Civic" }, { make: "Lucid", model: "Air" }]) expect(knownSize(v)).toBeNull()
  })
})

describe("follow-ups", () => {
  const db = { from: () => ({ select: () => ({ eq: async () => ({ data: [], error: null }) }) }) } as never
  it("checks in with a quiet lead on days 1, 3 and 7", () => expect(LEAD_CHASE_DAYS).toEqual([1, 3, 7]))
  it("nothing changes for a shop without the switch; with it, every follow-up is on and finished in one place", async () => {
    const before = await loadAutomationConfigs(db, "s")
    expect([...before.values()].some((c) => c.enabled && c.mode === "autopilot")).toBe(false)
    expect(before.get("lead_chase")?.enabled).toBe(false)
    expect(AUTOMATION_KEYS).not.toContain("lead_chase")
    const on = await loadAutomationConfigs(db, "s", "run")
    expect([...on.values()].every((c) => c.enabled && c.mode === "approval")).toBe(true)
  })
})

describe("the database is the floor", () => {
  const sql = readFileSync("supabase/migrations/20261227120000_gradia_runs.sql", "utf8")
  it("an unset switch is a no, and only the owner's switch starts it", () => {
    expect(sql).toMatch(/runs:=coalesce\([\s\S]{0,400},false\);/)
    expect(sql).toMatch(/set_run_mode[\s\S]*team_is_owner\(p_shop\)/)
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.accept_intake_lead_running(uuid,uuid,integer,uuid) TO service_role;")
  })
  it("only routine kinds of work can ever run", () => {
    expect(sql).toContain("p_type IN ('create_lead','send_sms','send_email','book_appointment','create_quote')")
    expect(sql).toContain("NOT IN ('','win_back','mcp','owner_agent','gradia_agent')")
  })
})
