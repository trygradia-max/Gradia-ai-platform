import type { SupabaseClient } from "@supabase/supabase-js"
import { describe, expect, it, vi } from "vitest"
import { findOrCreateCustomer } from "@/lib/customers"

function lookup(rows: { id: string; phone: string }[]) {
  const from = {
    select: () => from, eq: () => from, or: () => from,
    order: async () => ({ data: rows, error: null }),
    insert: vi.fn(), update: vi.fn(),
  }
  return { db: { from: () => from } as unknown as SupabaseClient, from }
}

const phone = "+15035550142"
describe("customer identity on a booking tied to a shop record", () => {
  it.each([
    { scenario: "the number no longer matches any customer", rows: [] },
    { scenario: "the number has been reassigned", rows: [{ id: "other", phone }] },
    { scenario: "two records share the number", rows: [{ id: "customer", phone }, { id: "other", phone }] },
  ])("makes no customer writes when $scenario", async ({ rows }) => {
    const { db, from } = lookup(rows)
    const result = await findOrCreateCustomer(db, "shop", { name: "Casey", phone }, "customer")
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/customer/i) })
    expect(from.insert).not.toHaveBeenCalled()
    expect(from.update).not.toHaveBeenCalled()
  })
  it("reuses an exact match without a new customer", async () => {
    const { db, from } = lookup([{ id: "customer", phone }])
    expect(await findOrCreateCustomer(db, "shop", { phone }, "customer"))
      .toMatchObject({ ok: true, created: false, customer: { id: "customer" } })
    expect(from.insert).not.toHaveBeenCalled()
    expect(from.update).not.toHaveBeenCalled()
  })
})
