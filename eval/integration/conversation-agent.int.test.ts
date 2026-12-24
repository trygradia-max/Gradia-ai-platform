import { randomUUID } from "node:crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { executeApproval } from "@/lib/approvals"
import { sendOutboundSms } from "@/lib/twilio"
import { INTEGRATION_WITH_SESSION, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"

/**
 * A customer from last year writes back. Gradia reads their file, puts one card in
 * Approvals, and the owner's approval sends it. Real database, a fixed model answer and a
 * faked text transport; nothing leaves the machine.
 */
vi.mock("server-only", () => ({}))
vi.mock("@/lib/telephony-provider", async original => ({ ...await original<typeof import("@/lib/telephony-provider")>(), smsGateForShop: () => ({ allowed: true }) }))
vi.mock("@/lib/twilio", async original => ({ ...await original<typeof import("@/lib/twilio")>(), sendOutboundSms: vi.fn(async () => ({ messageSid: "synthetic-message", status: "queued" })) }))
vi.mock("@/lib/memory", async original => ({ ...await original<typeof import("@/lib/memory")>(), recordInteraction: vi.fn(async () => ({ ok: true as const, id: randomUUID(), embedded: false })) }))
vi.mock("@/lib/credits", () => ({ creditStop: vi.fn(async () => null), recordUsage: vi.fn() }))
vi.mock("@/lib/pricing", async original => ({ ...await original<typeof import("@/lib/pricing")>(), getPricing: vi.fn(), priceUsage: () => ({ credits: 0, wholesale_cost: 0, retail_cost: 0 }) }))
import { continueConversation, type ConversationInput } from "@/lib/conversation-agent/run"
import type { ConversationShop } from "@/lib/conversation-agent/context"

describe.skipIf(!INTEGRATION_WITH_SESSION)("the conversation agent", () => {
  let db: SupabaseClient, owner: SupabaseClient, shop: Seeded, other: Seeded, row: ConversationShop, customer: string
  const phone = "+15035553344"
  const prompts: string[] = []
  const answering = (answer: Record<string, unknown>) => ({ client: async (request: { messages: { content: string }[] }) => { prompts.push(request.messages[1].content); return { reply: "", opening: null, owner_reason: null, ...answer } } })
  const says = async (content: string, at = new Date().toISOString()) => {
    expect((await db.from("interactions").insert({ shop_id: shop.shopId, customer_id: customer, channel: "sms", role: "customer", content, occurred_at: at, metadata: { direction: "inbound", from_phone: phone } })).error).toBeNull()
  }
  const input = (): ConversationInput => ({ customerId: customer, channel: "sms", destination: phone, messageRef: randomUUID() })
  const cards = async (type: string) => (await db.from("pending_actions").select("id,status,payload").eq("shop_id", shop.shopId).eq("action_type", type).order("created_at")).data ?? []

  beforeAll(async () => {
    db = serviceClient()
    const password = randomUUID()
    shop = await seedShop(db, { password }); other = await seedShop(db)
    owner = await ownerSessionClient(shop.email, password)
    expect((await db.from("shops").update({ name: "Fictional Detail Co", timezone: "America/Los_Angeles", twilio_phone_number: "+15550003333", quiet_hours_start: 0, quiet_hours_end: 0,
      // Open times are only offered where the hours and calendar are known.
      settings: { calendar: { only_gradia: true, working_hours: { mon: { open: "09:00", close: "17:00" }, tue: { open: "09:00", close: "17:00" }, wed: { open: "09:00", close: "17:00" }, thu: { open: "09:00", close: "17:00" }, fri: { open: "09:00", close: "17:00" }, sat: null, sun: null } } } }).eq("id", shop.shopId)).error).toBeNull()
    row = (await db.from("shops").select("*").eq("id", shop.shopId).single()).data as ConversationShop
    const c = await db.from("customers").insert({ shop_id: shop.shopId, name: "Ada Fictional", phone, do_not_contact: false }).select("id").single()
    expect(c.error).toBeNull(); customer = c.data!.id
    expect((await db.from("vehicles").insert({ shop_id: shop.shopId, customer_id: customer, year: 2022, make: "Tesla", model: "Model Y" })).error).toBeNull()
    expect((await db.from("appointments").insert({ shop_id: shop.shopId, customer_id: customer, scheduled_at: "2025-10-01T17:00:00Z", service_name: "Full Detail", status: "closed" })).error).toBeNull()
    expect((await db.from("leads").insert({ shop_id: shop.shopId, customer_id: customer, customer_name: "Ada Fictional", phone, status: "new" })).error).toBeNull()
  })
  afterEach(() => vi.clearAllMocks())
  afterAll(async () => { for (const s of [shop, other]) if (s) await cleanup(db, s) })

  it("remembers last year, replaces its own older draft, and sends once on approval", async () => {
    await says("Loved the detail last time", "2025-10-02T18:00:00Z")
    await says("Can I get another full detail?")
    expect(await continueConversation(db, row, input(), answering({ action: "reply", reply: "Hi Ada, a Full Detail is $250. What day suits you?" }))).toMatchObject({ status: "staged", kind: "reply" })
    for (const fact of ["2022 Tesla Model Y", "October 2025", "Loved the detail last time", "Full Detail, $250"]) expect(prompts.at(-1)).toContain(fact)
    await says("Friday maybe?")
    await continueConversation(db, row, input(), answering({ action: "reply", reply: "Hi Ada, a Full Detail is $250. Which of our open times works?" }))
    const waiting = await cards("send_sms")
    expect(waiting).toHaveLength(1)
    expect(waiting[0]).toMatchObject({ status: "pending", payload: { to_phone: phone, body: expect.stringContaining("Which of our open times") } })
    expect(sendOutboundSms).not.toHaveBeenCalled()
    const result = await executeApproval(owner, waiting[0].id, shop.shopId, { userId: shop.ownerId })
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, status: "executed" })
    expect(sendOutboundSms).toHaveBeenCalledTimes(1)
  })

  it("leaves a draft the owner edited alone", async () => {
    await says("Do you do interiors too?")
    const first = await continueConversation(db, row, input(), answering({ action: "reply", reply: "We do. Which service did you have in mind?" }))
    const id = (first as { pendingId: string }).pendingId
    const { payload } = (await db.from("pending_actions").select("payload").eq("id", id).single()).data!
    expect((await db.from("pending_actions").update({ payload: { ...payload, body: "Owner's own words" } }).eq("id", id)).error).toBeNull()
    await says("Hello?")
    const second = await continueConversation(db, row, input(), answering({ action: "reply", reply: "Which service did you have in mind?" }))
    expect((second as { pendingId: string }).pendingId).not.toBe(id)
    expect((await db.from("pending_actions").select("payload").eq("id", id).single()).data!.payload.body).toBe("Owner's own words")
  })

  it("a chosen open time becomes one booking card and nothing on the calendar", async () => {
    await says("The full detail, first one works")
    expect(await continueConversation(db, row, input(), answering({ action: "book_time", opening: 1 }))).toMatchObject({ kind: "booking" })
    const booking = await cards("book_appointment")
    expect(booking).toEqual([expect.objectContaining({ status: "pending", payload: expect.objectContaining({ customer_id: customer, service: "Full Detail", duration_minutes: 180 }) })])
    expect(Date.parse(booking[0].payload.iso_start_time)).toBeGreaterThan(Date.now())
    expect((await db.from("appointments").select("id").eq("shop_id", shop.shopId)).data).toHaveLength(1)
  })

  it("never opens another shop's customer", async () => {
    const foreign = { ...row, id: other.shopId, owner_id: other.ownerId }
    expect(await continueConversation(db, foreign, input(), answering({ action: "reply", reply: "Hi" }))).toEqual({ status: "not_in_conversation" })
  })
})
