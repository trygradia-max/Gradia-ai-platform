import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * "Prove your first lead" through the real loader: a lead and an approved result count only
 * when the records tie them to each other. The fake applies every shop, id and status filter
 * it is given, so a read that forgot one would let the wrong row through.
 */
type Row = Record<string, unknown>
const h = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, fail: new Set<string>(), reads: [] as string[] }))

vi.mock("server-only", () => ({}))
vi.mock("@/app/actions/agent-definitions", () => ({ getAgentsHome: async () => ({ status: "unavailable" }), getBuilderResume: vi.fn() }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-1" }) }))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const tests: ((r: Row) => boolean)[] = []
      let cap = 1000
      let key = table
      const query = {
        select: () => query,
        eq: (c: string, v: unknown) => (tests.push((r) => r[c] === v), query),
        in: (c: string, v: unknown[]) => ((key = `${table}.${c}`), tests.push((r) => v.includes(r[c])), query),
        not: (c: string, op: string) => (op === "is" && tests.push((r) => r[c] !== null), query),
        or: () => (table === "customers" && tests.push((r) => r.source === "demo" || String(r.name).startsWith("SMOKE:")), query),
        order: () => query,
        limit: (n: number) => ((cap = n), query),
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (v: unknown) => unknown) => {
          h.reads.push(key)
          if (h.fail.has(key)) return Promise.resolve({ data: null, error: { message: "unreadable" }, count: null }).then(resolve)
          const data = (h.tables[table] ?? []).filter((r) => tests.every((t) => t(r))).slice(0, cap)
          return Promise.resolve({ data, error: null, count: data.length }).then(resolve)
        },
      }
      return query
    },
  }),
}))

import { loadSetupJourneyFacts } from "@/lib/data/setup-journey"
import { NEXT_STEP_ACTIONS } from "@/lib/setup-journey"

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const [LEAD_A, LEAD_B, CUST_A, CUST_B, QUOTE, JOB, ENTRY, ACTION] = [1, 2, 3, 4, 5, 6, 7, 8].map(uuid)
const shop_id = "shop-1"

const lead = (over: Row = {}) => ({ shop_id, id: LEAD_A, customer_id: CUST_A, source: null, customer_name: "Ada", quote_id: null, created_at: "2026-12-01T10:00:00Z", ...over })
const action = (over: Row = {}) => ({
  shop_id, id: ACTION, status: "approved", action_type: "send_sms", result_id: ENTRY, decided_at: "2026-12-02T10:00:00Z",
  smoke: null, source: null, lead_id: null, quote_id: null, ...over,
})
const entry = (over: Row = {}) => ({ shop_id, id: ENTRY, customer_id: CUST_A, ...over })
const quote = (over: Row = {}) => ({ shop_id, id: QUOTE, lead_id: LEAD_A, customer_id: CUST_A, ...over })
const quoteAction = (over: Row = {}) => action({ action_type: "create_quote", result_id: QUOTE, ...over })

const proof = async (tables: Record<string, Row[]>) => {
  h.tables = tables
  return (await loadSetupJourneyFacts()).proof
}
const proven = async (tables: Record<string, Row[]>) => (await proof(tables)).proven

beforeEach(() => {
  h.fail.clear()
  h.reads.length = 0
  vi.spyOn(console, "error").mockImplementation(() => {})
})

