import { readFileSync } from "node:fs"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * "Clear demo data" and the demo's own website inquiry.
 *
 * A demo can send one real inquiry through the shop's public form. The tables that
 * hold it deny deletes to every role, so the reset has to go through one owner-only
 * database function. These tests lock how the action uses it; the function itself is
 * proven on a real database in `eval/integration/demo-inquiry-reset.int.test.ts`.
 */
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

const SHOP = "11111111-1111-4111-8111-111111111111"
vi.mock("@/lib/shop", () => ({
  requireUser: async () => ({ id: "user" }),
  requireShop: async () => ({ id: SHOP }),
}))

type Call = { op: string; table?: string; args: unknown[] }
let calls: Call[] = []
let rpcResult: { data: unknown; error: { message: string } | null } = { data: { removed: 2, kept: 1 }, error: null }
let leadLookup: { data: unknown; error: { message: string } | null } = { data: [{ id: "lead-1" }], error: null }
let customerLookup: { data: unknown; error: { message: string } | null } = { data: [{ id: "cust-1" }], error: null }

/** Every query builder method records itself and returns the same thenable. */
function builder(table: string) {
  const record: Call[] = []
  let mode: "select" | "delete" = "select"
  const proxy: unknown = new Proxy(
    {},
    {
      get(_t, prop: string) {
        if (prop === "then") {
          return (resolve: (v: unknown) => void) => {
            calls.push(...record, { op: mode === "delete" ? "run-delete" : "run-select", table, args: [] })
            if (mode === "delete") return resolve({ count: 1, error: null })
            if (table === "customers") return resolve(customerLookup)
            if (table === "leads") return resolve(leadLookup)
            return resolve({ data: [], error: null })
          }
        }
        return (...args: unknown[]) => {
          if (prop === "delete") mode = "delete"
          record.push({ op: prop, table, args })
          return proxy
        }
      },
    },
  )
  return proxy
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => builder(table),
    rpc: async (fn: string, args: unknown) => {
      calls.push({ op: "rpc", args: [fn, args] })
      return rpcResult
    },
  }),
}))

import { clearDemoData } from "@/app/actions/demo-data"

beforeEach(() => {
  calls = []
  rpcResult = { data: { removed: 2, kept: 1 }, error: null }
  leadLookup = { data: [{ id: "lead-1" }], error: null }
  customerLookup = { data: [{ id: "cust-1" }], error: null }
})

const deletedTables = () => calls.filter((c) => c.op === "run-delete").map((c) => c.table)

describe("clearDemoData and the demo website inquiry", () => {
  it("takes no input: the shop is the session's shop, never a caller's", () => {
    expect(clearDemoData.length).toBe(0)
  })

  it("asks the owner-only function for this shop once, after every table delete", async () => {
    const result = await clearDemoData()
    const rpcs = calls.filter((c) => c.op === "rpc")
    expect(rpcs).toEqual([{ op: "rpc", args: ["clear_demo_website_inquiries", { p_shop: SHOP }], table: undefined }])
    const lastDelete = calls.map((c, i) => (c.op === "run-delete" ? i : -1)).reduce((a, b) => Math.max(a, b))
    expect(calls.findIndex((c) => c.op === "rpc")).toBeGreaterThan(lastDelete)
    expect(result).toEqual({ ok: true, deleted: expect.objectContaining({ website_inquiries: 2 }), keptInquiries: 1 })
  })

  it("also removes approval cards that name a demo lead or a demo customer", async () => {
    await clearDemoData()
    const cardFilters = calls.filter((c) => c.table === "pending_actions" && c.op === "in").map((c) => c.args[0])
    expect(cardFilters).toEqual(expect.arrayContaining(["payload->>lead_id", "payload->>customer_id"]))
    // Both lookups the cards depend on are scoped to the session shop.
    for (const table of ["customers", "leads"]) {
      expect(calls.some((c) => c.table === table && c.op === "eq" && c.args[0] === "shop_id" && c.args[1] === SHOP)).toBe(true)
    }
  })

  it("a website-inquiry failure never undoes the rest and says so", async () => {
    rpcResult = { data: null, error: { message: "boom: internal detail" } }
    const result = await clearDemoData()
    expect(deletedTables()).toContain("customers")
    expect(result).toMatchObject({ ok: true, keptInquiries: 0, inquiriesUnchecked: true })
    expect(JSON.stringify(result)).not.toContain("internal detail")
  })

  it("an unreadable answer is treated as unchecked, not as zero removed", async () => {
    rpcResult = { data: { removed: "2" }, error: null }
    expect(await clearDemoData()).toMatchObject({ ok: true, inquiriesUnchecked: true })
  })

  it("removes nothing, and never reaches the function, when demo rows cannot be identified", async () => {
    leadLookup = { data: null, error: { message: "x" } }
    expect(await clearDemoData()).toEqual({ ok: false, error: "Demo rows could not be identified. Nothing was removed." })
    expect(deletedTables()).toEqual([])
    expect(calls.some((c) => c.op === "rpc")).toBe(false)
  })
})

describe("the database function's contract (source)", () => {
  const sql = readFileSync("supabase/migrations/20261220120000_demo_website_inquiry_reset.sql", "utf8")

  it("is owner-only and granted to no other role", () => {
    expect(sql).toContain("PERFORM public.public_intake_test_owner(p_shop)")
    // The owner check comes before anything is locked or read.
    expect(sql.indexOf("public_intake_test_owner(p_shop)")).toBeLessThan(sql.indexOf("FOR UPDATE"))
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.clear_demo_website_inquiries(uuid) FROM PUBLIC,anon,service_role")
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.clear_demo_website_inquiries(uuid) TO authenticated")
    expect(sql).not.toMatch(/GRANT[^;]*(anon|service_role|PUBLIC)/)
    expect(sql).toContain("SECURITY DEFINER SET search_path=''")
  })

  it("matches only reserved fictional contacts, and only on the public website form", () => {
    expect(sql).toContain("~ '^1?555000[0-9]{4}$'")
    expect(sql).toContain("~ '@example\\.com$'")
    expect(sql).toContain("w.channel='website_form' AND w.provider='public_website_form'")
    // Gradia's own registered test keeps its own removal path.
    expect(sql).toContain("NOT public.intake_is_form_test(p_shop,w.id)")
  })

  it("keeps an inquiry that hangs off a real customer or a real lead, and creates nothing", () => {
    expect(sql).toContain("customer_is_demo")
    expect(sql).toContain("lead_is_demo")
    // A nullable lead source makes a negated lookup unsafe under SQL's
    // three-valued logic. Require affirmative evidence in this shop.
    expect(sql).toMatch(/w\.lead_id IS NULL OR EXISTS\(\s*SELECT 1 FROM public\.leads l WHERE l\.shop_id=p_shop AND l\.id=w\.lead_id\s+AND \(l\.source='demo'/)
    expect(sql).toContain("m.customer_is_demo AND m.lead_is_demo")
    expect(sql).not.toMatch(/INSERT\s+INTO/i)
    expect(sql).not.toMatch(/UPDATE\s+public\./i)
  })
})
