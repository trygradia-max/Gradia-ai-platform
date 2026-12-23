import { randomUUID } from "node:crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { executeApproval } from "@/lib/approvals"
import { runAutomationSweeps } from "@/lib/automation-sweeps"
import { sendOutboundSms } from "@/lib/twilio"
import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"

/**
 * The four automated service texts, each from its real trigger to one approved send.
 * They used to be drafted without proof, so the send step refused them even after the
 * owner approved. Disposable stack; the text transport is faked.
 */
vi.mock("server-only", () => ({}))
vi.mock("@/lib/telephony-provider", async original => ({ ...await original<typeof import("@/lib/telephony-provider")>(), smsGateForShop: () => ({ allowed: true }) }))
vi.mock("@/lib/twilio", async original => ({ ...await original<typeof import("@/lib/twilio")>(), sendOutboundSms: vi.fn(async () => ({ messageSid: "synthetic-message", status: "queued" })) }))
vi.mock("@/lib/memory", async original => ({ ...await original<typeof import("@/lib/memory")>(), recordInteraction: vi.fn(async () => ({ ok: true as const, id: randomUUID(), embedded: false })) }))
vi.mock("@/lib/credits", () => ({ creditStop: vi.fn(async () => null), recordUsage: vi.fn(), precheckCredits: vi.fn(async () => ({ ok: true })) }))
vi.mock("@/lib/pricing", async original => ({ ...await original<typeof import("@/lib/pricing")>(), getPricing: vi.fn(), priceUsage: () => ({ credits: 0, wholesale_cost: 0, retail_cost: 0 }) }))
vi.mock("@/lib/supabase/service", async () => ({ createServiceClient: (await import("./_db")).serviceClient }))
import { GET as confirmCron } from "@/app/api/cron/no-show-ladder/route"

const phone = () => "+1503555" + String(Math.floor(Math.random() * 1e4)).padStart(4, "0")