describe("first lead proof: the same lead", () => {
  it.each([
    ["a draft quote linked both ways", { pending_actions: [quoteAction()], quotes: [quote()], leads: [lead({ quote_id: QUOTE })] }],
    ["a booking that recorded its lead", { pending_actions: [action({ action_type: "book_appointment", result_id: LEAD_A })], leads: [lead()] }],
    ["a moved booking that carries its lead", { pending_actions: [action({ action_type: "reschedule_appointment", result_id: JOB })], appointments: [{ shop_id, id: JOB, lead_id: LEAD_A, customer_id: CUST_A }], leads: [lead()] }],
    ["a reply whose approved proposal named the lead", { pending_actions: [action({ lead_id: LEAD_A })], interactions: [entry()], leads: [lead({ customer_id: null })] }],
    ["a message about the lead's quote", { pending_actions: [action({ quote_id: QUOTE })], interactions: [entry()], quotes: [quote()], leads: [lead({ quote_id: QUOTE })] }],
  ])("%s counts", async (_name, tables) => {
    expect(await proven(tables)).toBe(true)
  })

  it.each([
    ["a quote for another lead than the one that is real", { pending_actions: [quoteAction()], quotes: [quote({ lead_id: LEAD_B, customer_id: CUST_B })], leads: [lead(), lead({ id: LEAD_B, customer_id: CUST_B, source: "demo", quote_id: QUOTE })] }],
    ["a quote with no lead, even for the lead's own customer", { pending_actions: [quoteAction()], quotes: [quote({ lead_id: null })], leads: [lead()] }],
    ["a quote the lead does not point back at", { pending_actions: [quoteAction()], quotes: [quote()], leads: [lead({ quote_id: uuid(99) })] }],
    ["a quote whose customer is not the lead's", { pending_actions: [quoteAction()], quotes: [quote({ customer_id: CUST_B })], leads: [lead({ quote_id: QUOTE })] }],
    ["a quote that is gone", { pending_actions: [quoteAction()], quotes: [], leads: [lead({ quote_id: QUOTE })] }],
    ["a booking that kept no lead", { pending_actions: [action({ action_type: "book_appointment", result_id: JOB })], leads: [lead()] }],
    ["a moved booking with no lead", { pending_actions: [action({ action_type: "reschedule_appointment", result_id: JOB })], appointments: [{ shop_id, id: JOB, lead_id: null, customer_id: CUST_A }], leads: [lead()] }],
    ["a reply naming a lead that does not exist, with no fall back to its customer", { pending_actions: [action({ lead_id: LEAD_B })], interactions: [entry()], leads: [lead()] }],
    ["a reply naming a malformed lead", { pending_actions: [action({ lead_id: "lead-1" })], interactions: [entry()], leads: [lead()] }],
    ["a reply naming one lead and another lead's quote", { pending_actions: [action({ lead_id: LEAD_B, quote_id: QUOTE })], interactions: [entry()], quotes: [quote()], leads: [lead({ quote_id: QUOTE }), lead({ id: LEAD_B })] }],
    ["a reply to another customer than the named lead's", { pending_actions: [action({ lead_id: LEAD_A })], interactions: [entry({ customer_id: CUST_B })], leads: [lead()] }],
  ])("%s does not", async (_name, tables) => {
    expect(await proven(tables)).toBe(false)
  })
})

describe("first lead proof: the same customer, where the record has no lead", () => {
  it.each([["send_sms"], ["send_email"], ["add_note"]])("%s for the lead's customer counts; for another customer it does not", async (action_type) => {
    const tables = (customer_id: string | null) => ({ pending_actions: [action({ action_type })], interactions: [entry({ customer_id })], leads: [lead()] })
    expect(await proven(tables(CUST_A))).toBe(true)
    expect(await proven(tables(CUST_B))).toBe(false)
    expect(await proven(tables(null))).toBe(false)
  })

  it("an approved customer edit counts for that customer only", async () => {
    const tables = (result_id: string) => ({ pending_actions: [action({ action_type: "update_customer", result_id })], leads: [lead()] })
    expect(await proven(tables(CUST_A))).toBe(true)
    expect(await proven(tables(CUST_B))).toBe(false)
  })

  it("the reviewed defect: a real lead for A and an approved result for B are both on file, and nothing is proven", async () => {
    const facts = await proof({
      pending_actions: [action(), quoteAction({ id: uuid(20) })],
      interactions: [entry({ customer_id: CUST_B })],
      quotes: [quote({ lead_id: null, customer_id: CUST_B })],
      leads: [lead()],
    })
    expect(facts).toMatchObject({ realLeads: 1, proven: false })
  })

  it("missing ids never match: a lead without a customer, and a result whose record is gone", async () => {
    expect(await proven({ pending_actions: [action()], interactions: [entry({ customer_id: null })], leads: [lead({ customer_id: null })] })).toBe(false)
    expect(await proven({ pending_actions: [action()], interactions: [], leads: [lead()] })).toBe(false)
  })

  it("two leads for one customer are ambiguous, and a decision made before the lead existed was not its next step", async () => {
    expect(await proven({ pending_actions: [action()], interactions: [entry()], leads: [lead(), lead({ id: LEAD_B })] })).toBe(false)
    for (const decided_at of ["2026-11-30T10:00:00Z", null])
      expect(await proven({ pending_actions: [action({ decided_at })], interactions: [entry()], leads: [lead()] })).toBe(false)
  })
})

