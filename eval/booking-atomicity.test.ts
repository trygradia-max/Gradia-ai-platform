import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SupabaseClient } from "@supabase/supabase-js"

import * as aurinko from "@/lib/aurinko"
import { coveredAppointmentIds, writeAppointmentSerialized } from "@/lib/appointment-write"
import * as availability from "@/lib/availability"
import { executeApproval } from "@/lib/approvals"

/**
 * P0-004A (issue #13) — booking atomicity, Tier 1. Locks the executor-level
 * invariants with a mocked client: never "executed" without a persisted row,
 * refusal/rollback on the serialized write's conflict answer, idempotent
 * replay, Gradia-first ordering (no external event before the durable row),
 * and honest reconciliation state when calendar sync fails AFTER
 * persistence. The real-Postgres proofs (advisory-lock serialization, true
 * concurrency, replay against real rows) live in
 * eval/integration/booking-atomicity.int.test.ts.
 */

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/pipeline", () => ({
  moveLeadToStage: vi.fn(async () => undefined),
  stageFromLegacyStatus: vi.fn(),
}))
vi.mock("@/lib/customers", () => ({
  findOrCreateCustomer: vi.fn(async () => ({
    ok: true,
    customer: { id: "cust-1" },
  })),
  findCustomerByChannel: vi.fn(async () => null),
}))
vi.mock("@/lib/vehicles", () => ({
  upsertCustomerVehicle: vi.fn(async () => null),
  vehiclesByCustomerIds: vi.fn(async () => new Map()),
}))
vi.mock("@/lib/crm-provider", () => ({
  pushBookingToCrm: vi.fn(async () => undefined),
  pushLeadToCrm: vi.fn(async () => undefined),
}))
vi.mock("@/lib/agent-events", () => ({
  dispatchAgentEvent: vi.fn(async () => undefined),
}))
vi.mock("@/lib/memory", () => ({
  recordInteraction: vi.fn(async () => ({ ok: true, id: "int-1", embedded: false })),
}))
vi.mock("@/lib/aurinko", async (importOriginal) => {
  const original = await importOriginal<typeof aurinko>()
  return {
    ...original,
    getAccessTokenForShop: vi.fn(async () => "token-1"),
    listCalendarEvents: vi.fn(async () => []),
    createCalendarEvent: vi.fn(async () => ({
      id: "ev-1",
      subject: "x",
      start: null,
      end: null,
      location: null,
    })),
    updateCalendarEventTime: vi.fn(async () => undefined),
    deleteCalendarEvent: vi.fn(async () => undefined),
  }
})
vi.mock("@/lib/availability", async (importOriginal) => {
  const original = await importOriginal<typeof availability>()
  return {
    ...original,
    checkAvailability: vi.fn(async () => ({
      available: true,
      conflicts: [],
      calendar: "unchecked" as const,
      calendarUncheckedReason: "not_connected" as const,
      range: { start: RANGE.start, end: RANGE.end },
      excludedAppointmentId: null,
      override: null,
    })),
  }
})

const mockedCreateEvent = vi.mocked(aurinko.createCalendarEvent)

const RANGE = {
  start: "2030-02-01T17:00:00.000Z",
  end: "2030-02-01T19:00:00.000Z",
}

type RpcCall = { fn: string; args: Record<string, unknown> }
type Write = { table: string; op: "insert" | "update"; values: Record<string, unknown> }

