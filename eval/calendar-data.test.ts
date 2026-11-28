import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Calendar loader (schedule slice, 2026-11-28): the job window is cut from
 * local days, not the server's clock zone; every read is bound to the
 * active shop; open approvals arrive as labels and references only; and an
 * unreadable approvals check is reported, never shown as "nothing waiting".
 */

type Op = [method: string, args: unknown[]]
type Call = { table: string; ops: Op[] }
type Response = { data: unknown; error: { message: string } | null }

const harness = vi.hoisted(() => ({
  calls: [] as { table: string; ops: [string, unknown[]][] }[],
  responses: {} as Record<string, { data: unknown; error: { message: string } | null }>,
}))

function fakeClient() {
  return {
    from(table: string) {
      const call: Call = { table, ops: [] }
      harness.calls.push(call)
      const builder: Record<string | symbol, unknown> = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === "then") {
              const response: Response = harness.responses[table] ?? { data: [], error: null }
              return (resolve: (r: Response) => unknown) => resolve(response)
            }
            return (...args: unknown[]) => {
              call.ops.push([String(prop), args])
              return builder
            }
          },
        }
      )
      return builder
    },
  }
}

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeClient() }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-1", name: "Shine" }) }))

import { loadCalendar } from "@/lib/data/calendar"

const job = (id: string, scheduled_at: string, extra: Record<string, unknown> = {}) => ({
  id,
  shop_id: "shop-1",
  scheduled_at,
  duration_minutes: 60,
  service_name: "Ceramic coating",
  customer_id: null,
  customer: null,
  confirmed_at: null,
  status: "booked",
  ...extra,
})

const ops = (table: string) => harness.calls.find((c) => c.table === table)?.ops ?? []
const arg = (table: string, method: string, first?: string) =>
  ops(table).filter(([m, a]) => m === method && (first === undefined || a[0] === first))

beforeEach(() => {
  harness.calls = []
  harness.responses = {
    appointments: { data: [], error: null },
    shops: { data: { settings: {} }, error: null },
    pending_actions: { data: [], error: null },
  }
})