describe.skipIf(!INTEGRATION_WITH_SESSION)("automated service texts send once the owner approves", () => {
  let db: SupabaseClient, owner: SupabaseClient, shop: Seeded, other: Seeded, otherOwner: SupabaseClient
  const formId = randomUUID(), origin = "https://fictional-automation.example.test"

  beforeAll(async () => {
    vi.stubEnv("CRON_SECRET", "synthetic-cron")
    db = serviceClient()
    const password = randomUUID()
    shop = await seedShop(db, { password }); other = await seedShop(db, { password })
    owner = await ownerSessionClient(shop.email, password); otherOwner = await ownerSessionClient(other.email, password)
    expect((await db.from("shops").update({ twilio_phone_number: "+15550002222", quiet_hours_start: 0, quiet_hours_end: 0 }).eq("id", shop.shopId)).error).toBeNull()
    expect((await db.from("automations").insert(["new_lead_instant", "missed_call_textback", "job_completed"].map((catalog_key) => ({ shop_id: shop.shopId, catalog_key, enabled: true, mode: "approval" })))).error).toBeNull()
    expect((await owner.rpc("configure_public_intake_form", { p_shop: shop.shopId, p_form: formId, p_origin: origin, p_enabled: true, p_revision: 0 })).error).toBeNull()
  })
  afterEach(() => vi.clearAllMocks())
  afterAll(async () => { vi.unstubAllEnvs(); for (const s of [shop, other]) if (s) await cleanup(db, s) })

  const sweep = async (now = new Date()) => runAutomationSweeps(db, (await db.from("shops").select("*").eq("id", shop.shopId).single()).data as never, now)
  const waiting = async (customer: string) => (await db.from("pending_actions").select("id,status,payload").eq("shop_id", shop.shopId).eq("payload->>customer_id", customer).order("created_at")).data ?? []
  const customer = async (to = phone()) => {
    const c = await db.from("customers").insert({ shop_id: shop.shopId, name: "Fictional Person", phone: to, do_not_contact: false }).select("id").single()
    expect(c.error).toBeNull()
    return { id: c.data!.id as string, phone: to }
  }
  async function approveOnly(customerId: string, to: string) {
    const drafts = await waiting(customerId)
    expect(drafts).toHaveLength(1)
    expect(sendOutboundSms).not.toHaveBeenCalled()
    const result = await executeApproval(owner, drafts[0].id, shop.shopId, { userId: shop.ownerId })
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, status: "executed" })
    expect(sendOutboundSms).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(vi.mocked(sendOutboundSms).mock.calls[0])).toContain(to)
  }
  async function websiteLead(to: string) {
    const submission = randomUUID()
    expect((await db.rpc("submit_public_intake_form", { p_form: formId, p_origin: origin, p_submission: submission, p_payload: { display_name: "Fictional Lead", phone: to } })).error).toBeNull()
    const flow = (await db.from("lead_intake_envelopes").select("workflow_id").eq("provider_event_id", `${formId}:${submission}`).single()).data!.workflow_id as string
    const accepted = await owner.rpc("accept_public_intake_lead", { p_shop: shop.shopId, p_workflow: flow, p_revision: 1, p_command: randomUUID() })
    expect(accepted.error).toBeNull()
    return { flow, customerId: accepted.data.customer_id as string }
  }

  it("new website lead: drafted once, sent on approval", async () => {
    const to = phone(), lead = await websiteLead(to)
    await sweep(new Date(Date.now() + 6 * 60_000))
    await sweep(new Date(Date.now() + 12 * 60_000))
    await approveOnly(lead.customerId, to)
  })

  it("an inquiry is evidence only for its own person, number, shop and 48 hours", async () => {
    const to = phone(), lead = await websiteLead(to)
    const ask = (client: SupabaseClient, patch: Record<string, unknown> = {}) => client.rpc("inquiry_reply_evidence", { p_shop: shop.shopId, p_customer: lead.customerId, p_channel: "sms", p_destination: to, ...patch })
    expect((await ask(owner)).data).toBe(lead.flow)
    for (const patch of [{ p_destination: phone() }, { p_customer: (await customer()).id }, { p_channel: "email" }, { p_workflow: randomUUID() }]) expect((await ask(owner, patch)).data).toBeNull()
    for (const client of [otherOwner, anonClient()]) expect((await ask(client)).error).not.toBeNull()
  })

  it("a lead the owner typed in gets no draft, because nothing shows they asked", async () => {
    const c = await customer()
    expect((await db.from("leads").insert({ shop_id: shop.shopId, customer_id: c.id, customer_name: "Typed In", phone: c.phone, status: "new" })).error).toBeNull()
    await sweep(new Date(Date.now() + 6 * 60_000))
    expect(await waiting(c.id)).toEqual([])
  })

  it("missed call: texted back on approval", async () => {
    const c = await customer()
    expect((await db.from("call_records").insert({ shop_id: shop.shopId, customer_id: c.id, vapi_call_id: randomUUID(), ended_reason: "no-answer", duration_seconds: 0, started_at: new Date(Date.now() - 60_000).toISOString() })).error).toBeNull()
    await sweep()
    await approveOnly(c.id, c.phone)
  })

  it("finished job: thanked on approval", async () => {
    const c = await customer()
    const job = await db.from("appointments").insert({ shop_id: shop.shopId, customer_id: c.id, scheduled_at: new Date(Date.now() - 3_600_000).toISOString(), service_name: "Full Detail" }).select("id").single()
    expect(job.error).toBeNull()
    expect((await db.from("interactions").insert({ shop_id: shop.shopId, customer_id: c.id, channel: "note", role: "system", content: "Completed", metadata: { kind: "job_status", to: "completed", appointment_id: job.data!.id } })).error).toBeNull()
    await sweep()
    await approveOnly(c.id, c.phone)
  })

  it("upcoming appointment: asked to confirm on approval", async () => {
    const c = await customer()
    expect((await db.from("appointments").insert({ shop_id: shop.shopId, customer_id: c.id, scheduled_at: new Date(Date.now() + 30 * 3_600_000).toISOString(), service_name: "Full Detail" })).error).toBeNull()
    expect((await confirmCron(new Request("https://app.example.test", { headers: { authorization: "Bearer synthetic-cron" } }))).status).toBe(200)
    await approveOnly(c.id, c.phone)
  })

  it("STOP after the draft still blocks the send", async () => {
    const to = phone(), lead = await websiteLead(to)
    await sweep(new Date(Date.now() + 6 * 60_000))
    expect((await db.from("customers").update({ sms_opted_out_at: new Date().toISOString() }).eq("id", lead.customerId)).error).toBeNull()
    const [draft] = await waiting(lead.customerId)
    expect(await executeApproval(owner, draft.id, shop.shopId, { userId: shop.ownerId })).toMatchObject({ ok: false })
    expect(sendOutboundSms).not.toHaveBeenCalled()
  })
})
