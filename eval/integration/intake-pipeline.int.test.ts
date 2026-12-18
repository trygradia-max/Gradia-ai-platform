import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"
import { loadIntakePipeline } from "@/lib/data/intake-pipeline"
import { recordLeadIntake, type LeadIntakeInput } from "@/lib/lead-intake"

/** A linked inquiry becomes exactly one lead, with the customer's real vehicle. */
describe.skipIf(!INTEGRATION_WITH_SESSION)("linked intake into the pipeline", () => {
  const password = "Synthetic-Pipeline-1214!"
  let db: SupabaseClient, owner: SupabaseClient, manager: SupabaseClient, shop: Seeded, other: Seeded

  beforeAll(async () => {
    db = serviceClient()
    shop = await seedShop(db, { password })
    other = await seedShop(db, { password })
    owner = await ownerSessionClient(shop.email, password)
    manager = await ownerSessionClient(other.email, password)
    const invite = await owner.rpc("team_invite", { p_shop: shop.shopId, p_email: other.email, p_name: "Fictional manager", p_role: "manager", p_capabilities: ["crm.read"] })
    expect(invite.error).toBeNull()
    expect((await manager.rpc("team_accept_invite", { p_token: invite.data.token })).error).toBeNull()
  })
  afterAll(async () => {
    if (shop) await cleanup(db, shop)
    if (other) await cleanup(db, other)
  })

  async function linked(over: Partial<LeadIntakeInput> = {}) {
    const customer = await db.from("customers").insert({ shop_id: shop.shopId, name: "Fictional Returning", phone: `+1555${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}` }).select("id,name,phone,email,updated_at").single()
    expect(customer.error).toBeNull()
    const intake = await recordLeadIntake(db, {
      shopId: shop.shopId, channel: "website_form", provider: "public_website_form", providerEventId: randomUUID(),
      receivedAt: "2026-12-14T00:00:00Z", payload: { display_name: "J", vehicle_text: "2021 Tesla Model 3", service_text: "Coating" }, ...over,
    } as LeadIntakeInput)
    const c = customer.data!
    expect((await owner.rpc("link_intake_customer", { p_shop: shop.shopId, p_workflow: intake.workflowId, p_revision: 1, p_customer: c.id, p_snapshot: c, p_command: randomUUID() })).error).toBeNull()
    const file = { p_shop: shop.shopId, p_workflow: intake.workflowId, p_revision: 2, p_customer: c.id, p_lead: null as string | null, p_open_leads: [] as string[], p_command: randomUUID() }
    return { c, workflow: intake.workflowId, file }
  }
  const leads = async (customerId: string) => (await db.from("leads").select("id,vehicle_id,source,stage,phone,customer_name").eq("customer_id", customerId)).data!

  it("concurrent retries of one decision create one lead and one history entry", async () => {
    const { c, file, workflow } = await linked()
    const results = await Promise.all([owner.rpc("file_intake_lead", file), owner.rpc("file_intake_lead", file), owner.rpc("file_intake_lead", file)])
    expect(results.map((r) => r.data?.status).sort()).toEqual(["already_recorded", "already_recorded", "created"])
    expect(new Set(results.map((r) => r.data.lead_id)).size).toBe(1)
    expect(await leads(c.id)).toEqual([expect.objectContaining({ source: "website_form", stage: "new", phone: c.phone, customer_name: c.name })])
    const status = await loadIntakePipeline(owner, shop.shopId, workflow, 3)
    expect(status).toMatchObject({ ok: true, data: { can_file: false, lead: { id: results[0].data.lead_id, stage: "new", has_quote: false }, submitted_vehicle: "2021 Tesla Model 3" } })
  })

  it("competing decisions have one winner", async () => {
    const { c, file } = await linked()
    const results = await Promise.all([owner.rpc("file_intake_lead", file), owner.rpc("file_intake_lead", { ...file, p_command: randomUUID() })])
    expect(results.filter((r) => !r.error)).toHaveLength(1)
    expect(results.find((r) => r.error)?.error?.code).toBe("PT409")
    expect(await leads(c.id)).toHaveLength(1)
  })

  it("a lead that appears after review stops a duplicate, and can then be connected", async () => {
    const { c, file } = await linked()
    const existing = (await db.from("leads").insert({ shop_id: shop.shopId, customer_id: c.id, customer_name: "J", phone: c.phone, stage: "needs_quote" }).select("id").single()).data!
    expect((await owner.rpc("file_intake_lead", file)).error?.code).toBe("PT409")
    const connected = await owner.rpc("file_intake_lead", { ...file, p_lead: existing.id, p_open_leads: [existing.id], p_command: randomUUID() })
    expect(connected.data).toMatchObject({ status: "linked", lead_id: existing.id })
    expect(await leads(c.id)).toEqual([expect.objectContaining({ id: existing.id, stage: "needs_quote" })])
  })

  it("a text whose lead approval is waiting cannot be filed twice", async () => {
    const sid = `SM${randomUUID().replaceAll("-", "")}`
    const { c, file, workflow } = await linked({ channel: "sms", provider: "twilio", providerEventId: sid, payload: { phone: "+15555550100", message: "Quote please" } })
    const action = await db.from("pending_actions").insert({ shop_id: shop.shopId, action_type: "create_lead", requested_by: shop.ownerId, payload: { customer_name: "J", phone: c.phone, status: "new", source: "sms", twilio_message_sid: sid } }).select("id").single()
    expect(action.error).toBeNull()
    expect(await loadIntakePipeline(owner, shop.shopId, workflow, 2)).toMatchObject({ ok: true, data: { text_approval: { action_id: action.data!.id, status: "waiting" } } })
    expect((await owner.rpc("file_intake_lead", file)).error?.code).toBe("PT409")
    expect(await leads(c.id)).toHaveLength(0)
  })

  it("adds a missing vehicle once, and the lead names it", async () => {
    const { c, file, workflow } = await linked()
    const lead = (await owner.rpc("file_intake_lead", file)).data.lead_id
    const choices = await owner.rpc("intake_vehicle_choices", { p_shop: shop.shopId, p_workflow: workflow, p_revision: 3 })
    expect(choices.data.vehicles).toEqual([])
    const add = { p_shop: shop.shopId, p_workflow: workflow, p_revision: 3, p_customer: c.id, p_customer_updated_at: choices.data.customer_updated_at, p_vehicle: { year: 2021, make: "Tesla", model: "Model 3" }, p_command: randomUUID() }
    const results = await Promise.all([owner.rpc("add_intake_vehicle", add), owner.rpc("add_intake_vehicle", add)])
    expect(results.map((r) => r.data?.status).sort()).toEqual(["added", "already_recorded"])
    const vehicles = (await db.from("vehicles").select("id,make,model,year").eq("customer_id", c.id)).data!
    expect(vehicles).toEqual([{ id: results[0].data.vehicle_id, make: "Tesla", model: "Model 3", year: 2021 }])
    expect((await leads(c.id))[0]).toMatchObject({ id: lead, vehicle_id: vehicles[0].id })
    expect((await owner.rpc("add_intake_vehicle", { ...add, p_revision: 4, p_command: randomUUID() })).error?.message).toContain("already on file")
    const history = await owner.rpc("read_lead_intake_history", { p_shop: shop.shopId, p_workflow: workflow })
    expect(history.data).toMatchObject({ vehicle_id: vehicles[0].id, vehicle_status: "confirmed" })
    expect(history.data.items.map((i: { reason: string }) => i.reason)).toEqual(["identity_unresolved", "identity_confirmed", "lead_created", "vehicle_confirmed"])
  })

  it("only the owner decides; a CRM-read manager can see the status", async () => {
    const { c, file, workflow } = await linked()
    const add = { p_shop: shop.shopId, p_workflow: workflow, p_revision: 2, p_customer: c.id, p_customer_updated_at: c.updated_at, p_vehicle: { make: "Tesla" }, p_command: randomUUID() }
    for (const caller of [manager, anonClient(), db]) {
      expect((await caller.rpc("file_intake_lead", file)).error).not.toBeNull()
      expect((await caller.rpc("add_intake_vehicle", add)).error).not.toBeNull()
    }
    expect(await loadIntakePipeline(manager, shop.shopId, workflow, 2)).toMatchObject({ ok: true, data: { can_file: false, lead: null } })
    expect((await loadIntakePipeline(anonClient(), shop.shopId, workflow, 2)).ok).toBe(false)
    expect((await owner.rpc("file_intake_lead", { ...file, p_shop: other.shopId })).error?.code).toBe("42501")
    expect(await leads(c.id)).toEqual([])
    for (const table of ["interactions", "customer_channel_permissions"]) expect((await db.from(table).select("id").eq("customer_id", c.id)).data).toEqual([])
  })
})
