import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { SupabaseClient } from "@supabase/supabase-js"

const mocks = vi.hoisted(() => ({ db: null as unknown }))
vi.mock("server-only", () => ({}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => ({}), unstable_rethrow: () => {} }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mocks.db }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-1" }) }))
vi.mock("@/lib/pipeline", async (original) => ({ ...(await original<object>()), moveLeadToStage: vi.fn(async () => true) }))
vi.mock("@/lib/customers", async (original) => ({ ...(await original<object>()), findOrCreateCustomer: vi.fn(async () => ({ ok: true, customer: { id: "cust-1" } })) }))
vi.mock("@/lib/vehicles", async (original) => ({ ...(await original<object>()), upsertCustomerVehicle: vi.fn(async () => null), vehiclesByCustomerIds: vi.fn(async () => new Map()) }))
vi.mock("@/lib/crm-provider", () => ({ pushBookingToCrm: vi.fn(), pushLeadToCrm: vi.fn() }))
vi.mock("@/lib/data/lead-booking", () => ({ readLeadBookingState: async () => ({ kind: "none" }) }))

import { getLeadDetail } from "@/app/actions/pipeline"
import { LeadRequestBlock, LeadSourceMark } from "@/components/gradia/pipeline-board"
import { executeApproval } from "@/lib/approvals"
import { leadSourceLabel } from "@/lib/lead-source"

/**
 * A website or Facebook lead showed a phone icon, the list printed "website_form", an
 * approved text lead lost its source, and the panel never showed what the person asked
 * for. A source is named from what was recorded, and nothing recorded claims nothing.
 */

type Row = Record<string, unknown>
const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node)

describe("a lead's source", () => {
  it.each([["website_form", "Website form"], ["meta_lead_ads", "Facebook lead ad"], ["sms", "Text"], ["voice", "Phone call"], ["import", "Imported list"], ["quote_page", "Quote page"], ["Referral", "Referral"], [" Google ", "Google"], ["", null], [null, null]])("%j reads %j", (source, label) => {
    expect(leadSourceLabel(source)).toBe(label)
  })
  it("nothing recorded shows no mark, so it never reads as a phone call", () => {
    expect(html(createElement(LeadSourceMark, { source: null }))).toBe("")
    const website = html(createElement(LeadSourceMark, { source: "website_form" }))
    expect(website).toContain("Website form")
    expect(website).not.toContain("lucide-phone")
    expect(html(createElement(LeadSourceMark, { source: "voice" }))).toContain("lucide-phone")
  })
})

describe("the lead's panel", () => {
  const lead = (over: Row = {}) => ({ id: "lead-1", shop_id: "shop-1", customer_id: null, customer_name: "Dana Reyes", phone: "+15035550142", car_info: "2021 Tesla Model 3", pin_notes: "Requested service: Ceramic coating\nCan you do it before Friday?", source: "website_form", ...over })
  const open = async (row: Row) => {
    const q: Row = { maybeSingle: async () => ({ data: row, error: null }) }
    for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q
    mocks.db = { from: () => q }
    return (await getLeadDetail("lead-1"))!
  }
  it("shows what they asked for, in their words, and where it came from", async () => {
    const out = html(createElement(LeadRequestBlock, { detail: await open(lead()) }))
    expect(out).toContain("Requested service: Ceramic coating\nCan you do it before Friday?")
    expect(out).toContain("Came from: Website form")
    expect(out).not.toContain("website_form")
  })
  it("escapes what a stranger typed, and is absent when there is nothing to say", async () => {
    expect(html(createElement(LeadRequestBlock, { detail: await open(lead({ pin_notes: "<img src=x onerror=alert(1)>" })) }))).not.toContain("<img")
    expect(html(createElement(LeadRequestBlock, { detail: await open(lead({ pin_notes: "  ", source: null })) }))).toBe("")
  })
})

describe("approving a proposal", () => {
  function database(action_type: string, source: unknown) {
    const writes: { table: string; values: Row }[] = []
    const claimed = { id: "pa-1", shop_id: "shop-1", action_type, payload: { customer_name: "Dana Reyes", phone: "+15035550142", car_info: null, pin_notes: "Asked for a price", status: "new", ...(source === undefined ? {} : { source }) } }
    const db = {
      rpc: async (fn: string) => (fn === "claim_control_action" ? { data: claimed, error: null } : { data: { ok: true, call_proposal: false }, error: null }),
      from: (table: string) => {
        const row = table === "pending_actions" ? claimed : null
        const q: Row = {
          insert: (values: Row) => (writes.push({ table, values }), { select: () => ({ single: async () => ({ data: { id: `${table}-new` }, error: null }) }) }),
          update: (values: Row) => (writes.push({ table, values }), q),
          maybeSingle: async () => ({ data: row, error: null }), single: async () => ({ data: row, error: null }),
          then: (done: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(done),
        }
        for (const m of ["select", "eq", "in", "is", "not", "order", "limit", "or"]) q[m] = () => q
        return q
      },
    } as unknown as SupabaseClient
    return { db, sources: () => writes.filter((w) => w.table === "leads" && "source" in w.values).map((w) => w.values.source) }
  }
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}) })
  it.each([["sms", ["sms"]], ["voice", ["voice"]], ["email", ["email"]], ["owner_agent", ["owner_agent"]], [undefined, []], ["import", []], ["anything_else", []], [{ a: 1 }, []]])("from %j records %j on the lead", async (source, recorded) => {
    const { db, sources } = database("create_lead", source)
    expect(await executeApproval(db, "pa-1", "shop-1", { userId: "owner-1" })).toMatchObject({ ok: true, status: "executed" })
    expect(sources()).toEqual(recorded)
  })
})
