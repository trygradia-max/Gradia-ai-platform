import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { SupabaseClient } from "@supabase/supabase-js"

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  inquiry: { data: null, error: null } as { data: unknown; error: { code: string } | null },
  record: { ok: false } as { ok: boolean; data?: unknown },
  booking: { kind: "none" } as Record<string, unknown>,
}))
vi.mock("server-only", () => ({}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => ({}), unstable_rethrow: () => {} }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mocks.db }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-1" }) }))
vi.mock("@/lib/pipeline", async (original) => ({ ...(await original<object>()), moveLeadToStage: vi.fn(async () => true) }))
vi.mock("@/lib/customers", async (original) => ({ ...(await original<object>()), findOrCreateCustomer: vi.fn(async () => ({ ok: true, customer: { id: "cust-1" } })) }))
vi.mock("@/lib/vehicles", async (original) => ({ ...(await original<object>()), upsertCustomerVehicle: vi.fn(async () => null), vehiclesByCustomerIds: vi.fn(async () => new Map()) }))
vi.mock("@/lib/crm-provider", () => ({ pushBookingToCrm: vi.fn(), pushLeadToCrm: vi.fn() }))
vi.mock("@/lib/data/lead-booking", () => ({ readLeadBookingState: async () => mocks.booking }))
vi.mock("@/lib/data/lead-qualification", () => ({ loadLeadQualification: async () => mocks.record }))

import { getLeadDetail } from "@/app/actions/pipeline"
import { LeadHistoryBlock, LeadRequestBlock, LeadSourceMark } from "@/components/gradia/pipeline-board"
import { executeApproval } from "@/lib/approvals"
import { leadSourceLabel, namesItsSource } from "@/lib/lead-source"
import { STRINGS } from "@/lib/strings"

/**
 * A website or Facebook lead showed a phone icon, the list printed "website_form", an
 * approved text lead lost its source, and the panel never showed what the person asked
 * for. A source is named from what was recorded, and nothing recorded claims nothing.
 */

type Row = Record<string, unknown>
const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node)

describe("a lead's source", () => {
  it("doesn't call a lead from the shop's other software a website form", () => {
    const detail = (request: string) => ({ request, source: "website_form", inquiry: { status: "none" as const }, booking: { kind: "none" } as never })
    const other = html(createElement(LeadRequestBlock, { detail: detail("Requested service: Ceramic coating\nCame from OrbisX") }))
    expect(other).toContain("Came from OrbisX")
    expect(other).not.toContain("Website form")
    expect(html(createElement(LeadRequestBlock, { detail: detail("Requested service: Ceramic coating") }))).toContain("Came from: Website form")
    expect(namesItsSource("Came from work, need a wash\nThanks")).toBe(false)
    expect(namesItsSource(null)).toBe(false)
  })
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
    mocks.db = { from: () => q, rpc: async (fn: string, args: Row) => (fn === "lead_inquiry" && args.p_shop === "shop-1" && args.p_lead === "lead-1" ? mocks.inquiry : { data: null, error: { code: "wrong call" } }) }
    return (await getLeadDetail("lead-1"))!
  }
  const FLOW = "44444444-4444-4444-8444-444444444444"
  const panel = async (row: Row = lead()) => html(createElement(LeadRequestBlock, { detail: await open(row) }))
  beforeEach(() => {
    mocks.inquiry = { data: null, error: null }
    mocks.record = { ok: false }
    mocks.booking = { kind: "none" }
    vi.spyOn(console, "error").mockImplementation(() => {})
  })
  it("leads back to the inquiry and says what is still unknown", async () => {
    mocks.inquiry = { data: { workflow_id: FLOW, channel: "website_form", last_received_at: "2026-12-14T18:00:00Z" }, error: null }
    const read = (review_state: string, missing: string[]) => (mocks.record = { ok: true, data: { review_state, missing } })
    read("not_started", ["vehicle", "service", "timing"])
    let out = await panel()
    expect(out).toContain(`href="/intake/${FLOW}?shop=shop-1"`)
    expect(out).toContain("Nobody has gone over the details yet.")
    read("in_progress", ["vehicle", "vehicle_condition", "open_questions"])
    out = await panel()
    expect(out).toContain("Still to find out: Vehicle, Vehicle condition, Open questions")
    read("reviewed", [])
    expect(await panel()).not.toMatch(/Still to find out|Nobody has/)
    mocks.record = { ok: false }
    expect(await panel()).toContain("What is still unknown could not be checked.")
    // A booked job asks for nothing more, and the inquiry stays one click away.
    mocks.booking = { kind: "booked", appointmentId: "job-1", scheduledAt: "2026-12-20T18:00:00Z" }
    read("in_progress", ["timing"])
    out = await panel()
    expect(out).not.toContain("Still to find out")
    expect(out).toContain("Open their inquiry")
  })
  it("a lead added by hand has no inquiry, and a failed read says so", async () => {
    expect(await panel(lead({ source: "manual" }))).not.toMatch(/Open their inquiry|could not be read/)
    for (const inquiry of [{ data: null, error: { code: "42501" } }, { data: { workflow_id: "not-an-id" }, error: null }]) {
      mocks.inquiry = inquiry
      const out = await panel(lead({ pin_notes: null, source: null }))
      expect(out).toContain("Their original inquiry could not be read just now.")
      expect(out).not.toContain("/intake/")
    }
  })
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

describe("the history in the lead's panel", () => {
  const H = STRINGS.pages.customers.leadHistory
  async function history(answer: { data: unknown; error: unknown }) {
    const rows: Record<string, Row> = {
      leads: { id: "lead-1", shop_id: "shop-1", customer_id: "cust-1", customer_name: "Dana Reyes", phone: "+15035550142", car_info: null, next_action_at: "2026-12-15T01:00:00Z" },
      shops: { timezone: "Pacific/Honolulu" },
    }
    mocks.db = {
      rpc: async () => ({ data: null, error: null }),
      from: (table: string) => {
        const q: Row = { maybeSingle: async () => ({ data: rows[table] ?? null, error: null }), then: (done: (v: unknown) => unknown) => Promise.resolve(answer).then(done) }
        for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q
        return q
      },
    }
    return html(createElement(LeadHistoryBlock, { detail: (await getLeadDetail("lead-1"))! })).replace(/\s/g, " ")
  }
  const row = (channel: string) => ({ id: channel, channel, content: `said by ${channel}`, occurred_at: "2026-12-14T20:30:00Z" })

  it("names each channel in words and tells every time on the shop's clock", async () => {
    const shown = await history({ data: [row("sms"), row("voice"), row("note"), row("carrier_pigeon")], error: null })
    for (const label of ["Text · ", "Call · ", "Note · ", "Update · "]) expect(shown).toContain(label)
    expect(shown).not.toMatch(/sms ·|voice ·|carrier_pigeon ·/)
    expect(shown.match(/Mon, Dec 14, 10:30 AM HST/g)).toHaveLength(4)
    expect(shown).toContain("Next step due Mon, Dec 14, 3:00 PM HST")
  })
  it("a history that could not be read is not shown as an empty one", async () => {
    const failed = await history({ data: null, error: { message: "down" } })
    expect(failed).toContain(H.unreadable)
    expect(failed).not.toContain(H.empty)
    expect(await history({ data: [], error: null })).toContain(H.empty)
  })
})
