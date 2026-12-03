import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The read paths behind the investor / first-owner story. Each one is tenant-bound
 * (every query carries the active shop), read-only, and never turns a failed read
 * into a fact: an unreadable source is null or left out, not zero or "none".
 */

type Reply = { data: unknown; error: unknown }
const db = vi.hoisted(() => ({
  replies: {} as Record<string, Reply | Reply[]>,
  calls: [] as { table: string; ops: string[] }[],
}))
vi.mock("server-only", () => ({}))
vi.mock("@/lib/shop", () => ({
  requireShop: async () => ({ id: "shop-1", name: "Synthetic" }),
  getOptionalShop: async () => ({ id: "shop-1", name: "Synthetic" }),
}))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const call = { table, ops: [] as string[] }
      db.calls.push(call)
      const chain: Record<string, unknown> = {}
      for (const m of ["select", "eq", "in", "or", "not", "order", "limit", "maybeSingle", "neq", "like"]) {
        chain[m] = (...args: unknown[]) => {
          call.ops.push(`${m}(${args.map((a) => JSON.stringify(a)).join(",")})`)
          return chain
        }
      }
      chain.then = (resolve: (r: Reply) => unknown) => {
        const queued = db.replies[table]
        const reply = Array.isArray(queued) ? (queued.shift() ?? { data: [], error: null }) : (queued ?? { data: [], error: null })
        return resolve(reply)
      }
      return chain
    },
  }),
}))

import { listActivityFeed } from "@/lib/data/activity"
import { getCustomerDetailForCurrentShop } from "@/lib/data/customers"
import { readDecisionOutcome } from "@/lib/data/decision-result"
import { findProposalCustomer, listDecisionReasons, previewQuoteProposals } from "@/lib/data/proposal-context"

beforeEach(() => {
  db.replies = {}
  db.calls = []
})
const AT = "2026-12-01T20:00:00Z"
const everyQueryIsShopBound = () => {
  for (const call of db.calls) {
    // The shop row itself is keyed by id; every other table by shop_id.
    expect(call.ops, call.table).toContain(call.table === "shops" ? 'eq("id","shop-1")' : 'eq("shop_id","shop-1")')
  }
}

describe("Activity narrates only what happened, and links what it produced", () => {
  const action = (id: string, patch: Record<string, unknown>) => ({
    id, action_type: "create_quote", payload: { customer_name: "Ada Rivera (Demo)", services: ["Ceramic Coating (Demo)"] },
    status: "pending", result_id: null, decided_at: null, created_at: AT, ...patch,
  })

  it("a waiting quote is 'proposed', a created one shows its status and total and opens its record, a dropped one did nothing", async () => {
    db.replies.pending_actions = { data: [
      action("staged", {}),
      action("made", { status: "approved", result_id: "quote-1", decided_at: AT }),
      action("dropped", { status: "rejected", decided_at: AT }),
      action("lead", { action_type: "create_lead", status: "pending", payload: { customer_name: "Ada Rivera (Demo)" } }),
      action("text", { action_type: "send_sms", status: "rejected", decided_at: AT, payload: { customer_name: "Bo" } }),
    ], error: null }
    db.replies.quotes = { data: [{ id: "quote-1", total_cents: 70000, is_range: false, status: "draft" }], error: null }
    const byId = Object.fromEntries((await listActivityFeed()).map((i) => [i.id.replace("action:", ""), i]))
    expect(byId.staged).toMatchObject({ title: "Proposed a draft quote for Ada Rivera (Demo)", outcome: "needs-you", href: "/approvals" })
    expect(byId.made).toMatchObject({ title: "Created a draft quote for Ada Rivera (Demo)", outcome: "handled", href: "/approvals/made", result: "Draft, not sent · $700", detail: "Ceramic Coating (Demo)" })
    expect(byId.dropped).toMatchObject({ title: "Dropped a draft quote for Ada Rivera (Demo)", outcome: "dropped", href: null })
    expect(byId.lead.title).toBe("Proposed a lead — Ada Rivera (Demo)")
    expect(byId.text.title).toBe("Dropped a text to Bo")
    for (const item of Object.values(byId)) expect(item.title).not.toMatch(/^Handled /)
    everyQueryIsShopBound()
  })

  it("an unreadable quote leaves the result out instead of guessing", async () => {
    db.replies.pending_actions = { data: [action("made", { status: "approved", result_id: "quote-1", decided_at: AT })], error: null }
    db.replies.quotes = { data: null, error: { message: "private" } }
    const [item] = await listActivityFeed()
    expect(item.outcome).toBe("handled")
    expect(item.result).toBeNull()
  })
})

