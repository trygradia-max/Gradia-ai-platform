import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { clearDemoData } from "@/app/actions/demo-data"
import { executeApproval } from "@/lib/approvals"
import { INTEGRATION_WITH_SESSION, cleanup, ownerSessionClient, seedShop, serviceClient, stagePending, type Seeded } from "./_db"

/**
 * The seeded one-customer demo on real Postgres. Its quote names the lead proposal it came from,
 * so approving the lead and then the quote links the draft and the lead both ways. Both ways of
 * removing the demo (Settings → Clear demo data, and `seed-smoke --clean-only`) must still remove
 * that linked lead and draft with the rest of the demo, and leave real work, links included, alone.
 * Clear demo data runs as the owner's session (RLS). Every person and shop here is fictional.
 */
const h = vi.hoisted(() => ({ client: null as unknown, userId: "", shopId: "" }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/supabase/server", async (original) => ({
  ...(await original<typeof import("@/lib/supabase/server")>()),
  createClient: async () => h.client,
}))
vi.mock("@/lib/shop", async (original) => ({
  ...(await original<typeof import("@/lib/shop")>()),
  requireUser: async () => ({ id: h.userId }),
  requireShop: async () => ({ id: h.shopId }),
}))
vi.mock("@/lib/memory", async (original) => ({
  ...(await original<typeof import("@/lib/memory")>()),
  recordInteraction: vi.fn(async () => ({ ok: true as const, id: randomUUID(), embedded: false })),
}))

