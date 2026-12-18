import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ db: null as unknown, execute: vi.fn() }))
vi.mock("server-only", () => ({}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000" }) }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-1", name: "Shine Co" }), requireUser: async () => ({ id: "owner-1" }) }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mocks.db }))
vi.mock("@/lib/memory", () => ({ recordInteraction: vi.fn(async () => ({ ok: true })) }))
vi.mock("@/lib/service-purpose", async (original) => ({ ...(await original<object>()), servicePayload: async (_db: unknown, _shop: string, payload: unknown) => payload }))
vi.mock("@/lib/tenant-references", () => ({ validQuoteReferences: async () => true, validTenantReferences: async () => true }))
vi.mock("@/lib/pipeline", async (original) => ({ ...(await original<object>()), moveLeadToStage: vi.fn(async () => true) }))
vi.mock("@/lib/approvals", async (original) => ({ ...(await original<object>()), executeApproval: mocks.execute }))

import { listQuotesForCurrentShop, markQuoteAsSent, markQuoteSharedByOwner, sendQuote } from "@/app/actions/quotes"
import { recordInteraction } from "@/lib/memory"
import { moveLeadToStage } from "@/lib/pipeline"
import { quoteSendState } from "@/lib/quote-send-state"
import { STRINGS } from "@/lib/strings"

/**
 * A draft quote is not always "not sent". Its text can be waiting in Approvals, can have no
 * confirmed result, or can have gone out without the quote being marked, in which case the
 * customer's link refuses an answer. The Quotes tab called all three "Priced but not sent"
 * and offered to send again.
 */

const Q = "11111111-1111-4111-8111-111111111111"
const SENT_AT = "2026-12-10T18:00:00.000Z"
const SAYS = STRINGS.pages.customers.quoteSend
type Row = Record<string, unknown>

const send = (over: Row = {}): Row => ({
  id: "act-1", shop_id: "shop-1", action_type: "send_sms", status: "pending", result_id: null, decided_at: SENT_AT, payload: { quote_id: Q }, ...over,
})
const wentOut = (over: Row = {}) => send({ status: "approved", result_id: "msg-1", ...over })

/** Filters for real, so a row from another shop or quote is only found if the code asks for it. */
function database(actions: Row[], quote: Row = {}, broken: string[] = []) {
  const tables: Record<string, Row[]> = {
    quotes: [{ id: Q, shop_id: "shop-1", customer_id: "cust-1", lead_id: "lead-1", status: "draft", sent_via: null, sent_at: null, total_cents: 25000, public_token: "tok", customers: { name: "Dana Reyes", phone: null, email: "dana@example.test" }, ...quote }],
    customers: [{ id: "cust-1", shop_id: "shop-1", name: "Dana Reyes", phone: "+15035550142", email: "dana@example.test" }],
    pending_actions: actions.map((a) => ({ ...a })),
  }
  const read = (row: Row, column: string) => column.startsWith("payload->>") ? (row.payload as Row)[column.slice(10)] : row[column]
  mocks.db = {
    from(table: string) {
      const tests: ((r: Row) => boolean)[] = []
      let patch: Row | null = null
      const run = () => {
        if (broken.includes(patch ? `${table}:update` : table)) return { data: null, error: { message: "down" } }
        const rows = tables[table]!.filter((r) => tests.every((t) => t(r)))
        if (patch) for (const r of rows) Object.assign(r, patch)
        return { data: rows.map((r) => ({ ...r, quote_id: r.payload ? read(r, "payload->>quote_id") : r.quote_id })), error: null }
      }
      const one = async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error } }
      const q: Row = {
        select: () => q, order: () => q, limit: () => q,
        eq: (c: string, v: unknown) => (tests.push((r) => read(r, c) === v), q),
        is: (c: string, v: unknown) => (tests.push((r) => read(r, c) === v), q),
        in: (c: string, v: unknown[]) => (tests.push((r) => v.includes(read(r, c))), q),
        update: (values: Row) => ((patch = values), q),
        insert: (values: Row) => { const row = { id: "act-new", status: "pending", result_id: null, ...values }; tables[table]!.push(row); return { select: () => ({ single: async () => ({ data: row, error: null }) }) } },
        maybeSingle: one, single: one,
        then: (done: (v: unknown) => unknown) => Promise.resolve(run()).then(done),
      }
      return q
    },
  }
  return tables
}

