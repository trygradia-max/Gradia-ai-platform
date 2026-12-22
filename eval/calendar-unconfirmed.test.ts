import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  token: "token-1" as string | null,
  create: vi.fn(), move: vi.fn(), remove: vi.fn(), note: vi.fn(async () => ({ ok: true, id: "i", embedded: false })),
}))
vi.mock("server-only", () => ({}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-1", name: "Shine Co" }), requireUser: async () => ({ id: "owner-1" }) }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mocks.db }))
vi.mock("@/lib/pipeline", async (original) => ({ ...(await original<object>()), moveLeadToStage: vi.fn(async () => true) }))
vi.mock("@/lib/customers", async (original) => ({ ...(await original<object>()), findOrCreateCustomer: vi.fn(async () => ({ ok: true, customer: { id: "cust-1" } })) }))
vi.mock("@/lib/vehicles", async (original) => ({ ...(await original<object>()), upsertCustomerVehicle: vi.fn(async () => null) }))
vi.mock("@/lib/crm-provider", () => ({ pushBookingToCrm: vi.fn(), pushLeadToCrm: vi.fn() }))
vi.mock("@/lib/agent-events", () => ({ dispatchAgentEvent: vi.fn() }))
vi.mock("@/lib/memory", () => ({ recordInteraction: mocks.note }))
vi.mock("@/lib/aurinko", async (original) => ({
  ...(await original<object>()),
  getAccessTokenForShop: async () => mocks.token,
  listCalendarEvents: async () => [],
  createCalendarEvent: mocks.create, updateCalendarEventTime: mocks.move, deleteCalendarEvent: mocks.remove,
}))
vi.mock("@/lib/availability", async (original) => ({
  ...(await original<object>()),
  checkAvailability: async () => ({ available: true, conflicts: [], calendar: "checked", range: { start: AT, end: AT }, excludedAppointmentId: null, override: null }),
  stagingAvailability: async () => ({ summary: null, blocking: [], failure: null }),
}))

import { approveFromDashboard } from "@/app/actions/approvals"
import { rescheduleJob } from "@/app/actions/jobs"
import { calendarNotice } from "@/lib/calendar-notice"
import { readDecisionOutcome } from "@/lib/data/decision-result"
import { STRINGS } from "@/lib/strings"

/**
 * A job stands in Gradia when Google Calendar does not follow. That was written to a field
 * nothing read, so the owner saw "Booked" and an empty slot on their own calendar. The
 * approval now says so, and so does the decision afterwards. Nothing is sent again.
 */

const AT = "2030-02-01T17:00:00.000Z"
const OLD = "2030-01-31T19:30:00.000Z"
const SAYS = STRINGS.pages.approvals.calendarUnconfirmed
type Row = Record<string, unknown>
type Change = keyof typeof SAYS

function database(type: Change, job: Row = {}) {
  const payload = type === "book_appointment"
    ? { customer_name: "Dana Reyes", phone: "+15035550142", car_info: null, service: "Full detail", iso_start_time: AT, duration_minutes: 90, duration_source: "owner", timezone: null, email: null, pin_notes: null }
    : { appointment_id: "job-1", service: "Full detail", current_scheduled_at: OLD, iso_new_start_time: AT }
  const claimed = { id: "pa-1", shop_id: "shop-1", action_type: type, payload }
  const writes: { table: string; op: string; values: Row }[] = []
  const rowFor = (table: string): Row | null =>
    table === "pending_actions" ? claimed
      : table === "shops" ? { id: "shop-1", name: "Shine Co", owner_id: "owner-1", location: null, twilio_phone_number: null, timezone: "Pacific/Honolulu", aurinko_access_token_enc: "enc" }
        : table === "appointments" && type !== "book_appointment" ? { id: "job-1", shop_id: "shop-1", customer_id: "cust-1", customer: null, scheduled_at: OLD, duration_minutes: 90, service_name: "Full detail", timezone: null, aurinko_event_id: "ev-1", aurinko_calendar_id: "primary", ...job }
          : table === "appointments" && job.id ? job : null
  mocks.db = {
    rpc: async (fn: string) => fn === "claim_control_action" ? { data: claimed, error: null }
      : fn === "call_copilot_pre_effect_recheck" ? { data: { ok: true, call_proposal: false }, error: null }
        : { data: { status: type === "book_appointment" ? "inserted" : "updated", id: type === "book_appointment" ? "job-new" : "job-1" }, error: null },
    from(table: string) {
      const q: Row = {
        insert: (values: Row) => (writes.push({ table, op: "insert", values }), { select: () => ({ single: async () => ({ data: { id: `${table}-new` }, error: null }) }) }),
        update: (values: Row) => (writes.push({ table, op: "update", values }), q),
        delete: () => (writes.push({ table, op: "delete", values: {} }), q),
        maybeSingle: async () => ({ data: rowFor(table), error: null }), single: async () => ({ data: rowFor(table), error: null }),
        then: (done: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null, count: 1 }).then(done),
      }
      for (const m of ["select", "eq", "in", "is", "not", "gte", "lt", "order", "limit", "or"]) q[m] = () => q
      return q
    },
  }
  return {
    recorded: () => writes.map((w) => (w.values.payload as Row | undefined)?.calendar_sync as Row | undefined).filter(Boolean),
    deleted: () => writes.some((w) => w.table === "appointments" && w.op === "delete"),
  }
}

beforeEach(() => {
  mocks.token = "token-1"
  mocks.create.mockReset().mockResolvedValue({ id: "ev-new" })
  mocks.move.mockReset().mockResolvedValue(undefined)
  mocks.remove.mockReset().mockResolvedValue(undefined)
  mocks.note.mockClear()
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

describe("approving a calendar change", () => {
  it.each([
    { id: "job-1" },
    { id: "job-1", aurinko_event_id: "ev-1", aurinko_calendar_id: null },
    { id: "job-1", aurinko_event_id: " ", aurinko_calendar_id: "primary" },
  ])("warns on replay without a complete calendar link, leaving the booking alone (%j)", async (job) => {
    const { recorded, deleted } = database("book_appointment", job)
    expect(await approveFromDashboard("pa-1")).toEqual({ ok: true, alreadyDecided: false, calendarUnconfirmed: true })
    expect(recorded()).toEqual([expect.objectContaining({ status: "unconfirmed", reason: "event_link_unverified" })])
    expect(mocks.create).not.toHaveBeenCalled()
    expect(deleted()).toBe(false)
  })
  it("accepts a stored calendar link on replay without contacting Google again", async () => {
    const { recorded } = database("book_appointment", { id: "job-1", aurinko_event_id: "ev-1", aurinko_calendar_id: "primary" })
    expect(await approveFromDashboard("pa-1")).toEqual({ ok: true, alreadyDecided: false })
    expect(recorded()).toEqual([])
    expect(mocks.create).not.toHaveBeenCalled()
  })
  it.each([
    ["book_appointment", "the calendar refused", () => mocks.create.mockRejectedValue(new Error("500"))],
    ["book_appointment", "the calendar gave no event back", () => mocks.create.mockResolvedValue({ id: "" })],
    ["reschedule_appointment", "the calendar refused", () => mocks.move.mockRejectedValue(new Error("500"))],
    ["reschedule_appointment", "the calendar is disconnected", () => { mocks.token = null }],
    ["cancel_appointment", "the calendar is disconnected", () => { mocks.token = null }],
  ] as [Change, string, () => void][])("%s when %s: done here, and the owner is told to check", async (type, _why, fail) => {
    const { recorded } = database(type)
    fail()
    expect(await approveFromDashboard("pa-1")).toEqual({ ok: true, alreadyDecided: false, calendarUnconfirmed: true })
    expect(recorded()).toEqual([expect.objectContaining({ status: "failed" })])
    expect(calendarNotice(type, true)).toBe(SAYS[type])
    // Told once, never retried behind the owner's back.
    expect(mocks.create.mock.calls.length + mocks.move.mock.calls.length + mocks.remove.mock.calls.length).toBeLessThanOrEqual(1)
  })
  it.each(["book_appointment", "reschedule_appointment", "cancel_appointment"] as Change[])("%s that the calendar confirmed says nothing extra", async (type) => {
    const { recorded } = database(type)
    expect(await approveFromDashboard("pa-1")).toEqual({ ok: true, alreadyDecided: false })
    expect(recorded()).toEqual([])
  })
  it("a job that was never on the calendar is not reported as missing from it", async () => {
    mocks.token = null
    for (const type of ["reschedule_appointment", "cancel_appointment"] as const) {
      database(type, { aurinko_event_id: null, aurinko_calendar_id: null })
      expect(await approveFromDashboard("pa-1")).toEqual({ ok: true, alreadyDecided: false })
    }
  })
  it("a cancel the calendar refuses still changes nothing", async () => {
    const { deleted } = database("cancel_appointment")
    mocks.remove.mockRejectedValue(new Error("500"))
    expect((await approveFromDashboard("pa-1")).ok).toBe(false)
    expect(deleted()).toBe(false)
  })
  it("the customer's file gets the shop's clock, not raw timestamps", async () => {
    for (const type of ["reschedule_appointment", "cancel_appointment"] as const) {
      database(type)
      await approveFromDashboard("pa-1")
    }
    const said = mocks.note.mock.calls.map((c) => ((c as unknown[])[1] as { content: string }).content.replace(/\s/g, " "))
    expect(said).toEqual([
      "Rescheduled Full detail to Fri, Feb 1, 7:00 AM HST (was Thu, Jan 31, 9:30 AM HST).",
      "Cancelled Full detail scheduled for Thu, Jan 31, 9:30 AM HST.",
    ])
  })
})

describe("afterwards", () => {
  it("keeps the customer review visible alongside a missing calendar link", async () => {
    database("book_appointment")
    const decided = { id: "pa-1", action_type: "book_appointment" as const, status: "approved" as const, result_id: "job-1", decided_at: AT }
    const reconciliation = { kind: "booking_customer_unverified", appointment_id: "private-id" }
    const customer = STRINGS.pages.approvals.bookingCustomerUnverified
    expect(await readDecisionOutcome({ ...decided, payload: { reconciliation } }))
      .toMatchObject({ attention: true, note: customer })
    expect(await readDecisionOutcome({ ...decided, payload: { reconciliation, calendar_sync: { status: "unconfirmed" } } }))
      .toMatchObject({ attention: true, note: `${SAYS.book_appointment} ${customer}` })
  })
  it("the decision keeps saying it when a sync failed or could not be verified", async () => {
    database("book_appointment")
    for (const [type, text] of Object.entries(SAYS)) {
      const decided = { id: "pa-1", action_type: type as Change, status: "approved" as const, result_id: "job-1", decided_at: AT }
      expect(await readDecisionOutcome({ ...decided, payload: { calendar_sync: { status: "failed", error: "Event create failed: {secret detail}" } } })).toMatchObject({ kind: "result", note: text, attention: true })
      expect(await readDecisionOutcome({ ...decided, payload: { calendar_sync: { status: "unconfirmed" } } })).toMatchObject({ kind: "result", note: text, attention: true })
      for (const payload of [{}, { calendar_sync: null }, { calendar_sync: { status: "ok" } }]) expect(await readDecisionOutcome({ ...decided, payload })).not.toHaveProperty("attention")
    }
  })
  it("dragging a job says it too", async () => {
    database("reschedule_appointment")
    expect(await rescheduleJob("job-1", AT)).toEqual({ ok: true, notificationStaged: false })
    for (const fail of [() => mocks.move.mockRejectedValue(new Error("500")), () => { mocks.token = null }]) {
      fail()
      expect(await rescheduleJob("job-1", AT)).toEqual({ ok: true, notificationStaged: false, calendarUnconfirmed: true })
    }
  })
  it("no other kind of approval carries a calendar notice", () => {
    expect(calendarNotice("send_sms", true)).toBeNull()
    expect(calendarNotice("book_appointment", undefined)).toBeNull()
    expect(calendarNotice(undefined, true)).toBeNull()
  })
})
