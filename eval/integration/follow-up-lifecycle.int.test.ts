import { randomUUID } from "node:crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { executeApproval } from "@/lib/approvals"
import { sendEmailMessage } from "@/lib/aurinko"
import { runAutomationSweeps } from "@/lib/automation-sweeps"
import { sendOutboundSms } from "@/lib/twilio"
import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"

/**
 * Follow-ups from their real trigger to one approved send: email while a shop can't text,
 * the address and unsubscribe link, unsubscribing, and the day-before reminder text that used
 * to be refused after approval. Disposable stack; both transports are faked.
 */
vi.mock("server-only", () => ({}))
const h = vi.hoisted(() => ({ text: false }))
vi.mock("@/lib/telephony-provider", async original => ({ ...await original<typeof import("@/lib/telephony-provider")>(), smsGateForShop: () => (h.text ? { allowed: true } : { allowed: false, reason: "not yet" }) }))
vi.mock("@/lib/twilio", async original => ({ ...await original<typeof import("@/lib/twilio")>(), sendOutboundSms: vi.fn(async () => ({ messageSid: "synthetic-message", status: "queued" })) }))
vi.mock("@/lib/aurinko", async original => ({ ...await original<typeof import("@/lib/aurinko")>(), getAccessTokenForShop: vi.fn(async () => "synthetic-token"), sendEmailMessage: vi.fn(async () => ({ id: "synthetic-email" })) }))
vi.mock("@/lib/sms-drafter", async original => ({ ...await original<typeof import("@/lib/sms-drafter")>(), draftAppointmentReminderSms: async () => "Fictional reminder" }))
vi.mock("@/lib/memory", async original => ({ ...await original<typeof import("@/lib/memory")>(), recordInteraction: vi.fn(async () => ({ ok: true as const, id: randomUUID(), embedded: false })) }))
vi.mock("@/lib/credits", () => ({ creditStop: vi.fn(async () => null), recordUsage: vi.fn(), precheckCredits: vi.fn(async () => ({ ok: true })) }))
vi.mock("@/lib/pricing", async original => ({ ...await original<typeof import("@/lib/pricing")>(), getPricing: vi.fn(), priceUsage: () => ({ credits: 0, wholesale_cost: 0, retail_cost: 0 }) }))
vi.mock("@/lib/supabase/service", async () => ({ createServiceClient: (await import("./_db")).serviceClient }))
import { GET as reminderCron } from "@/app/api/cron/reminders/route"
import { confirmUnsubscribe, loadUnsubscribe } from "@/app/actions/unsubscribe"

const DAY = 86_400_000
const phone = () => "+1503555" + String(Math.floor(Math.random() * 1e4)).padStart(4, "0")

