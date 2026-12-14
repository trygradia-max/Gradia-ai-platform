import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"
import { loadIntakeHistory } from "@/lib/data/intake-history"
import { loadClosedIntake, loadIntakePipeline } from "@/lib/data/intake-pipeline"
import { recordLeadIntake, type LeadIntakeInput } from "@/lib/lead-intake"
import { readOperationsQueuePage } from "@/lib/operations-queue-reader"

/** Every inquiry has a way out, and a text's own approval settles its inquiry. */
describe.skipIf(!INTEGRATION_WITH_SESSION)("closing, reopening and following intake", () => {
  const password = "Synthetic-Close-1214!"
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

  const digits = () => `503555${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`
  const inquiry = async (over: Partial<LeadIntakeInput> = {}) =>
    (await recordLeadIntake(db, { shopId: shop.shopId, channel: "website_form", provider: "public_website_form", providerEventId: randomUUID(), receivedAt: "2026-12-14T00:00:00Z", payload: { display_name: "Fictional", email: `${randomUUID()}@example.test`, service_text: "Coating" }, ...over } as LeadIntakeInput)).workflowId
  const text = async () => {
    const sid = `SM${randomUUID().replaceAll("-", "")}`, phone = `+1${digits()}`
    const id = await inquiry({ channel: "sms", provider: "twilio", providerEventId: sid, payload: { phone, message: "Quote please" } })
    const action = await db.from("pending_actions").insert({ shop_id: shop.shopId, action_type: "create_lead", requested_by: shop.ownerId, payload: { customer_name: "Fictional", phone, status: "new", source: "sms", twilio_message_sid: sid } }).select("id").single()
    expect(action.error).toBeNull()
    return { id, phone, action: action.data!.id as string }
  }
  const close = (id: string, revision: number, over: Record<string, unknown> = {}) =>
    ({ p_shop: shop.shopId, p_workflow: id, p_revision: revision, p_reason: "not_a_job", p_command: randomUUID(), ...over })
  const reopen = (id: string, revision: number) => ({ p_shop: shop.shopId, p_workflow: id, p_revision: revision, p_command: randomUUID() })
  const reasons = async (id: string) => {
    const history = await loadIntakeHistory(owner, shop.shopId, id, 0, null)
    return history.ok ? history.history.items.map((i) => i.reason) : "unreadable"
  }
  const queued = async (id: string) => {
    const page = await readOperationsQueuePage(owner, shop.shopId, { limit: 50 })
    return page.status === "ready" ? page.items.flatMap((i) => i.sources).find((s) => s.id === id) : "unavailable"
  }

  it("concurrent closes record one decision, it can be found again and undone", async () => {
    const id = await inquiry(), command = close(id, 1)
    const results = await Promise.all([owner.rpc("close_intake", command), owner.rpc("close_intake", command)])
    expect(results.map((r) => r.data?.status).sort()).toEqual(["already_recorded", "closed"])
    expect((await owner.rpc("close_intake", close(id, 1))).error?.code).toBe("PT409")
    expect(await queued(id)).toBeUndefined()
    expect(await loadClosedIntake(owner, shop.shopId)).toMatchObject({ ok: true, items: expect.arrayContaining([expect.objectContaining({ id, reason: "not_a_job" })]) })
    expect((await owner.rpc("reopen_intake", reopen(id, 2))).data?.status).toBe("reopened")
    expect(await queued(id)).toMatchObject({ kind: "intake_workflow", step: "identity" })
    expect(await reasons(id)).toEqual(["identity_unresolved", "closed_by_owner", "reopened_by_owner"])
  })

  it("a linked inquiry with no lead stays listed until it is filed or closed", async () => {
    const id = await inquiry()
    const c = (await db.from("customers").insert({ shop_id: shop.shopId, name: "Fictional Returning", phone: `+1${digits()}` }).select("id,name,phone,email,updated_at").single()).data!
    expect((await owner.rpc("link_intake_customer", { p_shop: shop.shopId, p_workflow: id, p_revision: 1, p_customer: c.id, p_snapshot: c, p_command: randomUUID() })).error).toBeNull()
    expect(await queued(id)).toMatchObject({ kind: "intake_workflow", step: "pipeline" })
    // A wrong link is cleared and asked again; the customer record is untouched.
    expect((await owner.rpc("reopen_intake", reopen(id, 2))).data?.status).toBe("reopened")
    expect(await loadIntakePipeline(owner, shop.shopId, id, 3)).toMatchObject({ ok: true, data: { state: "identity_review", customer_id: null } })
    expect((await db.from("customers").select("updated_at").eq("id", c.id).single()).data!.updated_at).toBe(c.updated_at)
  })

  it("approving a text's lead links that text, so it is not asked about twice", async () => {
    const { id, phone, action } = await text()
    expect(await queued(id)).toBeUndefined()
    expect((await owner.rpc("close_intake", close(id, 1))).error?.message).toContain("approval is waiting")
    const c = (await db.from("customers").insert({ shop_id: shop.shopId, name: "Fictional", phone }).select("id").single()).data!
    const lead = (await db.from("leads").insert({ shop_id: shop.shopId, customer_id: c.id, customer_name: "Fictional", phone }).select("id").single()).data!
    expect((await db.from("pending_actions").update({ status: "approved", decided_by_user: shop.ownerId }).eq("id", action)).error).toBeNull()
    expect((await db.from("pending_actions").update({ result_id: lead.id }).eq("id", action)).error).toBeNull()
    expect(await loadIntakePipeline(owner, shop.shopId, id, 2)).toMatchObject({ ok: true, data: { state: "identity_linked", customer_id: c.id, lead: { id: lead.id } } })
    expect(await reasons(id)).toEqual(["identity_unresolved", "lead_approved"])
  })

  it("dismissing a text's lead closes that text, and undoing it brings it back", async () => {
    const { id, action } = await text()
    expect((await owner.from("pending_actions").update({ status: "rejected", decided_by_user: shop.ownerId }).eq("id", action)).error).toBeNull()
    expect(await loadIntakePipeline(owner, shop.shopId, id, 2)).toMatchObject({ ok: true, data: { state: "closed", closed_reason: "lead_dismissed", can_reopen: true } })
    expect((await owner.from("pending_actions").update({ status: "pending", decided_by_user: null }).eq("id", action)).error).toBeNull()
    expect(await loadIntakePipeline(owner, shop.shopId, id, 3)).toMatchObject({ ok: true, data: { state: "identity_review", text_approval: { status: "waiting" } } })
  })

  it("reads a US number the way it was typed, and then recognizes that customer", async () => {
    const d = digits(), typed = `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`
    const id = await inquiry({ payload: { display_name: "Phone Only", phone: typed } })
    expect(await loadIntakePipeline(owner, shop.shopId, id, 1)).toMatchObject({ ok: true, data: { new_person: "ready", contact: { phone: `+1${d}`, email: null } } })
    const accepted = await owner.rpc("accept_public_intake_lead", { p_shop: shop.shopId, p_workflow: id, p_revision: 1, p_command: randomUUID() })
    expect(accepted.error).toBeNull()
    expect((await db.from("customers").select("phone").eq("id", accepted.data.customer_id).single()).data).toEqual({ phone: `+1${d}` })
    const again = await inquiry({ payload: { display_name: "Phone Only", phone: d, email: `${randomUUID()}@example.test` } })
    expect(await loadIntakePipeline(owner, shop.shopId, again, 1)).toMatchObject({ ok: true, data: { new_person: "on_file", contact_matches: [{ id: accepted.data.customer_id }] } })
    expect((await owner.rpc("accept_public_intake_lead", { p_shop: shop.shopId, p_workflow: again, p_revision: 1, p_command: randomUUID() })).error?.code).toBe("PT409")
  })

  it("only the owner decides; a CRM-read manager can see what was closed", async () => {
    const id = await inquiry()
    for (const caller of [manager, anonClient(), db]) {
      expect((await caller.rpc("close_intake", close(id, 1))).error).not.toBeNull()
      expect((await caller.rpc("reopen_intake", reopen(id, 1))).error).not.toBeNull()
    }
    expect((await owner.rpc("close_intake", close(id, 1, { p_shop: other.shopId }))).error?.code).toBe("42501")
    expect((await loadClosedIntake(manager, shop.shopId)).ok).toBe(true)
    expect((await loadClosedIntake(anonClient(), shop.shopId)).ok).toBe(false)
    expect(await reasons(id)).toEqual(["identity_unresolved"])
  })
})
