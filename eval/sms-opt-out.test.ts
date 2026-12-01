import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { sendOpsAlert } from "@/lib/alerts"
import { findOrCreateCustomer } from "@/lib/customers"
import { alertOptOutNotRecorded, isInboundOptOut, recordSmsOptOut } from "@/lib/sms-opt-out"
import { parseInboundSms } from "@/lib/twilio"

vi.mock("@/lib/customers", () => ({ findOrCreateCustomer: vi.fn() }))
vi.mock("@/lib/alerts", () => ({ sendOpsAlert: vi.fn() }))

const resolve = vi.mocked(findOrCreateCustomer)
const customer = (id: string) =>
  ({ ok: true, customer: { id }, created: false }) as Awaited<ReturnType<typeof findOrCreateCustomer>>
const client = (rpc: (name: string, args: { p_customer: string }) => Promise<{ error: unknown }>) =>
  ({ rpc: vi.fn(rpc) }) as unknown as SupabaseClient
const never = () => new Promise<never>(() => {})

beforeEach(() => {
  vi.useFakeTimers()
  resolve.mockReset()
  vi.mocked(sendOpsAlert).mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("recordSmsOptOut is bounded in time and follows the live customer", () => {
  it("a database that never answers is reported as unrecorded inside Twilio's 15 s timeout", async () => {
    resolve.mockImplementation(never)
    const done = recordSmsOptOut(client(async () => ({ error: null })), "shop-1", "+15035550133")
    await vi.advanceTimersByTimeAsync(14_000)
    await expect(done).resolves.toEqual({ recorded: false, customerId: null })
    expect(resolve).toHaveBeenCalledTimes(3)
  })

  it("a suppression write that never answers is retried, and the next attempt lands", async () => {
    resolve.mockResolvedValue(customer("cust-1"))
    let calls = 0
    const done = recordSmsOptOut(
      client(() => (++calls === 1 ? never() : Promise.resolve({ error: null }))),
      "shop-1",
      "+15035550133"
    )
    await vi.advanceTimersByTimeAsync(14_000)
    await expect(done).resolves.toEqual({ recorded: true, customerId: "cust-1" })
  })

  it("a customer merged away between attempts is resolved again, not retried against the retired id", async () => {
    resolve.mockResolvedValueOnce(customer("retired")).mockResolvedValue(customer("kept"))
    const done = recordSmsOptOut(
      client(async (_n, a) => ({ error: a.p_customer === "retired" ? { message: "does not belong" } : null })),
      "shop-1",
      "+15035550133"
    )
    await vi.advanceTimersByTimeAsync(14_000)
    await expect(done).resolves.toEqual({ recorded: true, customerId: "kept" })
  })
})

describe("alertOptOutNotRecorded never blocks the evidence write", () => {
  it("a page destination that never answers is abandoned; only a fixed line is logged", async () => {
    vi.mocked(sendOpsAlert).mockImplementation(never)
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const done = alertOptOutNotRecorded("shop-1", "SM1")
    await vi.advanceTimersByTimeAsync(6_500)
    await expect(done).resolves.toBeUndefined()
    expect(log.mock.calls).toEqual([["[twilio sms] opt-out page delivery timed out"]])
  })
})

describe("isInboundOptOut", () => {
  const sms = (extra: Record<string, string>) =>
    parseInboundSms(new URLSearchParams({ From: "+15035550133", To: "+15035550111", ...extra })).parsed

  it("honors Twilio's signed Advanced Opt-Out STOP for a keyword Gradia does not know", () => {
    expect(isInboundOptOut(sms({ Body: "ALTO", OptOutType: "STOP" }))).toBe(true)
    expect(isInboundOptOut(sms({ Body: "ALTO", OptOutType: " stop " }))).toBe(true)
  })

  it("START and HELP verdicts, or no verdict, change nothing; the customer's STOP always wins", () => {
    for (const OptOutType of ["START", "HELP", "", "STOPPED"]) {
      expect(isInboundOptOut(sms({ Body: "hello", OptOutType })), OptOutType).toBe(false)
    }
    expect(isInboundOptOut(sms({ Body: "hello" }))).toBe(false)
    expect(isInboundOptOut(sms({ Body: "STOP", OptOutType: "START" }))).toBe(true)
  })
})