describe.skipIf(!INTEGRATION_WITH_SESSION)("the seeded demo's linked lead and draft, and both demo cleanups", () => {
  let db: SupabaseClient
  let owner: SupabaseClient
  let shop: Seeded
  /** Real work, not demo data: a lead and the draft linked to it. Both cleanups must keep them. */
  let kept: { leadId: string; quoteId: string; customerId: string; actions: string[] }

  const approve = (id: string) => executeApproval(owner, id, shop.shopId, { userId: shop.ownerId })
  const resultOf = async (id: string) =>
    (await db.from("pending_actions").select("result_id").eq("id", id).single()).data!.result_id as string
  /** This shop's rows in a table. A failed read fails the test: an error must never read as "none left". */
  const rows = async (table: string, columns = "id") => {
    const { data, error } = await db.from(table).select(columns).eq("shop_id", shop.shopId)
    expect(error, `${table}: ${error?.message}`).toBeNull()
    return (data ?? []) as unknown as Record<string, string | null>[]
  }
  const ids = async (table: string) => (await rows(table)).map((r) => r.id).sort()

  /** The demo seed itself, against this disposable stack only (it refuses a remote target). */
  function seed(...flags: string[]) {
    const run = spawnSync(process.execPath, ["scripts/seed-smoke.mjs", "--shop", shop.shopId, ...flags], {
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH,
        NEXT_PUBLIC_SUPABASE_URL: process.env.SUPABASE_TEST_URL,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,
      },
    })
    expect(run.status, run.stderr).toBe(0)
  }

  /** Seed the demo, then approve its lead and then its quote as the owner: the presenter's order. */
  async function approvedDemo() {
    // The presenter's zone is the shop's own setting (Settings -> Time zone); the seed never changes it.
    expect((await db.from("shops").update({ timezone: "America/Los_Angeles" }).eq("id", shop.shopId)).error).toBeNull()
    seed()
    const staged = (await db.from("pending_actions").select("id,action_type,payload").eq("shop_id", shop.shopId).eq("status", "pending").eq("payload->>smoke", "true")).data ?? []
    const lead = staged.find((a) => a.action_type === "create_lead")!
    const quote = staged.find((a) => a.action_type === "create_quote")!
    // The quote names the lead proposal it came from: the real causal reference, never a name match.
    expect(quote.payload).toMatchObject({ lead_action_id: lead.id })
    expect(quote.payload).not.toHaveProperty("lead_id")

    expect(await approve(lead.id)).toMatchObject({ ok: true, status: "executed", actionType: "create_lead" })
    const leadId = await resultOf(lead.id)
    const made = await approve(quote.id)
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true, status: "executed", actionType: "create_quote", leadLink: { status: "linked", leadId } })
    const quoteId = await resultOf(quote.id)
    expect((await db.from("quotes").select("lead_id,status,total_cents,sent_at").eq("id", quoteId).single()).data).toEqual({ lead_id: leadId, status: "draft", total_cents: 70_000, sent_at: null })
    expect((await db.from("leads").select("quote_id").eq("id", leadId).single()).data).toEqual({ quote_id: quoteId })
    // The demo is really there before it is removed, so "nothing left" below is not vacuous.
    expect(await ids("leads")).toContain(leadId)
    expect(await ids("quotes")).toContain(quoteId)
    expect((await ids("quotes")).length).toBeGreaterThan(2)
    expect((await ids("appointments")).length).toBeGreaterThan(0)
    expect((await rows("vehicles", "customer_id")).filter((v) => v.customer_id !== kept.customerId).length).toBeGreaterThan(0)
    expect((await rows("interactions", "customer_id")).filter((i) => i.customer_id !== kept.customerId).length).toBeGreaterThan(0)
    expect((await rows("services", "name")).length).toBeGreaterThan(1)
  }

  /** Nothing the demo or its approvals created is left; the real lead and its draft are, still linked. */
  async function expectOnlyRealWorkLeft() {
    expect(await ids("leads")).toEqual([kept.leadId])
    expect(await ids("quotes")).toEqual([kept.quoteId])
    expect(await ids("customers")).toEqual([kept.customerId])
    expect(await ids("pending_actions")).toEqual([...kept.actions].sort())
    expect(await ids("appointments")).toEqual([])
    expect((await rows("vehicles", "customer_id")).filter((v) => v.customer_id !== kept.customerId)).toEqual([])
    expect((await rows("interactions", "customer_id")).filter((i) => i.customer_id !== kept.customerId)).toEqual([])
    expect((await rows("services", "name")).map((s) => s.name)).toEqual(["Full Detail"])
    expect((await db.from("leads").select("quote_id").eq("id", kept.leadId).single()).data).toEqual({ quote_id: kept.quoteId })
    expect((await db.from("quotes").select("lead_id").eq("id", kept.quoteId).single()).data).toEqual({ lead_id: kept.leadId })
  }

  beforeAll(async () => {
    db = serviceClient()
    const password = randomUUID()
    shop = await seedShop(db, { password })
    owner = await ownerSessionClient(shop.email, password)
    expect((await db.from("shops").update({ plan: "active", voice_addon: true }).eq("id", shop.shopId)).error).toBeNull()
    Object.assign(h, { client: owner, userId: shop.ownerId, shopId: shop.shopId })

    const person = { customer_name: "Fictional Kept Customer", phone: "+1555" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0"), car_info: "2019 Honda Civic, blue" }
    const leadAction = await stagePending(db, shop.shopId, shop.ownerId, "create_lead", { ...person, pin_notes: "Asked for a written price.", status: "new" })
    expect(await approve(leadAction)).toMatchObject({ ok: true, status: "executed", actionType: "create_lead" })
    const leadId = await resultOf(leadAction)
    const quoteAction = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", { ...person, services: ["Full Detail"], notes: "Fictional request.", lead_id: leadId })
    expect(await approve(quoteAction)).toMatchObject({ ok: true, status: "executed", leadLink: { status: "linked", leadId } })
    const lead = (await db.from("leads").select("customer_id,quote_id").eq("id", leadId).single()).data!
    kept = { leadId, quoteId: lead.quote_id as string, customerId: lead.customer_id as string, actions: [leadAction, quoteAction] }
    expect(kept.quoteId).toBeTruthy()
  })
  afterAll(async () => {
    if (shop) await cleanup(db, shop)
  })

  it("Settings → Clear demo data removes the linked demo lead and draft with the rest of the demo, and keeps real work", async () => {
    await approvedDemo()
    const cleared = await clearDemoData()
    expect(cleared, JSON.stringify(cleared)).toMatchObject({ ok: true })
    await expectOnlyRealWorkLeft()
  })

  it("seed-smoke --clean-only does the same", async () => {
    await approvedDemo()
    seed("--clean-only")
    await expectOnlyRealWorkLeft()
  })
})