describe("the decision record reads back the record a decision produced", () => {
  const decided = (patch: Record<string, unknown>) => ({
    id: "a1", action_type: "create_quote" as const, status: "approved" as const, result_id: "quote-1", payload: {}, decided_at: AT, ...patch,
  })

  it("a created quote shows its total and status and opens the customer and the quote list", async () => {
    db.replies.shops = { data: { timezone: "America/Los_Angeles" }, error: null }
    db.replies.quotes = { data: { customer_id: "cust-1", total_cents: 70000, is_range: false, status: "draft" }, error: null }
    const outcome = await readDecisionOutcome(decided({}))
    expect(outcome).toMatchObject({
      kind: "result", title: "Draft quote created", decidedAt: "Dec 1, 12:00 PM",
      facts: ["$700", "Draft, not sent", "Not linked to a lead in your pipeline. The proposal did not name a lead."],
    })
    expect(outcome.kind === "result" && outcome.links.map((l) => l.href)).toEqual(["/customers/cust-1", "/customers?tab=quotes"])
    everyQueryIsShopBound()
  })

  it("a draft linked both ways to its lead says so and opens the pipeline", async () => {
    db.replies.quotes = { data: { id: "quote-1", customer_id: "cust-1", lead_id: "lead-1", total_cents: 70000, is_range: false, status: "draft" }, error: null }
    db.replies.leads = { data: { id: "lead-1", customer_name: "Ada Rivera (Demo)", quote_id: "quote-1" }, error: null }
    const outcome = await readDecisionOutcome(decided({ payload: { lead_action_id: "l-action" } }))
    expect(outcome).toMatchObject({ kind: "result", facts: ["$700", "Draft, not sent", "Linked to the lead for Ada Rivera (Demo)"], note: null })
    expect(outcome.kind === "result" && outcome.links).toEqual([
      { label: "Open customer record", href: "/customers/cust-1" },
      { label: "Open pipeline", href: "/customers" },
      { label: "Open Quotes", href: "/customers?tab=quotes" },
    ])
    expect(db.calls.find((c) => c.table === "leads")?.ops).toContain('eq("id","lead-1")')
    everyQueryIsShopBound()
  })

  it("an unlinked draft says why, from the record, never guessed", async () => {
    // The approval recorded why the lead it named was not linked.
    db.replies.quotes = { data: { id: "quote-1", customer_id: "cust-1", lead_id: null, total_cents: 70000, is_range: false, status: "draft" }, error: null }
    let outcome = await readDecisionOutcome(decided({ payload: { lead_action_id: "l-action", lead_link: "not_linked", lead_link_reason: "lead_not_saved" } }))
    expect(outcome.kind === "result" && outcome.facts[2]).toBe("Not linked to a lead in your pipeline. The lead was not saved.")
    expect(outcome.kind === "result" && outcome.links.map((l) => l.href)).toEqual(["/customers/cust-1", "/customers?tab=quotes"])
    // Named a lead, nothing recorded about why (or linked, then the lead was deleted): no reason is invented.
    outcome = await readDecisionOutcome(decided({ payload: { lead_id: "lead-1" } }))
    expect(outcome.kind === "result" && outcome.facts[2]).toBe("Not linked to a lead in your pipeline.")
    // The quote names a lead that now shows a different quote: not called linked, no reason invented.
    db.replies.quotes = { data: { id: "quote-1", customer_id: "cust-1", lead_id: "lead-1", total_cents: 70000, is_range: false, status: "draft" }, error: null }
    db.replies.leads = { data: { id: "lead-1", customer_name: "Ada", quote_id: "quote-2" }, error: null }
    outcome = await readDecisionOutcome(decided({ payload: { lead_id: "lead-1" } }))
    expect(outcome.kind === "result" && outcome.facts[2]).toBe("Not linked to a lead in your pipeline.")
    // An unreadable lead is said so.
    db.replies.leads = { data: null, error: { message: "private" } }
    outcome = await readDecisionOutcome(decided({ payload: { lead_id: "lead-1" } }))
    expect(outcome).toMatchObject({ kind: "result", facts: [], note: "The result could not be read. Refresh before relying on it." })
    everyQueryIsShopBound()
  })

  it("an unreadable or missing result is said so, an approval without a result is unconfirmed, a drop did nothing", async () => {
    db.replies.quotes = [{ data: null, error: { message: "private" } }, { data: null, error: null }]
    expect(await readDecisionOutcome(decided({}))).toMatchObject({ kind: "result", facts: [], note: "The result could not be read. Refresh before relying on it." })
    expect(await readDecisionOutcome(decided({}))).toMatchObject({ kind: "result", facts: [], note: "The record this created is no longer on file." })
    expect(await readDecisionOutcome(decided({ result_id: null }))).toMatchObject({ kind: "unconfirmed" })
    expect(await readDecisionOutcome(decided({ status: "rejected", result_id: null }))).toMatchObject({ kind: "dropped" })
  })

  it("a saved lead opens the customer it was filed under", async () => {
    db.replies.leads = { data: { customer_id: "cust-9" }, error: null }
    const outcome = await readDecisionOutcome(decided({ action_type: "create_lead", result_id: "lead-1" }))
    expect(outcome.kind === "result" && outcome.links).toEqual([{ label: "Open customer record", href: "/customers/cust-9" }])
  })
})