function mockDb(opts: {
  claimed?: Record<string, unknown> | null
  rpcResult?: Record<string, unknown> | Error
  rpcCalls?: RpcCall[]
  writes?: Write[]
  updateErrorTable?: string
  linkedRows?: number
  bookingReads?: (Record<string, unknown> | Error | null)[]
}): SupabaseClient {
  const rpcCalls = opts.rpcCalls ?? []
  const writes = opts.writes ?? []
  const claimed =
    opts.claimed === undefined
      ? {
          id: "pa-1",
          shop_id: "shop-1",
          action_type: "book_appointment",
          payload: {
            customer_name: "Sam",
            phone: "+15035550101",
            car_info: null,
            service: "Full Detail",
            iso_start_time: RANGE.start,
            duration_minutes: 120,
            // An explicit owner-set length: this suite tests atomicity, not menu sizing.
            duration_source: "owner",
            timezone: null,
            email: null,
            pin_notes: null,
          },
        }
      : opts.claimed
  return {
    rpc: (fn: string, args: Record<string, unknown>) => {
      // Policy claim is tested against PostgreSQL in control-execution.int.test.ts.
      if (fn === "claim_control_action") return Promise.resolve({ data: claimed ?? { already_decided: true }, error: null })
      // The Call Copilot pre-effect recheck (real behaviour is tested against PostgreSQL): an ordinary action is not a call proposal.
      if (fn === "call_copilot_pre_effect_recheck") return Promise.resolve({ data: { ok: true, call_proposal: false }, error: null })
      rpcCalls.push({ fn, args })
      if (opts.rpcResult instanceof Error) {
        return Promise.resolve({
          data: null,
          error: { message: opts.rpcResult.message },
        })
      }
      return Promise.resolve({
        data: opts.rpcResult ?? { status: "inserted", id: "appt-new" },
        error: null,
      })
    },
    from: (table: string) => {
      const terminal =
        table === "pending_actions"
          ? claimed
          : table === "shops"
            ? {
                id: "shop-1",
                location: null,
                twilio_phone_number: null, // skips the confirmation-SMS leg
                aurinko_account_id: null,
                aurinko_access_token_enc: "enc",
                aurinko_token_expires_at: null,
              }
            : null
      const chain: Record<string, unknown> = {}
      for (const m of ["select", "eq", "in", "gte", "lt", "order", "limit", "or"]) {
        chain[m] = () => chain
      }
      chain.maybeSingle = async () => {
        if (table === "appointments" && opts.bookingReads?.length) {
          const row = opts.bookingReads.shift()
          if (row instanceof Error) return { data: null, error: { message: row.message } }
          return { data: row, error: null }
        }
        return { data: terminal, error: null }
      }
      chain.single = () => Promise.resolve({ data: terminal, error: null })
      chain.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve(
          resolve({
            data: null,
            count: table === "appointments" ? opts.linkedRows ?? 1 : null,
            error:
              opts.updateErrorTable === table
                ? { message: `synthetic ${table} update failure` }
                : null,
          })
        )
      return {
        ...chain,
        update: (values: Record<string, unknown>) => {
          writes.push({ table, op: "update", values })
          return chain
        },
        insert: (values: Record<string, unknown>) => {
          writes.push({ table, op: "insert", values })
          return {
            select: () => ({
              single: () =>
                Promise.resolve({ data: { id: `${table}-new` }, error: null }),
            }),
          }
        },
      }
    },
  } as unknown as SupabaseClient
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_GRADIA_CONFLICT_ENFORCEMENT", "true")
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  vi.restoreAllMocks()
  mockedCreateEvent.mockResolvedValue({
    id: "ev-1",
    subject: "x",
    start: null,
    end: null,
    location: null,
  })
})

describe("coveredAppointmentIds — override keys → uuid[] for the serialized write", () => {
  const U1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001"
  it("keeps appointment:<uuid> keys only", () => {
    expect(
      coveredAppointmentIds([
        `appointment:${U1}`,
        "calendar:ev-99",
        "outside_hours:2030-02-01",
        "appointment:not-a-uuid",
        "garbage",
      ])
    ).toEqual([U1])
  })
})

describe("writeAppointmentSerialized — response contract", () => {
  it("maps inserted/updated/exists/conflict/not_found; throws on RPC error", async () => {
    const ok = await writeAppointmentSerialized(
      mockDb({ rpcResult: { status: "inserted", id: "a-1" } }),
      "shop-1",
      { mode: "insert", start: new Date(RANGE.start), end: new Date(RANGE.end) }
    )
    expect(ok).toEqual({ status: "inserted", id: "a-1" })

    const conflict = await writeAppointmentSerialized(
      mockDb({ rpcResult: { status: "conflict", conflict_ids: ["x-1"] } }),
      "shop-1",
      { mode: "insert", start: new Date(RANGE.start), end: new Date(RANGE.end) }
    )
    expect(conflict).toEqual({ status: "conflict", conflictIds: ["x-1"] })

    await expect(
      writeAppointmentSerialized(mockDb({ rpcResult: new Error("boom") }), "shop-1", {
        mode: "move",
        appointmentId: "a-1",
        start: new Date(RANGE.start),
        end: new Date(RANGE.end),
      })
    ).rejects.toThrow(/serialized write failed/)
  })
})