describe("first lead proof: demo work, other shops and other actions", () => {
  it.each([
    ["a demo proposal (smoke)", { pending_actions: [quoteAction({ smoke: "true" })], quotes: [quote()], leads: [lead({ quote_id: QUOTE })] }],
    ["a demo proposal (source)", { pending_actions: [quoteAction({ source: "demo" })], quotes: [quote()], leads: [lead({ quote_id: QUOTE })] }],
    ["a demo lead", { pending_actions: [quoteAction()], quotes: [quote()], leads: [lead({ quote_id: QUOTE, source: "demo" })] }],
    ["a demo customer's lead", { pending_actions: [quoteAction()], quotes: [quote()], leads: [lead({ quote_id: QUOTE })], customers: [{ shop_id, id: CUST_A, name: "Ada", source: "demo" }] }],
    ["a message to a demo customer naming a real lead", { pending_actions: [action({ lead_id: LEAD_A })], interactions: [entry({ customer_id: CUST_B })], leads: [lead({ customer_id: null })], customers: [{ shop_id, id: CUST_B, name: "SMOKE: Bo", source: null }] }],
    ["another shop's quote and lead", { pending_actions: [quoteAction()], quotes: [quote({ shop_id: "shop-2" })], leads: [lead({ shop_id: "shop-2", quote_id: QUOTE })] }],
    ["another shop's approval", { pending_actions: [quoteAction({ shop_id: "shop-2" })], quotes: [quote()], leads: [lead({ quote_id: QUOTE })] }],
    ["an approval without a result", { pending_actions: [quoteAction({ result_id: null })], quotes: [quote()], leads: [lead({ quote_id: QUOTE })] }],
    ["a proposal still waiting", { pending_actions: [quoteAction({ status: "pending" })], quotes: [quote()], leads: [lead({ quote_id: QUOTE })] }],
    ["filing the lead itself", { pending_actions: [action({ action_type: "create_lead", result_id: LEAD_A })], leads: [lead()] }],
  ])("%s does not count", async (_name, tables) => {
    expect(await proven(tables)).toBe(false)
  })

  it("only next steps whose result can name a lead are read", () => {
    expect([...NEXT_STEP_ACTIONS].sort()).toEqual(["add_note", "book_appointment", "create_quote", "reschedule_appointment", "send_email", "send_sms", "update_customer"])
  })
})

describe("first lead proof: unreadable or truncated reads fail closed", () => {
  // Proven through every record type, so each read below is one the answer depends on.
  const everything = {
    pending_actions: [
      quoteAction(), action({ id: uuid(21) }), action({ id: uuid(22), action_type: "reschedule_appointment", result_id: JOB }),
    ],
    quotes: [quote()], interactions: [entry()], appointments: [{ shop_id, id: JOB, lead_id: LEAD_A, customer_id: CUST_A }], leads: [lead({ quote_id: QUOTE })],
  }
  it.each([["customers"], ["pending_actions.action_type"], ["quotes.id"], ["appointments.id"], ["interactions.id"], ["leads.id"], ["leads.customer_id"]])(
    "an unreadable %s read is unknown, never proven",
    async (read) => {
      expect(await proven(everything)).toBe(true)
      expect(h.reads).toContain(read)
      h.fail.add(read)
      expect(await proven(everything)).toBeNull()
    }
  )

  it("a full page of unlinked results is unknown, one row fewer is a real no", async () => {
    const unlinked = (n: number) => ({
      pending_actions: Array.from({ length: n }, (_, i) => action({ id: uuid(1000 + i), result_id: uuid(5000 + i) })), interactions: [], leads: [lead()],
    })
    expect(await proven(unlinked(100))).toBeNull()
    expect(await proven(unlinked(99))).toBe(false)
  })

  it("capped demo-customer and customer-lead reads are unknown: what was cut off could change the answer", async () => {
    const base = { pending_actions: [action()], interactions: [entry()], leads: [lead()] }
    expect(await proven({ ...base, customers: Array.from({ length: 1000 }, (_, i) => ({ shop_id, id: uuid(9000 + i), name: "SMOKE: x", source: null })) })).toBeNull()
    expect(await proven({ ...base, leads: Array.from({ length: 1000 }, (_, i) => lead({ id: uuid(9000 + i) })) })).toBeNull()
  })
})
