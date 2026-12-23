import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

import { MCP_CAPABILITIES, type McpCapability } from "@/lib/mcp/capabilities"
import { generateMcpToken } from "@/lib/mcp/auth"
import { INTEGRATION, cleanup, seedShop, serviceClient, type Seeded } from "./_db"

/**
 * An outside assistant connects with a shop's key through the real route, using the
 * standard client every assistant speaks. No model runs and nothing leaves the machine.
 */
vi.mock("server-only", () => ({}))
vi.mock("@/lib/supabase/service", async () => ({ createServiceClient: (await import("./_db")).serviceClient }))
import { DELETE, GET, POST } from "@/app/api/mcp/route"

describe.skipIf(!INTEGRATION)("the owner's own assistant", () => {
  let db: SupabaseClient, shop: Seeded, other: Seeded, customer: string, foreignCustomer: string
  const phone = "+15035557788"

  async function connect(capabilities: readonly McpCapability[]) {
    const { plaintext, hash } = generateMcpToken()
    expect((await db.from("mcp_tokens").insert({ shop_id: shop.shopId, name: "Synthetic assistant", token_hash: hash, capabilities: [...capabilities] })).error).toBeNull()
    const client = new Client({ name: "synthetic-assistant", version: "1.0.0" })
    await client.connect(new StreamableHTTPClientTransport(new URL("https://app.example.test/api/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${plaintext}` } },
      fetch: async (url, init) => {
        const request = new Request(url, init as RequestInit)
        return request.method === "POST" ? POST(request) : request.method === "DELETE" ? DELETE(request) : GET(request)
      },
    }))
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args })
      const text = (result.content as { text: string }[])[0].text
      return { denied: result.isError === true, text, data: result.isError ? null : JSON.parse(text) }
    }
    return { client, call }
  }

  beforeAll(async () => {
    db = serviceClient()
    shop = await seedShop(db); other = await seedShop(db)
    const add = async (table: string, row: Record<string, unknown>) => {
      const result = await db.from(table).insert(row).select("id").single()
      expect(result.error, table).toBeNull()
      return result.data!.id as string
    }
    customer = await add("customers", { shop_id: shop.shopId, name: "Ada Fictional", phone })
    foreignCustomer = await add("customers", { shop_id: other.shopId, name: "Foreign Fictional", phone: "+15035557799" })
    await add("vehicles", { shop_id: shop.shopId, customer_id: customer, make: "Tesla", model: "Model Y", year: 2022 })
    await add("interactions", { shop_id: shop.shopId, customer_id: customer, channel: "sms", role: "customer", content: "Do you do ceramic on black cars?", occurred_at: "2025-11-02T18:00:00Z" })
    await add("leads", { shop_id: shop.shopId, customer_id: customer, customer_name: "Ada Fictional", phone, status: "new" })
    for (const [service_name, cents] of [["Ceramic coating", 120000], ["Full Detail", 25000], ["Full Detail", null]] as const) {
      await add("appointments", { shop_id: shop.shopId, customer_id: customer, scheduled_at: "2026-12-15T18:00:00Z", service_name, quoted_amount_cents: cents, status: "completed" })
    }
    await add("appointments", { shop_id: other.shopId, customer_id: foreignCustomer, scheduled_at: "2026-12-15T18:00:00Z", service_name: "Foreign job", quoted_amount_cents: 999900, status: "completed" })
  })
  afterAll(async () => { for (const s of [shop, other]) if (s) await cleanup(db, s) })

  it("answers what made the most money, from this shop's jobs only", async () => {
    const { client, call } = await connect(MCP_CAPABILITIES)
    expect(client.getInstructions()).toContain("ready for your approval")
    const { data } = await call("job_results", { from: "2026-12-14T00:00:00Z", to: "2026-12-21T00:00:00Z" })
    expect(data).toMatchObject({ jobs: 3, total_value_cents: 145000, jobs_without_a_price: 1 })
    expect(data.by_service[0]).toMatchObject({ service: "Ceramic coating", value_cents: 120000, share_percent: 83 })
    expect(JSON.stringify(data)).not.toContain("Foreign")
  })

  it("knows a customer from last year and never opens another shop's file", async () => {
    const { call } = await connect(MCP_CAPABILITIES)
    expect((await call("find_person", { query: "Ada" })).text).toContain(customer)
    const file = (await call("customer_file", { customer_id: customer })).data
    expect(file).toMatchObject({ found: true, vehicles: [{ make: "Tesla" }] })
    expect(file.newest_messages_first[0]).toMatchObject({ content: "Do you do ceramic on black cars?" })
    expect((await call("customer_file", { customer_id: foreignCustomer })).data).toEqual({ found: false })
    for (const view of ["newest", "hottest", "cold"]) expect((await call("list_leads", { view })).denied).toBe(false)
  })

  it("prepares a text that waits for the owner, then sees it in the brief", async () => {
    const { call } = await connect(MCP_CAPABILITIES)
    const command = randomUUID()
    expect((await call("propose_sms", { command_id: command, customer_id: customer, customer_name: "Ada Fictional", to_phone: phone, body: "Hi Ada, still thinking about ceramic?", reason: "Asked about ceramic" })).denied).toBe(false)
    expect((await db.from("pending_actions").select("status").eq("id", command).single()).data).toEqual({ status: "pending" })
    const brief = (await call("daily_brief")).data
    expect(brief.waiting_for_approval).toEqual([expect.objectContaining({ id: command, type: "send_sms", for: "Ada Fictional", why: "Asked about ceramic" })])
  })

  it("a key opens only what the owner granted, and a revoked key opens nothing", async () => {
    const { call } = await connect(["job_results"])
    expect((await call("job_results", { from: "2026-12-14T00:00:00Z", to: "2026-12-21T00:00:00Z" })).denied).toBe(false)
    for (const [name, args] of [["daily_brief", {}], ["find_person", { query: "Ada" }], ["customer_file", { customer_id: customer }], ["list_leads", {}]] as const) expect((await call(name, args)).denied, name).toBe(true)
    expect((await db.from("mcp_tokens").update({ revoked_at: new Date().toISOString() }).eq("shop_id", shop.shopId)).error).toBeNull()
    await expect(call("job_results", { from: "2026-12-14T00:00:00Z", to: "2026-12-21T00:00:00Z" })).rejects.toThrow()
  })
})