describe.skipIf(!INTEGRATION_WITH_SESSION)("follow-ups reach people on a channel that works", () => {
  let db: SupabaseClient, owner: SupabaseClient, shop: Seeded

  beforeAll(async () => {
    vi.stubEnv("CRON_SECRET", "synthetic-cron")
    vi.stubEnv("GRADIA_DASHBOARD_URL", "https://app.example.test")
    db = serviceClient()
    const password = randomUUID()
    shop = await seedShop(db, { password })
    owner = await ownerSessionClient(shop.email, password)
    expect((await db.from("shops").update({ aurinko_access_token_enc: "synthetic", aurinko_account_id: Math.floor(Math.random() * 1e9), quiet_hours_start: 0, quiet_hours_end: 0 }).eq("id", shop.shopId)).error).toBeNull()
    expect((await db.from("automations").insert({ shop_id: shop.shopId, catalog_key: "quote_followup", enabled: true, mode: "approval" })).error).toBeNull()
  })
  afterEach(() => { vi.clearAllMocks(); h.text = false })
  afterAll(async () => { vi.unstubAllEnvs(); if (shop) await cleanup(db, shop) })

  const sweep = async (now = new Date()) => runAutomationSweeps(db, (await db.from("shops").select("*").eq("id", shop.shopId).single()).data as never, now)
  const waiting = async (customer: string) => (await db.from("pending_actions").select("id,action_type,status,payload").eq("shop_id", shop.shopId).eq("payload->>customer_id", customer).eq("status", "pending").order("created_at")).data ?? []
  const approve = (id: string) => executeApproval(owner, id, shop.shopId, { userId: shop.ownerId })
  async function quoted(email: string) {
    const c = await db.from("customers").insert({ shop_id: shop.shopId, name: "Fictional Person", email, do_not_contact: false }).select("id").single()
    expect(c.error).toBeNull()
    const q = await db.from("quotes").insert({ shop_id: shop.shopId, customer_id: c.data!.id, status: "sent", sent_at: new Date(Date.now() - 3 * DAY).toISOString(), total_cents: 20_000, public_token: randomUUID().replaceAll("-", "") }).select("id,public_token").single()
    expect(q.error).toBeNull()
    return { customerId: c.data!.id as string, quoteId: q.data!.id as string, token: q.data!.public_token as string }
  }

  it("emails an open quote, holds it without a mailing address, and unsubscribing stops the next one", async () => {
    const email = `${randomUUID()}@example.test`
    const q = await quoted(email)
    await sweep(); await sweep()
    const [card, ...more] = await waiting(q.customerId)
    expect(more).toEqual([])
    expect(card.action_type).toBe("send_email")
    expect(await approve(card.id)).toMatchObject({ ok: false, error: expect.stringContaining("mailing address") })
    expect(sendEmailMessage).not.toHaveBeenCalled()

    const { data } = await db.from("shops").select("settings").eq("id", shop.shopId).single()
    expect((await db.from("shops").update({ settings: { ...data!.settings, mailing_address: "PO Box 1, Fictional, OR 97301" } }).eq("id", shop.shopId)).error).toBeNull()
    expect(await loadUnsubscribe(card.id)).toBeNull() // Not sent, so its link opens nothing.
    const sent = await approve(card.id)
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, status: "executed" })
    const mail = vi.mocked(sendEmailMessage).mock.calls[0][1]
    expect(mail.body).toContain(q.token)
    expect(mail.body).toContain("PO Box 1, Fictional, OR 97301")
    expect(mail.body).toContain(`https://app.example.test/u/${card.id}`)

    expect(await loadUnsubscribe(card.id)).not.toBeNull()
    expect(await confirmUnsubscribe(card.id)).toEqual({ ok: true })
    await sweep(new Date(Date.now() + 3 * DAY))
    expect(await waiting(q.customerId)).toEqual([])
    expect((await anonClient().from("marketing_email_stops").select("destination")).data ?? []).toEqual([])
  })

  it("takes back a waiting follow-up once the quote is answered", async () => {
    const q = await quoted(`${randomUUID()}@example.test`)
    await sweep()
    expect(await waiting(q.customerId)).toHaveLength(1)
    expect((await db.from("quotes").update({ status: "declined" }).eq("id", q.quoteId)).error).toBeNull()
    await sweep()
    expect(await waiting(q.customerId)).toEqual([])
  })

  it("the day-before reminder text sends once approved, and not after the job moves", async () => {
    h.text = true
    expect((await db.from("shops").update({ twilio_phone_number: "+15550002222" }).eq("id", shop.shopId)).error).toBeNull()
    const book = async () => {
      const c = await db.from("customers").insert({ shop_id: shop.shopId, name: "Fictional Person", phone: phone(), do_not_contact: false }).select("id").single()
      expect(c.error).toBeNull()
      const job = await db.from("appointments").insert({ shop_id: shop.shopId, customer_id: c.data!.id, scheduled_at: new Date(Date.now() + DAY).toISOString(), service_name: "Full Detail" }).select("id").single()
      expect(job.error).toBeNull()
      return { customerId: c.data!.id as string, jobId: job.data!.id as string }
    }
    const first = await book(), second = await book()
    expect((await reminderCron(new Request("https://app.example.test", { headers: { authorization: "Bearer synthetic-cron" } }))).status).toBe(200)
    const sent = await approve((await waiting(first.customerId))[0].id)
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, status: "executed" })
    expect(sendOutboundSms).toHaveBeenCalledTimes(1)
    expect((await db.from("appointments").update({ scheduled_at: new Date(Date.now() + 5 * DAY).toISOString() }).eq("id", second.jobId)).error).toBeNull()
    expect(await approve((await waiting(second.customerId))[0].id)).toMatchObject({ ok: false, error: expect.stringContaining("moved") })
    await sweep()
    expect((await db.from("appointments").select("reminder_pending_action_id").eq("id", second.jobId).single()).data).toEqual({ reminder_pending_action_id: null })
  })
})
