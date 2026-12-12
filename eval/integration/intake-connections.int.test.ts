import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"

/** Removable website tests, and Meta page evidence through to one owner-accepted lead. */
describe.skipIf(!INTEGRATION_WITH_SESSION)("intake connection evidence", () => {
  const origin = "https://fictional-shop.example.test", password = "Synthetic-Connect-1211!"
  let db: SupabaseClient, owner: SupabaseClient, otherOwner: SupabaseClient, shop: Seeded, other: Seeded, form: string
  beforeAll(async () => {
    db = serviceClient(); shop = await seedShop(db, { password }); other = await seedShop(db, { password })
    owner = await ownerSessionClient(shop.email, password); otherOwner = await ownerSessionClient(other.email, password)
    form = randomUUID()
    expect((await owner.rpc("configure_public_intake_form", { p_shop: shop.shopId, p_form: form, p_origin: origin, p_enabled: true, p_revision: 0 })).error).toBeNull()
  })
  afterAll(async () => { if (shop) await cleanup(db, shop); if (other) await cleanup(db, other) })
  const submit = (id: string, email: string) => db.rpc("submit_public_intake_form", { p_form: form, p_origin: origin, p_submission: id, p_payload: { email, display_name: "Gradia test inquiry (synthetic)" } })
  const start = (client: SupabaseClient, id: string) => client.rpc("start_public_intake_test", { p_shop: shop.shopId, p_form: form, p_test: id })
  const test = (client: SupabaseClient, fn: string, id: string) => client.rpc(fn, { p_shop: shop.shopId, p_test: id })
  const review = async (event: string) => {
    const e = await db.from("lead_intake_envelopes").select("workflow_id").eq("provider_event_id", event).single()
    return (await db.from("lead_workflows").select("id,revision,state").eq("id", e.data!.workflow_id).single()).data!
  }
  const accept = (client: SupabaseClient, w: { id: string; revision: number }, command = randomUUID()) =>
    client.rpc("accept_public_intake_lead", { p_shop: shop.shopId, p_workflow: w.id, p_revision: w.revision, p_command: command })

  it("only the live owner can start, read, confirm or remove a test", async () => {
    const id = randomUUID()
    for (const client of [db, anonClient(), otherOwner]) {
      expect((await start(client, id)).error?.code).toBe("42501")
      for (const fn of ["confirm_public_intake_test", "remove_public_intake_test"]) expect((await test(client, fn, id)).error?.code).toBe("42501")
      expect((await client.rpc("public_intake_form_evidence", { p_shop: shop.shopId })).error?.code).toBe("42501")
    }
    for (const client of [db, anonClient(), owner]) expect((await client.from("public_intake_form_tests").select("id")).error).not.toBeNull()
  })
  it("removes exactly its registered test and can never touch or copy a real inquiry", async () => {
    const real = randomUUID(), id = randomUUID()
    expect((await submit(real, "visitor@example.test")).error).toBeNull()
    expect((await start(owner, real)).error?.code).toBe("PT409")
    expect((await test(owner, "remove_public_intake_test", real)).error?.code).toBe("42501")
    const race = await Promise.all([start(owner, id), start(owner, randomUUID())])
    expect(race.filter((r) => !r.error)).toHaveLength(1)
    const open = race.find((r) => !r.error)!.data.id as string
    expect((await test(owner, "confirm_public_intake_test", open)).data).toEqual({ passed: false })
    expect((await submit(open, "gradia-intake-test@example.com")).error).toBeNull()
    expect((await test(owner, "confirm_public_intake_test", open)).data).toMatchObject({ passed: true })
    const refused = await accept(owner, await review(`${form}:${open}`))
    expect(refused.error?.code).toBe("42501")
    for (const table of ["customers", "leads", "customer_channel_permissions", "pending_actions", "interactions"]) {
      expect((await db.from(table).select("id").eq("shop_id", shop.shopId)).data).toEqual([])
    }
    expect((await test(owner, "remove_public_intake_test", open)).data).toEqual({ removed: 1 })
    expect((await test(owner, "remove_public_intake_test", open)).data).toEqual({ removed: 0 })
    expect((await db.from("lead_intake_envelopes").select("provider_event_id").eq("shop_id", shop.shopId)).data).toEqual([{ provider_event_id: `${form}:${real}` }])
  })
  it("a Meta lead becomes a customer only after its details arrive and the owner accepts", async () => {
    const pageId = `page${Date.now()}`, lead = `lead${Date.now()}`
    expect((await db.from("meta_lead_page_bindings").insert({ page_id: pageId, shop_id: shop.shopId, page_name: "Fixture", connected_by: shop.ownerId })).error).toBeNull()
    expect((await db.from("meta_lead_page_bindings").update({ page_token_enc: "fixture", subscription_verified_at: new Date().toISOString() }).eq("page_id", pageId)).error).toBeNull()
    expect((await db.from("meta_lead_page_bindings").update({ shop_id: other.shopId }).eq("page_id", pageId)).error?.code).toBe("42501")
    for (const client of [owner, anonClient()]) expect((await client.from("meta_lead_page_bindings").select("page_token_enc")).error?.code).toBe("42501")
    const record = (event: string, at: string, extra: Record<string, string> = {}) => db.rpc("record_lead_intake", {
      p_shop: shop.shopId, p_channel: "meta", p_provider: "meta_lead_ads", p_event_id: event, p_received_at: at, p_evidence_ref: null, p_thread_key: lead,
      p_payload: { page_id: pageId, form_id: "f1", leadgen_id: lead, created_time: "1710000001", ...extra },
    })
    expect((await record(lead, "2026-12-11T10:00:00.000Z")).error).toBeNull()
    expect((await accept(owner, await review(lead))).error?.code).toBe("22023")
    expect((await record(`${lead}:details`, "2026-12-11T10:00:00.001Z", { display_name: "Fictional Lead", phone: "+15555550177" })).error).toBeNull()
    const current = await review(lead)
    expect(current).toEqual(await review(`${lead}:details`))
    for (const client of [db, anonClient(), otherOwner]) expect((await accept(client, current)).error?.code).toBe("42501")
    const command = randomUUID(), accepted = await accept(owner, current, command)
    expect(accepted.data).toMatchObject({ status: "created" })
    expect((await accept(owner, current, command)).data).toMatchObject({ status: "already_recorded", lead_id: accepted.data.lead_id })
    expect((await db.from("leads").select("source,customer_name,phone").eq("id", accepted.data.lead_id).single()).data).toEqual({ source: "meta_lead_ads", customer_name: "Fictional Lead", phone: "+15555550177" })
    for (const table of ["customer_channel_permissions", "pending_actions", "interactions"]) expect((await db.from(table).select("id").eq("shop_id", shop.shopId)).data).toEqual([])
  })
})
