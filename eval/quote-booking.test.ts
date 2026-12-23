import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SupabaseClient } from "@supabase/supabase-js"

import * as aurinko from "@/lib/aurinko"
import * as availability from "@/lib/availability"
import * as pipeline from "@/lib/pipeline"
import { executeApproval } from "@/lib/approvals"
import { draftBookingConfirmationSms } from "@/lib/sms-drafter"

/**
 * P0-009 — quote-backed booking execution, Tier 1. Locks the executor-level
 * invariants with a mocked client: a payload carrying quote/lead refs
 * resolves the quote's EXISTING lead (no duplicate pipeline card), refs are
 * re-validated shop-scoped (forged/foreign ids fall back to create, never
 * resolve), the quote advances to `booked` only AFTER the durable
 * appointment write, refusal/failure never advances it, and replay repeats
 * the bookkeeping idempotently. Real-Postgres proofs live in
 * eval/integration/quote-acceptance.int.test.ts.
 */

vi.mock("@/lib/credits", async (original) => ({ ...(await original<typeof import("@/lib/credits")>()), creditStop: vi.fn(async () => null), recordUsage: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/pipeline", () => ({
  moveLeadToStage: vi.fn(async () => true),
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
// No draft, so no confirmation card: these tests check the booking, and what the drafter is told.
vi.mock("@/lib/sms-drafter", () => ({ draftBookingConfirmationSms: vi.fn(async () => null) }))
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

const mockedMoveLeadToStage = vi.mocked(pipeline.moveLeadToStage)

const RANGE = {
  start: "2030-02-01T17:00:00.000Z",
  end: "2030-02-01T19:00:00.000Z",
}

type Write = { table: string; op: "insert" | "update"; values: Record<string, unknown> }

function quotePayload(extras: Record<string, unknown> = {}) {
  return {
    customer_name: "Ada Lovelace",
    phone: "+15035550100",
    car_info: null,
    service: "Full Detail",
    iso_start_time: RANGE.start,
    duration_minutes: 120,
    // As staged by quote acceptance since #76: summed from the menu server-side.
    duration_source: "menu",
    timezone: null,
    email: null,
    pin_notes: "Booked from quote — total 250",
    source: "quote_page",
    quote_id: "q-1",
    lead_id: "lead-1",
    ...extras,
  }
}

/**
 * Chainable mock in the booking-atomicity.test.ts pattern, extended with a
 * per-table terminal-row config so the quote/lead resolution reads can be
 * steered per test.
 */
function mockDb(opts: {
  payload?: Record<string, unknown>
  rpcResult?: Record<string, unknown> | Error
  /** maybeSingle/single terminal rows per table (quotes, leads, appointments…). */
  tables?: Record<string, Record<string, unknown> | null>
  /** Extra columns on the shop row. */
  shop?: Record<string, unknown>
  /** Per-table read ERROR (a real fault, distinct from a clean not-found). */
  readErrors?: Record<string, { message: string }>
  writes?: Write[]
}): SupabaseClient {
  const writes = opts.writes ?? []
  let existingAppointment: { id: unknown; customer_id: string } | null = null
  const claimed = {
    id: "pa-1",
    shop_id: "shop-1",
    action_type: "book_appointment",
    payload: opts.payload ?? quotePayload(),
  }
  return {
    rpc: (fn: string) => {
      if (fn === "claim_control_action") return Promise.resolve({ data: claimed, error: null })
      // The Call Copilot pre-effect recheck (real behaviour is tested against PostgreSQL): an ordinary action is not a call proposal.
      if (fn === "call_copilot_pre_effect_recheck") return Promise.resolve({ data: { ok: true, call_proposal: false }, error: null })
      if (opts.rpcResult instanceof Error) {
        return Promise.resolve({ data: null, error: { message: opts.rpcResult.message } })
      }
      if (opts.rpcResult?.status === "exists") {
        existingAppointment = { id: opts.rpcResult.id, customer_id: "cust-1" }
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
                ...opts.shop,
              }
            : (table === "appointments" && existingAppointment) || opts.tables?.[table] || null
      const chain: Record<string, unknown> = {}
      for (const m of ["select", "eq", "in", "gte", "lt", "order", "limit", "or"]) {
        chain[m] = () => chain
      }
      const readErr = opts.readErrors?.[table] ?? null
      chain.maybeSingle = () =>
        Promise.resolve(readErr ? { data: null, error: readErr } : { data: terminal, error: null })
      chain.single = () =>
        Promise.resolve(readErr ? { data: null, error: readErr } : { data: terminal, error: null })
      chain.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve(resolve({ data: null, error: null, count: 1 }))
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

const RESOLVING_TABLES = {
  quotes: { id: "q-1", shop_id: "shop-1", lead_id: "lead-1", customer_id: "cust-1" },
  leads: { id: "lead-1", shop_id: "shop-1", customer_id: "cust-1" },
}

function leadInserts(writes: Write[]): Write[] {
  return writes.filter((w) => w.table === "leads" && w.op === "insert")
}
function quoteStatusUpdates(writes: Write[]): Write[] {
  return writes.filter(
    (w) => w.table === "quotes" && w.op === "update" && w.values.status === "booked"
  )
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_GRADIA_CONFLICT_ENFORCEMENT", "true")
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

describe("executeBookAppointment — quote refs resolve the EXISTING lead (P0-009)", () => {
  it.each(["quotes", "leads"] as const)("holds the card when %s belongs to another customer in the same shop", async (table) => {
    const writes: Write[] = []
    const db = mockDb({
      tables: { ...RESOLVING_TABLES, [table]: { ...RESOLVING_TABLES[table], customer_id: "cust-2" } },
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/customer/i) })
    expect(writes.some((w) => w.table === "pending_actions" && w.values.status === "pending")).toBe(true)
    expect(writes.every((w) => w.table === "pending_actions")).toBe(true)
    expect(mockedMoveLeadToStage).not.toHaveBeenCalled()
    expect(aurinko.createCalendarEvent).not.toHaveBeenCalled()
  })
  it("holds a direct booking whose lead changed customers after the card was prepared", async () => {
    const db = mockDb({
      payload: quotePayload({ quote_id: undefined, customer_id: "cust-1", duration_source: "owner" }),
      tables: { customers: { id: "cust-1", shop_id: "shop-1" }, leads: { ...RESOLVING_TABLES.leads, customer_id: "cust-2" } },
    })
    expect(await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })).toMatchObject({ ok: false, error: expect.stringMatching(/customer/i) })
    expect(mockedMoveLeadToStage).not.toHaveBeenCalled()
    expect(aurinko.createCalendarEvent).not.toHaveBeenCalled()
  })
  it("on replay, leaves a different customer's lead and quote untouched and records a review", async () => {
    const writes: Write[] = []
    const db = mockDb({
      tables: { ...RESOLVING_TABLES, appointments: { id: "appt-prior", customer_id: "cust-2", aurinko_calendar_id: "primary", aurinko_event_id: "ev-1" } },
      writes,
    })
    expect(await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })).toMatchObject({ ok: true, status: "executed", resultId: "appt-prior" })
    expect(writes).toContainEqual(expect.objectContaining({
      table: "pending_actions",
      values: { payload: expect.objectContaining({ reconciliation: expect.objectContaining({ kind: "booking_customer_unverified" }) }) },
    }))
    expect(writes.every((w) => w.table === "pending_actions")).toBe(true)
    expect(mockedMoveLeadToStage).not.toHaveBeenCalled()
    expect(aurinko.createCalendarEvent).not.toHaveBeenCalled()
  })
  it("the confirmation is told on the shop's clock: an accepted quote carries no time zone", async () => {
    const shop = { name: "Shine Co", twilio_phone_number: "+15035550101", timezone: "Pacific/Honolulu" }
    for (const [timezone, told] of [[null, "Pacific/Honolulu"], ["America/Denver", "America/Denver"]] as const) {
      const db = mockDb({ tables: RESOLVING_TABLES, shop, payload: quotePayload({ timezone }) })
      expect((await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })).ok).toBe(true)
      expect(vi.mocked(draftBookingConfirmationSms)).toHaveBeenLastCalledWith(expect.objectContaining({ isoStartTime: RANGE.start, timezone: told }))
    }
  })
  it("payload with quote_id/lead_id: NO new lead; existing lead moves to booked; appointment linked", async () => {
    const writes: Write[] = []
    const db = mockDb({ tables: RESOLVING_TABLES, writes })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    expect(leadInserts(writes)).toHaveLength(0)
    expect(mockedMoveLeadToStage).toHaveBeenCalledWith(db, "shop-1", "lead-1", "booked", {
      by: "system",
    })
    const link = writes.find(
      (w) => w.table === "appointments" && w.values.lead_id === "lead-1"
    )
    expect(link).toBeDefined()
  })

  it("a booking prepared from the lead itself, with no quote, books that lead and makes no second one", async () => {
    const writes: Write[] = []
    const db = mockDb({
      payload: quotePayload({ quote_id: undefined, source: undefined, duration_source: "owner", customer_id: "cust-1" }),
      tables: { leads: { id: "lead-1", shop_id: "shop-1" }, customers: { id: "cust-1", shop_id: "shop-1" } },
      writes,
    })
    expect((await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })).ok).toBe(true)
    expect(leadInserts(writes)).toHaveLength(0)
    expect(mockedMoveLeadToStage).toHaveBeenCalledWith(db, "shop-1", "lead-1", "booked", { by: "system" })
    expect(quoteStatusUpdates(writes)).toHaveLength(0)
  })

  it("without a calendar it books nothing and says what to do", async () => {
    vi.mocked(aurinko.getAccessTokenForShop).mockResolvedValueOnce(null as never)
    const writes: Write[] = []
    const res = await executeApproval(mockDb({ tables: RESOLVING_TABLES, writes }), "pa-1", "shop-1", { userId: "owner-1" })
    expect(res).toMatchObject({ ok: false, error: "Connect Google Calendar in Settings, then approve this booking. Nothing was booked." })
    expect(writes.filter((w) => w.table !== "pending_actions")).toEqual([])
    expect(mockedMoveLeadToStage).not.toHaveBeenCalled()
  })

  it("rejects before side effects: quote row is the trusted anchor", async () => {
    const writes: Write[] = []
    const db = mockDb({
      payload: quotePayload({ lead_id: "lead-forged" }),
      tables: { quotes: { id: "q-1", lead_id: "lead-real" }, leads: { id: "lead-real" } },
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(false)
    expect(leadInserts(writes)).toHaveLength(0)
    expect(quoteStatusUpdates(writes)).toHaveLength(0)
    expect(mockedMoveLeadToStage).not.toHaveBeenCalled()
    expect(aurinko.createCalendarEvent).not.toHaveBeenCalled()
  })

  it("rejects before side effects: foreign/unknown refs (shop-scoped lookups return nothing)", async () => {
    const writes: Write[] = []
    const db = mockDb({
      tables: { quotes: null, leads: null }, // .eq(shop_id) filtered them out
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(false)
    expect(leadInserts(writes)).toHaveLength(0)
    expect(quoteStatusUpdates(writes)).toHaveLength(0)
    expect(mockedMoveLeadToStage).not.toHaveBeenCalled()
    expect(aurinko.createCalendarEvent).not.toHaveBeenCalled()
  })

  it("rejects before side effects: lead READ ERROR (transient fault, not a clean not-found)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const writes: Write[] = []
    const db = mockDb({
      tables: RESOLVING_TABLES,
      readErrors: { leads: { message: "connection reset" } },
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(false)
    expect(leadInserts(writes)).toHaveLength(0)
    expect(quoteStatusUpdates(writes)).toHaveLength(0)
    expect(mockedMoveLeadToStage).not.toHaveBeenCalled()
    expect(aurinko.createCalendarEvent).not.toHaveBeenCalled()
  })

  it("rejects before side effects: quote resolves but its lead was deleted", async () => {
    const writes: Write[] = []
    const db = mockDb({
      tables: { quotes: { id: "q-1", shop_id: "shop-1", lead_id: "lead-gone" }, leads: null },
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(false)
    expect(leadInserts(writes)).toHaveLength(0)
    expect(quoteStatusUpdates(writes)).toHaveLength(0)
    expect(mockedMoveLeadToStage).not.toHaveBeenCalled()
    expect(aurinko.createCalendarEvent).not.toHaveBeenCalled()
  })

  it("no refs at all (voice booking / old in-flight payload): create path unchanged, no quote reads matter", async () => {
    const writes: Write[] = []
    const db = mockDb({
      payload: quotePayload({ quote_id: undefined, lead_id: undefined, source: undefined, duration_source: "owner" }),
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    expect(leadInserts(writes)).toHaveLength(1)
    expect(quoteStatusUpdates(writes)).toHaveLength(0)
  })
})

describe("executeBookAppointment — quote advances to booked only on DURABLE success", () => {
  it("successful serialized write → quotes.status = booked (shop-scoped, guarded)", async () => {
    const writes: Write[] = []
    const db = mockDb({ tables: RESOLVING_TABLES, writes })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    expect(quoteStatusUpdates(writes)).toHaveLength(1)
    // Best-effort job link rides along.
    const jobLink = writes.find(
      (w) => w.table === "appointments" && w.values.quote_id === "q-1"
    )
    expect(jobLink).toBeDefined()
  })

  it("serialized-write CONFLICT → refused; quote NOT advanced, lead untouched", async () => {
    const writes: Write[] = []
    const db = mockDb({
      tables: RESOLVING_TABLES,
      rpcResult: { status: "conflict", conflict_ids: ["appt-race"] },
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(false)
    expect(quoteStatusUpdates(writes)).toHaveLength(0)
    expect(leadInserts(writes)).toHaveLength(0)
    expect(mockedMoveLeadToStage).not.toHaveBeenCalled()
  })

  it("serialized-write ERROR → failure; quote NOT advanced", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const writes: Write[] = []
    const db = mockDb({
      tables: RESOLVING_TABLES,
      rpcResult: new Error("insert exploded"),
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(false)
    expect(quoteStatusUpdates(writes)).toHaveLength(0)
  })

  it("replay ('exists'): executed idempotently AND the quote/lead bookkeeping self-heals", async () => {
    const writes: Write[] = []
    const db = mockDb({
      tables: RESOLVING_TABLES,
      rpcResult: { status: "exists", id: "appt-original" },
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    // The same canonical result a first execution records: the lead it booked.
    expect(res).toMatchObject({ status: "executed", resultId: "lead-1" })
    expect(writes.filter((w) => w.table === "pending_actions" && "result_id" in w.values).map((w) => w.values)).toEqual([{ result_id: "lead-1" }])
    // No duplicate lead, but the (idempotent) stage move + quote advance re-run
    // so a crash between the appointment write and this bookkeeping repairs.
    expect(leadInserts(writes)).toHaveLength(0)
    expect(mockedMoveLeadToStage).toHaveBeenCalledWith(db, "shop-1", "lead-1", "booked", {
      by: "system",
    })
    expect(quoteStatusUpdates(writes)).toHaveLength(1)
  })

  it("replay fast-path (prior appointment row): same idempotent repair", async () => {
    const writes: Write[] = []
    const db = mockDb({
      tables: { ...RESOLVING_TABLES, appointments: { id: "appt-prior", customer_id: "cust-1" } },
      writes,
    })
    const res = await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })
    expect(res.ok).toBe(true)
    // The same canonical result a first execution records: the lead it booked.
    expect(res).toMatchObject({ status: "executed", resultId: "lead-1" })
    expect(writes.filter((w) => w.table === "pending_actions" && "result_id" in w.values).map((w) => w.values)).toEqual([{ result_id: "lead-1" }])
    expect(leadInserts(writes)).toHaveLength(0)
    expect(mockedMoveLeadToStage).toHaveBeenCalledWith(db, "shop-1", "lead-1", "booked", {
      by: "system",
    })
    expect(quoteStatusUpdates(writes)).toHaveLength(1)
  })
})