beforeEach(() => {
  mocks.execute.mockReset().mockResolvedValue({ ok: true, status: "executed" })
  vi.mocked(moveLeadToStage).mockClear()
  vi.mocked(recordInteraction).mockClear()
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

describe("where a draft's message stands", () => {
  const row = (status: string, result_id: string | null = null, action_type = "send_sms") => ({ id: status, action_type, status, result_id, quote_id: Q })
  it("reads it from the card, and an approval without a result is never called sent", () => {
    expect(quoteSendState([])).toBeNull()
    expect(quoteSendState([row("rejected")])).toBeNull()
    expect(quoteSendState([row("pending", null, "create_quote")])).toBeNull()
    expect(quoteSendState([row("pending")])).toEqual({ state: "waiting", actionId: "pending", via: "sms" })
    expect(quoteSendState([row("edit_requested")])?.state).toBe("waiting")
    expect(quoteSendState([row("approved")])?.state).toBe("unconfirmed")
    expect(quoteSendState([row("approved", "m", "send_email")])).toEqual({ state: "unmarked", actionId: "approved", via: "email" })
  })
  it("a message that went out outranks one still waiting", () => {
    expect(quoteSendState([row("pending"), row("approved"), row("approved", "m")])?.state).toBe("unmarked")
    expect(quoteSendState([row("pending"), row("approved")])?.state).toBe("unconfirmed")
  })
})

describe("sending a draft", () => {
  it.each([
    ["is already waiting", send(), "waiting"],
    ["has no confirmed result", send({ status: "approved" }), "unconfirmed"],
    ["went out without the quote being marked", wentOut(), "unmarked"],
  ] as const)("is refused when its text %s: no second message is staged", async (_what, action, state) => {
    const tables = database([action])
    expect(await sendQuote(Q, "sms")).toEqual({ ok: false, held: false, error: SAYS.state[state].sms, send: { state, actionId: "act-1", via: "sms" } })
    expect(tables.pending_actions).toHaveLength(1)
    expect(mocks.execute).not.toHaveBeenCalled()
  })
  it("a check that cannot be made stops the send", async () => {
    const tables = database([], {}, ["pending_actions"])
    expect(await sendQuote(Q, "sms")).toEqual({ ok: false, held: false, error: SAYS.unreadable })
    expect(tables.pending_actions).toHaveLength(0)
  })
  it("goes out when the earlier card was dismissed, or belongs to another quote, shop or channel", async () => {
    for (const other of [send({ status: "rejected" }), send({ payload: { quote_id: "other" } }), send({ shop_id: "shop-2" }), send({ action_type: "send_email" })]) {
      database([other])
      expect(await sendQuote(Q, "sms")).toEqual({ ok: true, via: "sms" })
    }
    expect(mocks.execute).toHaveBeenCalledTimes(4)
  })
  it("a quote the customer already has can still be sent again on purpose", async () => {
    database([wentOut()], { status: "sent", sent_via: "sms" })
    expect(await sendQuote(Q, "email")).toEqual({ ok: true, via: "email" })
  })
  it("a held send says where the message is waiting", async () => {
    database([])
    mocks.execute.mockResolvedValue({ ok: false, error: "Quiet hours." })
    expect(await sendQuote(Q, "sms")).toEqual({ ok: false, held: true, error: "Quiet hours.", send: { state: "waiting", actionId: "act-new", via: "sms" } })
  })
})

describe("the list", () => {
  it("carries the state for drafts only", async () => {
    database([send()])
    expect((await listQuotesForCurrentShop())![0]).toMatchObject({ customer_name: "Dana Reyes", reach: { sms: false, email: true }, send: { state: "waiting" } })
    database([wentOut()], { status: "sent" })
    expect((await listQuotesForCurrentShop())![0]!.send).toBeNull()
  })
  it("a failed read is said, never shown as nothing", async () => {
    database([], {}, ["pending_actions"])
    expect((await listQuotesForCurrentShop())![0]!.send).toBe("unreadable")
    database([], {}, ["quotes"])
    expect(await listQuotesForCurrentShop()).toBeNull()
  })
})

describe("marking it as sent", () => {
  it("uses the recorded send: right channel, the time it went out, the lead moved, nothing sent", async () => {
    const tables = database([wentOut({ payload: { quote_id: Q, quote_sent_reconciliation: { status: "failed" } } })])
    expect(await markQuoteAsSent(Q)).toEqual({ ok: true })
    expect(tables.quotes[0]).toMatchObject({ status: "sent", sent_via: "sms", sent_at: SENT_AT })
    expect(moveLeadToStage).toHaveBeenCalledWith(mocks.db, "shop-1", "lead-1", "quote_sent", expect.anything())
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(tables.pending_actions).toHaveLength(1)
  })
  it.each([
    ["only waiting", [send()]],
    ["without a confirmed result", [send({ status: "approved" })]],
    ["from another shop", [wentOut({ shop_id: "shop-2" })]],
    ["not there at all", []],
  ])("is refused for a message that is %s", async (_what, actions) => {
    const tables = database(actions)
    expect(await markQuoteAsSent(Q)).toEqual({ ok: false, error: SAYS.markFailed })
    expect(tables.quotes[0]!.status).toBe("draft")
  })
  it("a write that fails again is not reported as done", async () => {
    const tables = database([wentOut()], {}, ["quotes:update"])
    expect(await markQuoteAsSent(Q)).toEqual({ ok: false, error: SAYS.markFailed })
    expect(tables.quotes[0]!.status).toBe("draft")
    expect((await markQuoteAsSent("not-an-id")).ok).toBe(false)
  })
})

describe("an owner who sent the link themselves", () => {
  it("opens the quote for an answer, names no channel, and sends nothing", async () => {
    const tables = database([])
    expect(await markQuoteSharedByOwner(Q)).toEqual({ ok: true })
    expect(tables.quotes[0]).toMatchObject({ status: "sent", sent_via: null, sent_at: expect.any(String) })
    expect(moveLeadToStage).toHaveBeenCalledWith(mocks.db, "shop-1", "lead-1", "quote_sent", { by: "owner", from: [null, "new", "needs_quote"] })
    expect(vi.mocked(recordInteraction).mock.calls[0]![1]).toMatchObject({ customerId: "cust-1", content: expect.stringContaining("by the owner") })
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(tables.pending_actions).toHaveLength(0)
  })
  it("never overwrites an answer, another shop's quote, or a write that failed", async () => {
    for (const quote of [{ status: "accepted" }, { status: "declined" }, { status: "sent", sent_at: SENT_AT }, { shop_id: "shop-2" }]) {
      const tables = database([], quote)
      expect(await markQuoteSharedByOwner(Q)).toEqual({ ok: false, error: SAYS.markFailed })
      expect(tables.quotes[0]).toMatchObject(quote)
    }
    database([], {}, ["quotes:update"])
    expect((await markQuoteSharedByOwner(Q)).ok).toBe(false)
    expect((await markQuoteSharedByOwner("not-an-id")).ok).toBe(false)
    expect(recordInteraction).not.toHaveBeenCalled()
    expect(moveLeadToStage).not.toHaveBeenCalled()
  })
})
