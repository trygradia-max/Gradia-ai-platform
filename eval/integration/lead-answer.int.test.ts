import { randomUUID } from "node:crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { sendEmailMessage } from "@/lib/aurinko"
import { deliverLeadAlerts } from "@/lib/lead-alerts"
import { executeApproval } from "@/lib/approvals"
import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, serviceClient, stagePending, type Seeded } from "./_db"

/**
 * A website visitor asks for work, the owner is told, and one approval adds the
 * person, saves the quote and sends the reply. A ticked marketing box travels with
 * it and becomes permission only through that approval. Disposable stack; the
 * email transport is faked and nothing leaves the machine.
 */
vi.mock("server-only", () => ({}))
vi.mock("@/lib/aurinko", async original => ({ ...await original<typeof import("@/lib/aurinko")>(), getAccessTokenForShop: vi.fn(async () => "synthetic-token"), listCalendarEvents: vi.fn(async () => []), sendEmailMessage: vi.fn(async () => ({ id: "synthetic-email" })) }))
vi.mock("@/lib/memory", async original => ({ ...await original<typeof import("@/lib/memory")>(), recordInteraction: vi.fn(async () => ({ ok: true as const, id: randomUUID(), embedded: false })) }))
vi.mock("@/lib/credits", () => ({ creditStop: vi.fn(async () => null), recordUsage: vi.fn() }))
vi.mock("@/lib/pricing", async original => ({ ...await original<typeof import("@/lib/pricing")>(), getPricing: vi.fn(), priceUsage: () => ({ credits: 0, wholesale_cost: 0, retail_cost: 0 }) }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/app-origin", () => ({ resolveAppOrigin: async () => "https://app.example.test" }))
vi.mock("@/lib/supabase/service", async () => ({ createServiceClient: (await import("./_db")).serviceClient }))
let owner: SupabaseClient, shop: Seeded
vi.mock("@/lib/shop", () => ({ requireUser: async () => ({ id: shop.ownerId }), requireShop: async () => ({ id: shop.shopId, name: "Fictional Detail Co" }) }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => owner }))
import { approveLeadAnswer, previewLeadAnswer } from "@/app/actions/lead-answer"
import { getMarketingChoices, recordMarketingChoice } from "@/app/actions/marketing-choice"
import { POST } from "@/app/api/intake/public-form/[formId]/route"

const ORIGIN = "https://fictional-detail.example.test"

describe.skipIf(!INTEGRATION_WITH_SESSION)("one approval answers a new website lead", () => {
  let db: SupabaseClient, other: Seeded, otherOwner: SupabaseClient
  const formId = randomUUID()

  beforeAll(async () => {
    vi.stubEnv("GRADIA_MARKETING_OPT_IN_WORDING", "v1")
    db = serviceClient()
    const password = randomUUID()
    shop = await seedShop(db, { password }); other = await seedShop(db, { password })
    owner = await ownerSessionClient(shop.email, password); otherOwner = await ownerSessionClient(other.email, password)
    expect((await db.from("shops").update({ name: "Fictional Detail Co", aurinko_account_id: Math.floor(Math.random() * 1e12) + 1, aurinko_access_token_enc: "synthetic", quiet_hours_start: 0, quiet_hours_end: 0 }).eq("id", shop.shopId)).error).toBeNull()
    expect((await owner.rpc("configure_public_intake_form", { p_shop: shop.shopId, p_form: formId, p_origin: ORIGIN, p_enabled: true, p_revision: 0 })).error).toBeNull()
  })
  afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals() })
  afterAll(async () => { vi.unstubAllEnvs(); for (const s of [shop, other]) if (s) await cleanup(db, s) })

  async function inquire(body: Record<string, unknown>) {
    const submission = randomUUID()
    const response = await POST(new Request("https://app.example.test", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ submission_id: submission, ...body }) }), { params: Promise.resolve({ formId }) })
    expect(response.status).toBe(202)
    const { data, error } = await db.from("lead_intake_envelopes").select("workflow_id").eq("provider_event_id", `${formId}:${submission}`).single()
    expect(error).toBeNull()
    return { shopId: shop.shopId, workflowId: data!.workflow_id as string, revision: 1 }
  }

  it("tells the owner once, without customer details", async () => {
    for (const [key, value] of [["GRADIA_MANAGER_EMAIL_DELIVERY", "enabled"], ["GRADIA_NOTIFICATION_PROVIDER", "resend"], ["GRADIA_NOTIFICATION_FROM", "alerts@example.test"], ["GRADIA_NOTIFICATION_API_KEY", "synthetic"], ["GRADIA_DASHBOARD_URL", "https://app.example.test"]]) vi.stubEnv(key, value)
    // All day is open, so the hour this runs at doesn't matter.
    const saved = await owner.rpc("read_manager_notifications", { p_shop: shop.shopId })
    expect((await owner.rpc("configure_manager_notifications", { p_shop: shop.shopId, p_revision: saved.data.settings.revision, p_mode: "immediate", p_timezone: "UTC", p_quiet_start: 0, p_quiet_end: 0, p_digest_hour: 9 })).error).toBeNull()
    const target = await inquire({ display_name: "Fictional Alert", email: "alert.visitor@example.test", message: "private words" })
    const sent: { to: string[]; text: string }[] = []
    const real = globalThis.fetch
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) !== "https://api.resend.com/emails") return real(url, init)
      sent.push(JSON.parse(String(init!.body)))
      return new Response('{"id":"synthetic-alert"}')
    }))
    await deliverLeadAlerts(db, 100)
    await deliverLeadAlerts(db, 100)
    const mine = sent.filter((m) => m.text.includes(target.workflowId))
    expect(mine).toHaveLength(1)
    expect(mine[0].to).toEqual([shop.email])
    expect(JSON.stringify(mine)).not.toMatch(/alert\.visitor|private words|Fictional Alert/)
    expect((await db.rpc("claim_new_lead_alert", { p_sender: "alerts@example.test" })).error).toBeNull()
    expect((await owner.rpc("claim_new_lead_alert", { p_sender: "alerts@example.test" })).error).not.toBeNull()
  })

  it("prices, sends and records in one approval, and a repeat sends nothing more", async () => {
    const target = await inquire({ display_name: "Ada Fictional", email: "ada.lead@example.test", vehicle_text: "2022 Tesla Model Y", service_text: "full detail", marketing_opt_in: "v1" })
    // Arriving is permission for nobody.
    expect((await db.from("customer_channel_permissions").select("id").eq("shop_id", shop.shopId)).data).toEqual([])
    const view = await previewLeadAnswer({ ...target, serviceId: shop.serviceId, size: null })
    expect(view).toMatchObject({ channel: "email", name: "Ada Fictional", answer: { totalCents: 25000 } })
    const command = { ...target, serviceId: shop.serviceId, size: null, commandId: randomUUID(), digest: view!.answer!.digest }
    const result = await approveLeadAnswer(command)
    expect(result, JSON.stringify(result)).toMatchObject({ status: "sent" })
    const customerId = (result as { customerId: string }).customerId

    const quote = await db.from("quotes").select("status,total_cents,public_token,sent_via,lead_id").eq("shop_id", shop.shopId).eq("customer_id", customerId).single()
    expect(quote.data).toMatchObject({ status: "sent", total_cents: 25000, sent_via: "email" })
    expect((await db.from("leads").select("stage").eq("id", quote.data!.lead_id).single()).data).toEqual({ stage: "quote_sent" })
    expect((await db.from("vehicles").select("make").eq("customer_id", customerId)).data).toEqual([{ make: "Tesla" }])
    expect(sendEmailMessage).toHaveBeenCalledTimes(1)
    const mail = JSON.stringify(vi.mocked(sendEmailMessage).mock.calls[0])
    expect(mail).toContain("ada.lead@example.test")
    expect(mail).toContain(quote.data!.public_token)
    expect(mail).not.toContain("{quote link}")

    // Their tick became permission through the owner's decision, for the address they gave.
    expect(await getMarketingChoices(customerId)).toEqual([
      expect.objectContaining({ channel: "sms", state: "no_contact" }),
      expect.objectContaining({ channel: "email", state: "yes", source: "website_form", destination: "ada.lead@example.test" }),
    ])
    // Even with that yes, a marketing email waits for the shop's mailing address.
    const promo = await stagePending(db, shop.shopId, shop.ownerId, "send_email", { customer_id: customerId, customer_name: "Ada Fictional", to_email: "ada.lead@example.test", subject: "Offer", body: "Fictional offer", category: "marketing", reason: null })
    expect(await executeApproval(owner, promo, shop.shopId, { userId: shop.ownerId })).toMatchObject({ ok: false, error: expect.stringContaining("mailing address") })

    expect((await approveLeadAnswer(command)).status).toBe("changed")
    expect(sendEmailMessage).toHaveBeenCalledTimes(1)
  })

  it("leaves someone already on file to the owner's own choice", async () => {
    expect((await db.from("customers").insert({ shop_id: shop.shopId, name: "Known Fictional", email: "known@example.test" })).error).toBeNull()
    const target = await inquire({ email: "known@example.test", service_text: "full detail" })
    expect(await previewLeadAnswer({ ...target, serviceId: shop.serviceId, size: null })).toBeNull()
  })

  it("records an owner's yes and no, and refuses other owners and visitors", async () => {
    const c = await db.from("customers").insert({ shop_id: shop.shopId, name: "Choice Fictional", phone: "+15550007788" }).select("id").single()
    const choice = { shopId: shop.shopId, customerId: c.data!.id, channel: "sms", destination: "+15550007788" }
    expect(await recordMarketingChoice({ ...choice, agreed: true, method: "signed_form", commandId: randomUUID() })).toMatchObject({ ok: true })
    expect((await getMarketingChoices(c.data!.id))![0]).toMatchObject({ state: "yes", source: "owner" })
    expect(await recordMarketingChoice({ ...choice, agreed: false, method: null, commandId: randomUUID() })).toMatchObject({ ok: true })
    expect((await getMarketingChoices(c.data!.id))![0]).toMatchObject({ state: "no" })
    const args = { p_shop: shop.shopId, p_customer: c.data!.id, p_channel: "sms", p_destination: "+15550007788", p_agreed: true, p_method: "signed_form", p_command: randomUUID() }
    for (const client of [otherOwner, anonClient()]) expect((await client.rpc("record_marketing_choice", args)).error).not.toBeNull()
    for (const table of ["marketing_opt_ins", "marketing_choice_events", "new_lead_alerts"]) expect((await anonClient().from(table).select("*")).data ?? []).toEqual([])
  })
})