describe("the approval card's context", () => {
  it("decision-log reasons are read for exactly the given proposals; a failed read is null, not an empty log", async () => {
    db.replies.action_decisions = { data: [{ pending_action_id: "q1", because: "Staged a draft quote because Ada asked." }], error: null }
    expect(await listDecisionReasons(["q1", "l1"])).toEqual({ q1: "Staged a draft quote because Ada asked." })
    expect(db.calls[0].ops).toContain('in("pending_action_id",["q1","l1"])')
    db.replies.action_decisions = { data: null, error: { message: "private" } }
    expect(await listDecisionReasons(["q1"])).toBeNull()
    expect(await listDecisionReasons([])).toEqual({})
    everyQueryIsShopBound()
  })

  const quote = (id: string, phone: string, car: string, services: string[]) => ({
    id, action_type: "create_quote" as const, payload: { customer_name: "Ada", phone, car_info: car, services },
  })
  const menu = [
    { id: "s1", name: "Ceramic Coating (Demo)", price_cents: 65000, base_price_by_size: { sedan: 60000, truck_suv: 70000 }, condition_multipliers: [] },
  ]

  it("previews the menu price for the customer's saved vehicle size, and the base price when no size is on file", async () => {
    db.replies.services = { data: menu, error: null }
    db.replies.customers = { data: [{ id: "cust-1", phone_canonical: "+15550000101" }], error: null }
    db.replies.vehicles = { data: [{ id: "v1", customer_id: "cust-1", year: 2022, make: "Tesla", model: "Model Y", color: "White", size_class: "truck_suv" }], error: null }
    const previews = await previewQuoteProposals([
      quote("known", "+1 555 000 0101", "2022 Tesla Model Y, white", ["Ceramic Coating (Demo)", "Paint correction"]),
      quote("stranger", "+15550000999", "2019 Honda Civic", ["ceramic coating"]),
    ])
    expect(previews.known).toEqual({ lines: [{ name: "Ceramic Coating (Demo)", cents: 70000 }], totalCents: 70000, size: "Truck / SUV", unmatched: ["Paint correction"] })
    expect(previews.stranger).toEqual({ lines: [{ name: "Ceramic Coating (Demo)", cents: 65000 }], totalCents: 65000, size: null, unmatched: [] })
    const customers = db.calls.find((c) => c.table === "customers")!
    expect(customers.ops).toContain('in("phone_canonical",["+15550000101","+15550000999"])')
    everyQueryIsShopBound()
  })

  it("a failed menu read previews nothing rather than a wrong price; non-quote proposals are never priced", async () => {
    db.replies.services = { data: null, error: { message: "private" } }
    expect(await previewQuoteProposals([quote("q", "+15550000101", "", ["Ceramic Coating (Demo)"])])).toEqual({})
    db.calls = []
    expect(await previewQuoteProposals([{ id: "l", action_type: "create_lead", payload: {} }])).toEqual({})
    expect(db.calls).toEqual([])
  })

  it("links one exact customer, never an ambiguous or unreadable one", async () => {
    db.replies.customers = { data: [{ id: "cust-1", name: "Ada" }], error: null }
    expect(await findProposalCustomer({ phone: "+15550000101" })).toEqual({ status: "found", customer: { id: "cust-1", name: "Ada" } })
    db.replies.customers = { data: [{ id: "a" }, { id: "b" }], error: null }
    expect(await findProposalCustomer({ phone: "+15550000101" })).toEqual({ status: "none" })
    db.replies.customers = { data: null, error: { message: "private" } }
    expect(await findProposalCustomer({ phone: "+15550000101" })).toEqual({ status: "unreadable" })
    expect(await findProposalCustomer({ phone: "not a phone" })).toEqual({ status: "none" })
    everyQueryIsShopBound()
  })
})

describe("the customer record's context", () => {
  it("vehicles, quotes and open proposals that cannot be read are null, never shown as none", async () => {
    db.replies.customers = { data: { id: "cust-1", shop_id: "shop-1", name: "Ada", phone: "+15550000101" }, error: null }
    db.replies.vehicles = { data: null, error: { message: "private" } }
    db.replies.quotes = { data: [{ id: "q", status: "draft", total_cents: 70000, is_range: false, created_by: "agent", created_at: AT }], error: null }
    db.replies.pending_actions = { data: null, error: { message: "private" } }
    const detail = await getCustomerDetailForCurrentShop("cust-1")
    expect(detail?.vehicles).toBeNull()
    expect(detail?.proposals).toBeNull()
    expect(detail?.quotes).toHaveLength(1)
    const proposals = db.calls.find((c) => c.table === "pending_actions")!
    expect(proposals.ops).toContain('in("status",["pending","edit_requested"])')
    expect(proposals.ops).toContain('or("payload->>customer_id.eq.cust-1,payload->>phone.eq.+15550000101")')
    everyQueryIsShopBound()
  })
})