describe("loadCalendar", () => {
  it("reads one shop's jobs for the local days in the URL, widened for every timezone", async () => {
    const range = await loadCalendar({ view: "week", date: "2026-11-28" })
    expect(range).toMatchObject({ view: "week", anchor: "2026-11-28", explicit: true })
    expect(range.days[0]).toBe("2026-11-23")
    expect(range.days[6]).toBe("2026-11-29")
    expect(arg("appointments", "eq")).toContainEqual(["eq", ["shop_id", "shop-1"]])
    expect(arg("appointments", "gte")).toEqual([["gte", ["scheduled_at", "2026-11-22T10:00:00.000Z"]]])
    expect(arg("appointments", "lt")).toEqual([["lt", ["scheduled_at", "2026-11-30T12:00:00.000Z"]]])
  })

  it("keeps legacy ?week= links and reads a single day for the day view", async () => {
    expect((await loadCalendar({ week: "2026-11-23" })).days).toHaveLength(7)
    harness.calls = []
    const day = await loadCalendar({ view: "day", date: "2026-11-28" })
    expect(day.days).toEqual(["2026-11-28"])
    expect(arg("appointments", "gte")).toEqual([["gte", ["scheduled_at", "2026-11-27T10:00:00.000Z"]]])
  })

  it("marks a range the URL didn't name as not explicit, so the browser can follow its own today", async () => {
    const range = await loadCalendar({})
    expect(range.explicit).toBe(false)
    expect(range.view).toBe("week")
  })

  it("reads open approvals for this shop as labels only — never a message body or contact detail", async () => {
    await loadCalendar({ view: "week", date: "2026-11-28" })
    const [select] = arg("pending_actions", "select")
    const columns = String(select[1][0])
    expect(columns).not.toMatch(/\*|body|to_phone|to_email|phone|email|payload(?!->>)/)
    expect(columns).toContain("appointment_id:payload->>appointment_id")
    expect(arg("pending_actions", "eq")).toContainEqual(["eq", ["shop_id", "shop-1"]])
    expect(arg("pending_actions", "in", "status")).toEqual([["in", ["status", ["pending", "edit_requested"]]]])
    // The calendar loader never writes: no insert/update/upsert/delete on any table.
    const methods = harness.calls.flatMap((call) => call.ops.map(([m]) => m))
    expect(methods.length).toBeGreaterThan(0)
    for (const write of ["insert", "update", "upsert", "delete", "rpc"]) {
      expect(methods).not.toContain(write)
    }
  })

  it("files staged messages and change requests under their job, and booking proposals by day", async () => {
    harness.responses.appointments = {
      data: [job("job-1", "2026-11-26T17:00:00.000Z"), job("job-2", "2026-11-27T17:00:00.000Z")],
      error: null,
    }
    harness.responses.pending_actions = {
      data: [
        { id: "pa-1", action_type: "send_sms", appointment_id: "job-1", source: "job_reschedule", customer_name: " Jordan Lee ", iso_start_time: null, service: null },
        { id: "pa-2", action_type: "send_email", appointment_id: "job-1", source: "custom_agent", customer_name: "Jordan Lee", iso_start_time: null, service: null },
        { id: "pa-3", action_type: "reschedule_appointment", appointment_id: "job-2", source: null, customer_name: "Sam", iso_start_time: null, service: "Interior" },
        { id: "pa-4", action_type: "send_sms", appointment_id: "job-elsewhere", source: "appointment_reminder", customer_name: "Other", iso_start_time: null, service: null },
        { id: "pa-5", action_type: "book_appointment", appointment_id: null, source: "voice", customer_name: "Riley Chen", iso_start_time: "2026-11-27T22:00:00Z", service: "Paint correction" },
        { id: "pa-6", action_type: "book_appointment", appointment_id: null, source: "voice", customer_name: "Too late", iso_start_time: "2026-12-09T22:00:00Z", service: null },
        { id: "pa-7", action_type: "book_appointment", appointment_id: null, source: "voice", customer_name: "No time", iso_start_time: "next tuesday", service: null },
      ],
      error: null,
    }
    const range = await loadCalendar({ view: "week", date: "2026-11-28" })
    expect(range.approvals.status).toBe("ok")
    if (range.approvals.status !== "ok") return
    expect(range.approvals.byJob["job-1"]).toEqual([
      { id: "pa-1", kind: "text", purpose: "heads_up", customerName: "Jordan Lee", startIso: null, serviceName: null },
      { id: "pa-2", kind: "email", purpose: null, customerName: "Jordan Lee", startIso: null, serviceName: null },
    ])
    expect(range.approvals.byJob["job-2"]).toEqual([
      { id: "pa-3", kind: "reschedule", purpose: null, customerName: "Sam", startIso: null, serviceName: "Interior" },
    ])
    expect(range.approvals.byJob["job-elsewhere"]).toBeUndefined()
    expect(range.approvals.proposedBookings).toEqual([
      { id: "pa-5", kind: "booking", purpose: null, customerName: "Riley Chen", startIso: "2026-11-27T22:00:00.000Z", serviceName: "Paint correction" },
    ])
    expect(range.approvals.partial).toBe(false)
  })

  it("says when the approvals read hit its cap", async () => {
    harness.responses.pending_actions = {
      data: Array.from({ length: 300 }, (_, i) => ({ id: `pa-${i}`, action_type: "send_sms", appointment_id: null, source: null, customer_name: null, iso_start_time: null, service: null })),
      error: null,
    }
    const range = await loadCalendar({ view: "week", date: "2026-11-28" })
    expect(range.approvals).toMatchObject({ status: "ok", partial: true })
  })

  it("reports an unreadable approvals check instead of claiming nothing is waiting", async () => {
    harness.responses.appointments = { data: [job("job-1", "2026-11-26T17:00:00.000Z")], error: null }
    harness.responses.pending_actions = { data: null, error: { message: "boom" } }
    const spy = vi.spyOn(console, "error").mockImplementation(() => {})
    const range = await loadCalendar({ view: "week", date: "2026-11-28" })
    expect(range.approvals).toEqual({ status: "unavailable" })
    expect(range.jobs).toHaveLength(1)
    spy.mockRestore()
  })

  it("flags a job read that hit its row cap", async () => {
    harness.responses.appointments = {
      data: Array.from({ length: 400 }, (_, i) => job(`job-${i}`, "2026-11-26T17:00:00.000Z")),
      error: null,
    }
    expect((await loadCalendar({ view: "week", date: "2026-11-28" })).jobsTruncated).toBe(true)
  })
})
