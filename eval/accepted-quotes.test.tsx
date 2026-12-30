import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ db: null as unknown }))
vi.mock("server-only", () => ({}))
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mocks.db }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-a", name: "Shop A" }) }))
vi.mock("@/app/actions/channel-readiness", () => ({ getChannelReadiness: async () => ({ ok: false }) }))
vi.mock("@/lib/data/activity", () => ({ readActivityFeed: async () => ({ items: [], incomplete: false }) }))
vi.mock("@/lib/data/operations-queue", () => ({ loadOperationsQueueForCurrentShop: async () => ({ status: "ready", items: [], hasMore: false }) }))

import { AttentionPanel } from "@/components/gradia/home/attention-panel"
import { AgentPanel } from "@/components/gradia/home/side-panels"
import { loadOperatingHome } from "@/lib/data/operating-home"

/**
 * A customer said yes to a quote and no time was set (the time is optional). Home is
 * where the owner learns it, with one way to book it. Anything already booked, waiting
 * as a card or settled by hand stays out, and an unread part is never "nothing waiting".
 */

const NOW = new Date("2026-12-14T20:00:00Z")
type Row = Record<string, unknown>
const accepted = (id: string, over: Row = {}) => ({ id, shop_id: "shop-a", status: "accepted", lead_id: null, total_cents: 70000, is_range: false, line_items: [{ name: "Full detail" }], responded_at: "2026-12-14T18:00:00Z", customers: { name: "Dana Reyes" }, ...over })

function database(over: Record<string, Row[]>, fail?: { table: string; column?: string }) {
  const tables: Record<string, Row[]> = { shops: [{ id: "shop-a", timezone: "America/Los_Angeles", settings: {}, plan: "active", voice_addon: false, voice_live: false, simulation_mode: false }], ...over }
  const at = (row: Row, c: string) => { const [head, key] = c.split("->>"); return key ? (row[head] as Row | undefined)?.[key] : row[c] }
  mocks.db = {
    from(table: string) {
      const filters: ((row: Row) => boolean)[] = []
      let columns = ""
      const result = () => fail?.table === table && (!fail.column || columns.includes(fail.column))
        ? { data: null, error: { message: "offline" }, count: null }
        : { data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null, count: 0 }
      const q: Row = {
        select: (c: string) => ((columns = c), q), order: () => q, limit: () => q, not: () => q,
        eq: (c: string, v: unknown) => (filters.push((r) => at(r, c) === v), q),
        in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(at(r, c))), q),
        is: (c: string) => (filters.push((r) => (at(r, c) ?? null) === null), q),
        gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), q),
        lt: (c: string, v: string) => (filters.push((r) => String(r[c]) < v), q),
        maybeSingle: async () => { const r = result(); return { data: r.data?.[0] ?? null, error: r.error } },
        then: (done: (v: unknown) => unknown) => Promise.resolve(result()).then(done),
      }
      return q
    },
  }
}
const home = async () => loadOperatingHome(NOW)
const keys = async () => { const { attention } = await home(); return attention.status === "ready" ? attention.items.map((i) => i.key) : attention.status }

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}) })

describe("an accepted quote with no booking", () => {
  it("is on Home with who, how much, what for, and one way to book it", async () => {
    database({ quotes: [accepted("q-1")] })
    const { attention } = await home()
    expect(attention).toMatchObject({ status: "ready", accepted: 1, approvals: 0, items: [{ kind: "accepted", title: "Quote accepted, not booked yet", detail: "Dana Reyes · $700 · Full detail", href: "/customers/bookings/new?quote=q-1", observedAt: "2026-12-14T18:00:00Z" }] })
    const html = renderToStaticMarkup(createElement(AttentionPanel, { view: attention }))
    expect(html).toContain("Agree on a time with them, then book it.")
    expect(html).toContain('href="/customers/bookings/new?quote=q-1"')
    expect(html).not.toMatch(/<button|<form/)
    expect(renderToStaticMarkup(createElement(AgentPanel, { home: await home() }))).toContain("1 accepted quote")
  })
  it("leaves once it is being booked, is booked, or the owner settled the lead", async () => {
    const quotes = [accepted("q-1"), accepted("q-2", { lead_id: "lead-2" })]
    const card = (payload: Row, over: Row = {}) => ({ shop_id: "shop-a", action_type: "book_appointment", status: "pending", payload, ...over })
    const lead = (stage: string) => [{ id: "lead-2", shop_id: "shop-a", stage }]
    database({ quotes, leads: lead("quote_sent") })
    expect(await keys()).toEqual(["quote:q-1", "quote:q-2"])
    for (const [tables, left] of [
      [{ pending_actions: [card({ quote_id: "q-1" })] }, ["quote:q-2"]],
      [{ pending_actions: [card({ lead_id: "lead-2" })] }, ["quote:q-1"]],
      [{ appointments: [{ shop_id: "shop-a", quote_id: "q-1", lead_id: null }] }, ["quote:q-2"]],
      [{ appointments: [{ shop_id: "shop-a", quote_id: null, lead_id: "lead-2" }] }, ["quote:q-1"]],
      [{ leads: lead("booked") }, ["quote:q-1"]],
      [{ leads: lead("lost") }, ["quote:q-1"]],
      // A dismissed card books nothing, so the yes still needs an answer.
      [{ pending_actions: [card({ quote_id: "q-1" }, { status: "rejected" })] }, ["quote:q-1", "quote:q-2"]],
    ] as const) {
      database({ quotes, leads: lead("quote_sent"), ...(tables as unknown as Record<string, Row[]>) })
      expect(await keys()).toEqual(left)
    }
  })
  it("another shop's, an older or an unanswered one is not listed", async () => {
    database({ quotes: [accepted("a", { shop_id: "shop-b" }), accepted("b", { responded_at: "2026-10-01T00:00:00Z" }), accepted("c", { status: "sent" }), accepted("d", { status: "booked" })] })
    expect(await keys()).toEqual([])
  })
})

describe("a part that could not be read", () => {
  it.each([[{ table: "quotes", column: "responded_at" }], [{ table: "pending_actions", column: "payload" }], [{ table: "appointments", column: "lead_id, quote_id" }], [{ table: "leads" }]])("%j: says so and never shows an all-clear", async (fail) => {
    database({ quotes: [accepted("q-1", { lead_id: "lead-1" })] }, fail)
    const { attention } = await home()
    expect(attention).toMatchObject({ status: "ready", accepted: null, items: [] })
    const html = renderToStaticMarkup(createElement(AttentionPanel, { view: attention }))
    expect(html).toContain("Accepted quotes could not be checked.")
    expect(html).toContain('href="/customers?tab=quotes"')
    expect(html).not.toContain("Nothing is waiting")
  })
  it("with everything read and nothing accepted, the empty state stands", async () => {
    database({})
    const html = renderToStaticMarkup(createElement(AttentionPanel, { view: (await home()).attention }))
    expect(html).toContain("Nothing is waiting in this view.")
    expect(html).not.toContain("could not be checked")
  })
})
