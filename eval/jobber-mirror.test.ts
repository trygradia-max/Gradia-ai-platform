import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import { pushBookingToJobber, pushLeadToJobber } from "@/lib/jobber-push"

const vendor = vi.hoisted(() => ({
  token: vi.fn(), client: vi.fn(), request: vi.fn(),
}))
vi.mock("@/lib/jobber", () => ({
  getAccessTokenForShop: vendor.token,
  nameToClientInput: () => ({ firstName: "Ada" }),
  findOrCreateClient: vendor.client,
  createRequest: vendor.request,
  JobberError: class extends Error {},
}))

const input = {
  shopId: "a", appointmentId: "appt", customerId: "customer", customerName: "Ada",
  phone: null, service: "Detail", isoStartTime: "2026-12-23T18:00:00.000Z", carInfo: null,
}

function fixture(options: { appointmentShop?: string, customerShop?: string, sent?: boolean } = {}) {
  const rows: Record<string, Record<string, unknown>> = {
    shops: { id: "a", jobber_access_token_enc: "synthetic" },
    customers: { shop_id: options.customerShop ?? "a", id: "customer", jobber_client_id: null },
    appointments: { shop_id: options.appointmentShop ?? "a", id: "appt", jobber_request_id: options.sent ? "previous" : null },
  }
  const writes: { table: string, filters: Record<string, string>, patch: unknown }[] = []
  const supabase = {
    from(table: string) {
      const filters: Record<string, string> = {}
      const result = () => ({
        data: Object.entries(filters).every(([k,v]) => rows[table][k] === v) ? rows[table] : null,
        error: null,
      })
      return {
        select() { return this },
        update(patch: unknown) { writes.push({ table, filters, patch }); return this },
        eq(k: string, v: string) { filters[k] = v; return this },
        single: result, maybeSingle: result,
      }
    },
  } as unknown as SupabaseClient
  return { supabase, writes }
}

describe("Jobber post-approval handoff", () => {
  beforeEach(() => {
    vendor.token.mockReset().mockResolvedValue("synthetic")
    vendor.client.mockReset().mockResolvedValue({ id: "j-client", name: "Ada" })
    vendor.request.mockReset().mockResolvedValue({ id: "j-request" })
  })

  it.each([{ appointmentShop: "b" }, { sent: true }])("skips foreign or already linked appointments", async options => {
    const { supabase, writes } = fixture(options)
    await pushBookingToJobber({ ...input, supabase })
    expect(vendor.token).not.toHaveBeenCalled()
    expect(vendor.client).not.toHaveBeenCalled()
    expect(vendor.request).not.toHaveBeenCalled()
    expect(writes).toEqual([])
  })

  it("never creates an external client if a supplied customer belongs elsewhere", async () => {
    const { supabase, writes } = fixture({ customerShop: "b" })
    await pushLeadToJobber({ ...input, supabase })
    await pushBookingToJobber({ ...input, supabase })
    expect(vendor.client).not.toHaveBeenCalled()
    expect(vendor.request).not.toHaveBeenCalled()
    expect(writes).toEqual([])
  })

  it("uses a single access token for both operations and scopes both updates", async () => {
    const { supabase, writes } = fixture()
    await pushBookingToJobber({ ...input, supabase })
    expect(vendor.token).toHaveBeenCalledOnce()
    expect(vendor.client).toHaveBeenCalledOnce()
    expect(vendor.request).toHaveBeenCalledWith(expect.objectContaining({
      requestInput: expect.objectContaining({ clientId: "j-client" }),
    }))
    expect(writes).toEqual([
      { table: "customers", filters: { shop_id: "a", id: "customer" }, patch: { jobber_client_id: "j-client" } },
      { table: "appointments", filters: { shop_id: "a", id: "appt" }, patch: { jobber_request_id: "j-request" } },
    ])
  })
})