describe("executeBookAppointment — atomicity invariants (P0-004A)", () => {
  it("serialized-write CONFLICT → refused, rolled back, no lead, no override audit, no calendar event", async () => {
    const rpcCalls: RpcCall[] = []
    const writes: Write[] = []
    const db = mockDb({
      rpcResult: { status: "conflict", conflict_ids: ["appt-race"] },
      rpcCalls,
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(false)
    if (res.ok) throw new Error("unreachable")
    expect(res.error).toContain("taken while this card waited")
    expect(res.availability).toBeDefined()
    // Rolled back to pending — retryable.
    expect(
      writes.some(
        (w) => w.table === "pending_actions" && w.values.status === "pending"
      )
    ).toBe(true)
    // Nothing persisted, nothing audited, nothing synced.
    expect(writes.filter((w) => w.table === "leads" && w.op === "insert")).toHaveLength(0)
    expect(
      writes.filter((w) => w.table === "action_decisions" && w.op === "insert")
    ).toHaveLength(0)
    expect(mockedCreateEvent).not.toHaveBeenCalled()
  })

  it("serialized-write ERROR → failure result, never 'executed'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const db = mockDb({ rpcResult: new Error("insert exploded") })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(false)
    if (res.ok) throw new Error("unreachable")
    expect(res.error).toContain("retry this same approval")
    expect(res.error).not.toMatch(/nothing was booked|insert exploded/i)
    expect(mockedCreateEvent).not.toHaveBeenCalled()
  })

  it("a failed initial lookup keeps the same card pending before attempting another booking", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const writes: Write[] = []
    const rpcCalls: RpcCall[] = []
    const db = mockDb({ writes, rpcCalls, bookingReads: [new Error("private detail")] })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res).toEqual({ ok: false, error: expect.stringContaining("retry this same approval") })
    expect(JSON.stringify(res)).not.toContain("private detail")
    expect(writes.some((w) => w.table === "pending_actions" && w.values.status === "pending")).toBe(true)
    expect(rpcCalls).toHaveLength(0)
    expect(mockedCreateEvent).not.toHaveBeenCalled()
  })

  it("uses the matching stored event when the serialized write finds a concurrent booking", async () => {
    const db = mockDb({
      rpcResult: { status: "exists", id: "appt-original" },
      bookingReads: [null, { id: "appt-original", aurinko_calendar_id: "primary", aurinko_event_id: "ev-original" }],
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res).toMatchObject({ ok: true, resultId: "appt-original", calendarEventId: "ev-original" })
    expect(res).not.toHaveProperty("calendarUnconfirmed")
    expect(mockedCreateEvent).not.toHaveBeenCalled()
  })

  it.each([
    null,
    new Error("unreadable link"),
    { id: "other-appointment", aurinko_calendar_id: "primary", aurinko_event_id: "ev-other" },
  ])("replays an existing job once with a warning if its link cannot be proven (%j)", async (link) => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const writes: Write[] = []
    const db = mockDb({
      rpcResult: { status: "exists", id: "appt-original" },
      bookingReads: [null, link],
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    expect(res).toMatchObject({ status: "executed", resultId: "appt-original", calendarUnconfirmed: true })
    expect(writes).toContainEqual(expect.objectContaining({
      table: "pending_actions",
      values: { payload: expect.objectContaining({ calendar_sync: expect.objectContaining({ status: "unconfirmed" }) }) },
    }))
    // The replay records the result it returns; without it the card reads "unconfirmed".
    expect(writes.filter((w) => w.table === "pending_actions" && "result_id" in w.values).map((w) => w.values)).toEqual([{ result_id: "appt-original" }])
    expect(writes.filter((w) => w.table === "leads" && w.op === "insert")).toHaveLength(0)
    expect(mockedCreateEvent).not.toHaveBeenCalled()
  })

  it("replay result write failure never reports the booking card as confirmed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const db = mockDb({
      rpcResult: { status: "exists", id: "appt-original" },
      updateErrorTable: "pending_actions",
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(false)
    if (res.ok) throw new Error("unreachable")
    expect(res.error).toContain("Booking result could not be recorded")
    expect(mockedCreateEvent).not.toHaveBeenCalled()
  })

  it("Gradia-first ordering: the serialized write happens BEFORE any calendar event create", async () => {
    const order: string[] = []
    const rpcCalls: RpcCall[] = []
    mockedCreateEvent.mockImplementation(async () => {
      order.push("calendar")
      return { id: "ev-1", subject: "x", start: null, end: null, location: null }
    })
    const db = mockDb({ rpcCalls })
    const origRpc = db.rpc.bind(db)
    ;(db as { rpc: typeof db.rpc }).rpc = ((fn: string, args: never) => {
      order.push("rpc")
      return origRpc(fn, args)
    }) as typeof db.rpc
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    expect(order.indexOf("rpc")).toBeLessThan(order.indexOf("calendar"))
  })

  it("calendar create fails AFTER persistence → still executed; sync failure recorded as reconciliation state", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    mockedCreateEvent.mockRejectedValue(new Error("Aurinko 500"))
    const writes: Write[] = []
    const db = mockDb({ writes })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    expect(res).toMatchObject({ status: "executed", calendarEventId: null })
    // Explicit reconciliation evidence on the action payload.
    const reconciliation = writes.find(
      (w) =>
        w.table === "pending_actions" &&
        w.values.payload !== undefined &&
        (w.values.payload as { calendar_sync?: { status?: string } }).calendar_sync
          ?.status === "failed"
    )
    expect(reconciliation).toBeDefined()
    // No rollback: the booking stands.
    expect(
      writes.some(
        (w) => w.table === "pending_actions" && w.values.status === "pending"
      )
    ).toBe(false)
  })

  it.each([{ updateErrorTable: "appointments" }, { linkedRows: 0 }])("flags an event that was created but could not be linked (%j)", async (failure) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const writes: Write[] = []
    const res = await executeApproval(mockDb({ writes, ...failure }), "pa-1", "shop-1", { userId: "owner-1" })
    expect(res).toMatchObject({ ok: true, status: "executed", calendarEventId: "ev-1", calendarUnconfirmed: true })
    expect(mockedCreateEvent).toHaveBeenCalledTimes(1)
    expect(writes).toContainEqual(expect.objectContaining({
      table: "pending_actions",
      values: { payload: expect.objectContaining({ calendar_sync: expect.objectContaining({ status: "unconfirmed", reason: "event_link_unverified" }) }) },
    }))
    expect(writes.some((w) => w.table === "pending_actions" && w.values.status === "pending")).toBe(false)
  })

  it("success → executed, event linked onto the appointment row after creation", async () => {
    const writes: Write[] = []
    const db = mockDb({ writes })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    expect(res).toMatchObject({ status: "executed", calendarEventId: "ev-1" })
    const link = writes.find(
      (w) => w.table === "appointments" && w.values.aurinko_event_id === "ev-1"
    )
    expect(link).toBeDefined()
  })

  // Rollout-flag gating (review BLOCKER fix): the serialized write's OVERLAP
  // refusal is conflict enforcement and must follow the flag, so production
  // (flag OFF) books exactly as before P0-004A. The lock + idempotency are
  // NOT gated — always on. Here we assert the flag is threaded into the RPC.
  it("flag ON → serialized write enforces (p_enforce_conflicts=true)", async () => {
    const rpcCalls: RpcCall[] = []
    const db = mockDb({ rpcCalls })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    const write = rpcCalls.find((c) => c.fn === "write_appointment_serialized")
    expect(write?.args.p_enforce_conflicts).toBe(true)
  })

  it("flag OFF → serialized write does NOT enforce (p_enforce_conflicts=false); booking still proceeds", async () => {
    vi.stubEnv("NEXT_PUBLIC_GRADIA_CONFLICT_ENFORCEMENT", undefined)
    const rpcCalls: RpcCall[] = []
    const db = mockDb({ rpcCalls })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    const write = rpcCalls.find((c) => c.fn === "write_appointment_serialized")
    expect(write?.args.p_enforce_conflicts).toBe(false)
    // Idempotency key is still supplied — atomicity is never gated.
    expect(write?.args.p_pending_action_id).toBe("pa-1")
  })
})
