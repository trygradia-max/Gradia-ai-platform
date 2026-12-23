import { randomUUID } from "node:crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"
import { executeApproval } from "@/lib/approvals"
import { createCalendarEvent, getAccessTokenForShop } from "@/lib/aurinko"
import { recordLeadIntake, type LeadIntakeInput } from "@/lib/lead-intake"
import { qualificationSchema, unknownQualificationFields } from "@/lib/lead-qualification"
import { toZonedInputValue } from "@/lib/shop-day"
import { sendOutboundSms } from "@/lib/twilio"

/**
 * The sellable non-voice lead loop, end to end, on the disposable stack:
 *
 *   verified website inquiry (replayed) → owner identity link → one pipeline lead
 *   → durable qualification state → owner "Book this job" card (approval required)
 *   → the one booking executor → lead booked, linked by ids → explicit, audited
 *   completion outcome.
 *
 * Synthetic shops, people and numbers only. Calendar, SMS, CRM push, drafting and
 * memory are faked at their provider seams; nothing leaves the machine.
 */
vi.mock("server-only", () => ({}))
vi.mock("@/lib/aurinko", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/aurinko")>()),
  getAccessTokenForShop: vi.fn(async () => "int-test-token"),
  listCalendarEvents: vi.fn(async () => []),
  createCalendarEvent: vi.fn(async () => ({ id: `ev-int-${randomUUID()}`, subject: "x", start: null, end: null, location: null })),
  updateCalendarEventTime: vi.fn(async () => undefined),
  deleteCalendarEvent: vi.fn(async () => undefined),
}))
vi.mock("@/lib/sms-drafter", () => ({ draftBookingConfirmationSms: vi.fn(async () => "Fictional Shop: you're booked.") }))
vi.mock("@/lib/twilio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/twilio")>()),
  sendOutboundSms: vi.fn(async () => ({ messageSid: "synthetic-message", status: "queued" })),
}))
vi.mock("@/lib/crm-provider", () => ({ pushBookingToCrm: vi.fn(async () => undefined), pushLeadToCrm: vi.fn(async () => undefined) }))
vi.mock("@/lib/agent-events", () => ({ dispatchAgentEvent: vi.fn(async () => undefined) }))
vi.mock("@/lib/memory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/memory")>()),
  recordInteraction: vi.fn(async () => ({ ok: true as const, id: randomUUID(), embedded: false })),
}))
vi.mock("@/lib/credits", () => ({ creditStop: vi.fn(async () => null), recordUsage: vi.fn() }))

/** Whose session the server action runs as. */
let session: { client: SupabaseClient; seed: Seeded }
vi.mock("@/lib/shop", () => ({ requireUser: async () => ({ id: session.seed.ownerId }), requireShop: async () => ({ id: session.seed.shopId }) }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session.client }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
import { prepareLeadBooking } from "@/app/actions/lead-booking"

const phone = () => "+1555" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0")
let slot = 0
/** A future wall-clock time in the shop's zone (UTC: the seeded shop has none), one per booking. */
/** Within the one-year booking window the action enforces, on whole hours, two days apart. */
const BASE = Math.ceil((Date.now() + 30 * 24 * 60 * 60_000) / 3_600_000) * 3_600_000
const startsAt = () => toZonedInputValue(new Date(BASE + ++slot * 48 * 60 * 60_000), "UTC")

describe.skipIf(!INTEGRATION_WITH_SESSION)("live lead loop: intake → qualification → approval → booking → outcome", () => {
  const password = randomUUID()
  let db: SupabaseClient, owner: SupabaseClient, ownerTwo: SupabaseClient, foreignOwner: SupabaseClient
  let shop: Seeded, foreign: Seeded

  beforeAll(async () => {
    db = serviceClient()
    shop = await seedShop(db, { password })
    foreign = await seedShop(db, { password })
    owner = await ownerSessionClient(shop.email, password)
    ownerTwo = await ownerSessionClient(shop.email, password) // a second tab: second connection
    foreignOwner = await ownerSessionClient(foreign.email, password)
  })
  afterEach(() => vi.clearAllMocks())
  afterAll(async () => {
    for (const s of [shop, foreign]) if (s) await cleanup(db, s)
  })

  const asOwner = () => (session = { client: owner, seed: shop })
  const asForeignOwner = () => (session = { client: foreignOwner, seed: foreign })
  const execute = (id: string, client = owner) => executeApproval(client, id, shop.shopId, { userId: shop.ownerId })
  const leadRow = async (id: string) =>
    (await db.from("leads").select("id, customer_id, stage, status, source, stage_history").eq("id", id).maybeSingle()).data
  const appointmentsFor = async (actionId: string) =>
    (await db.from("appointments").select("id, lead_id, customer_id, status, pending_action_id").eq("shop_id", shop.shopId).eq("pending_action_id", actionId)).data ?? []

  const cardResult = async (id: string) =>
    (await db.from("pending_actions").select("status, result_id").eq("id", id).single()).data
  /** The owner's client, except that the booking write commits and its response is lost. */
  const losingTheWriteResponse = () =>
    new Proxy(owner, {
      get(target, key) {
        if (key === "rpc") return async (fn: string, args: Record<string, unknown>) => {
          const res = await target.rpc(fn, args)
          return fn === "write_appointment_serialized" ? { data: null, error: { message: "Synthetic lost response" } } : res
        }
        const value = Reflect.get(target, key, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    })

  /** A website inquiry the owner has turned into one qualified pipeline lead. */
  async function qualifiedLead() {
    const c = (await db.from("customers").insert({ shop_id: shop.shopId, name: "Fictional Inquirer", phone: phone() }).select("id,name,phone,email,updated_at").single()).data!
    const input = {
      shopId: shop.shopId, channel: "website_form", provider: "public_website_form", providerEventId: randomUUID(), receivedAt: new Date().toISOString(),
      payload: { display_name: "Fictional Inquirer", vehicle_text: "2022 Fictional Coupe", service_text: "Full detail before a sale" },
    } as LeadIntakeInput
    // Verified intake, delivered twice by the provider: one workflow.
    const [first, again] = [await recordLeadIntake(db, input), await recordLeadIntake(db, input)]
    expect(first).toMatchObject({ status: "recorded", state: "identity_review" })
    expect(again).toMatchObject({ status: "already_recorded", workflowId: first.workflowId })

    expect((await owner.rpc("link_intake_customer", { p_shop: shop.shopId, p_workflow: first.workflowId, p_revision: 1, p_customer: c.id, p_snapshot: c, p_command: randomUUID() })).error).toBeNull()
    // A double click on "Create lead": one lead.
    const file = { p_shop: shop.shopId, p_workflow: first.workflowId, p_revision: 2, p_customer: c.id, p_lead: null, p_open_leads: [], p_command: randomUUID() }
    const filed = await Promise.all([owner.rpc("file_intake_lead", file), ownerTwo.rpc("file_intake_lead", file)])
    expect(filed.map((r) => r.data?.status).sort()).toEqual(["already_recorded", "created"])
    const leadId = filed[0].data.lead_id as string
    expect((await db.from("leads").select("id").eq("customer_id", c.id)).data).toEqual([{ id: leadId }])

    // Durable qualification: what the customer asked for, recorded, read back.
    const fields = {
      ...unknownQualificationFields(),
      service: { status: "reported", source: "customer", evidence_revision: null, service_id: shop.serviceId, text: "Full detail" },
      timing: { status: "reported", source: "customer", evidence_revision: null, earliest: new Date(BASE).toISOString().slice(0, 10), latest: new Date(BASE + 60 * 24 * 60 * 60_000).toISOString().slice(0, 10), text: "Any weekday" },
    }
    const saved = await owner.rpc("update_lead_qualification", {
      p_shop: shop.shopId, p_workflow: first.workflowId, p_command: randomUUID(), p_revision: 0, p_customer: c.id, p_vehicle: null,
      p_review_state: "in_progress", p_fields: fields, p_open_questions: [],
    })
    expect(saved.error).toBeNull()
    const q = qualificationSchema.parse((await owner.rpc("read_lead_qualification", { p_shop: shop.shopId, p_workflow: first.workflowId })).data)
    expect(q).toMatchObject({ revision: 1, review_state: "in_progress", completeness: "incomplete", identity: { customer_id: c.id } })
    expect(q.missing).not.toContain("service")
    expect(q.missing).not.toContain("timing")
    return { customer: c, workflowId: first.workflowId, leadId }
  }

  async function bookingCard(leadId: string, commandId = randomUUID()) {
    asOwner()
    const prepared = await prepareLeadBooking({ source: { leadId }, commandId, service: "Full Detail", startsAt: startsAt(), minutes: 180, note: "" })
    expect(prepared).toEqual({ ok: true, approvalId: commandId })
    return commandId
  }

  it("one lead, one approval-gated booking, linked by ids, then an explicit completion outcome", async () => {
    const { customer, leadId } = await qualifiedLead()

    // Approval required: preparing the job books nothing and moves nothing.
    const commandId = randomUUID()
    await bookingCard(leadId, commandId)
    expect(await prepareLeadBooking({ source: { leadId }, commandId, service: "Full Detail", startsAt: startsAt(), minutes: 180, note: "" })).toEqual({ ok: true, approvalId: commandId })
    const cards = (await db.from("pending_actions").select("id, status, payload").eq("shop_id", shop.shopId).eq("action_type", "book_appointment").eq("payload->>lead_id", leadId)).data!
    expect(cards).toEqual([expect.objectContaining({ id: commandId, status: "pending" })])
    expect(cards[0].payload).toMatchObject({ lead_id: leadId, customer_id: customer.id, phone: customer.phone, duration_source: "owner" })
    expect(await appointmentsFor(commandId)).toEqual([])
    expect(await leadRow(leadId)).toMatchObject({ stage: "new" })
    // A second card for the same lead is refused while this one waits.
    asOwner()
    expect(await prepareLeadBooking({ source: { leadId }, commandId: randomUUID(), service: "Full Detail", startsAt: startsAt(), minutes: 180, note: "" })).toMatchObject({ ok: false, approvalId: commandId })

    // Two tabs approve at once: exactly one booking.
    const results = await Promise.all([execute(commandId, owner), execute(commandId, ownerTwo)])
    expect(results.map((r) => (r.ok ? r.status : "refused")).sort()).toEqual(["already_decided", "executed"])
    // The winner's result is the lead it booked; the loser names no result of its own.
    expect(results.find((r) => r.ok && r.status === "executed")).toMatchObject({ resultId: leadId })
    expect(results.find((r) => r.ok && r.status === "already_decided")).toEqual({ ok: true, status: "already_decided" })
    const jobs = await appointmentsFor(commandId)
    expect(jobs).toEqual([expect.objectContaining({ lead_id: leadId, customer_id: customer.id, status: "booked", pending_action_id: commandId })])
    const appointmentId = jobs[0].id as string
    const canonical = { status: "approved", result_id: leadId }
    expect(await cardResult(commandId)).toEqual(canonical)

    // Pipeline: the same lead is booked, by the system, once. No second lead.
    const lead = await leadRow(leadId)
    expect(lead).toMatchObject({ customer_id: customer.id, stage: "booked", status: "booked", source: "website_form" })
    expect((lead!.stage_history as { to: string }[]).filter((h) => h.to === "booked")).toHaveLength(1)
    expect((await db.from("leads").select("id").eq("customer_id", customer.id)).data).toEqual([{ id: leadId }])
    // Booked is not "messaged": no transport ran. A confirmation, if any, waits for approval.
    expect(sendOutboundSms).not.toHaveBeenCalled()
    const confirmations = (await db.from("pending_actions").select("status").eq("shop_id", shop.shopId).eq("action_type", "send_sms").eq("payload->>appointment_id", appointmentId)).data ?? []
    expect(confirmations.every((r) => r.status === "pending")).toBe(true)
    // A replayed approval changes nothing: same job, same canonical result.
    expect(await execute(commandId)).toEqual({ ok: true, status: "already_decided" })
    expect(await appointmentsFor(commandId)).toEqual(jobs)
    expect(await cardResult(commandId)).toEqual(canonical)

    // Outcome: never inferred from the booking. Only an explicit, audited step records it.
    expect((await db.from("appointments").select("status").eq("id", appointmentId).single()).data).toEqual({ status: "booked" })
    const progress = (client: SupabaseClient, expected: string, status: string, shopId = shop.shopId) =>
      client.rpc("team_job_progress", { p_shop: shopId, p_appointment: appointmentId, p_expected: expected, p_status: status })
    expect((await progress(foreignOwner, "booked", "checked_in")).error?.code).toBe("42501")
    expect((await progress(foreignOwner, "booked", "checked_in", foreign.shopId)).error).not.toBeNull()
    expect((await progress(anonClient(), "booked", "checked_in")).error).not.toBeNull()
    expect((await progress(owner, "booked", "completed")).error?.message).toMatch(/not permitted/)
    expect((await progress(owner, "booked", "checked_in")).error).toBeNull()
    // A stale screen (still showing "booked") cannot move it again.
    expect((await progress(ownerTwo, "booked", "in_progress")).error?.message).toMatch(/refresh/)
    expect((await progress(owner, "checked_in", "in_progress")).error).toBeNull()
    expect((await progress(owner, "in_progress", "completed")).error).toBeNull()
    expect((await progress(owner, "in_progress", "completed")).error).not.toBeNull()
    expect((await db.from("appointments").select("status, lead_id").eq("id", appointmentId).single()).data).toEqual({ status: "completed", lead_id: leadId })
    const audit = (await db.from("shop_team_audit").select("actor_id, details").eq("shop_id", shop.shopId).eq("event", "job_progress").eq("subject_id", appointmentId).order("created_at")).data!
    expect(audit.map((a) => [a.actor_id, a.details])).toEqual([
      [shop.ownerId, { before: "booked", after: "checked_in" }],
      [shop.ownerId, { before: "checked_in", after: "in_progress" }],
      [shop.ownerId, { before: "in_progress", after: "completed" }],
    ])
    // Nothing reached the other shop.
    for (const table of ["leads", "appointments", "pending_actions"]) expect((await db.from(table).select("id").eq("shop_id", foreign.shopId)).data).toEqual([])
  })

  it("another shop cannot prepare, see or approve this lead's booking", async () => {
    const { leadId } = await qualifiedLead()
    asForeignOwner()
    expect(await prepareLeadBooking({ source: { leadId }, commandId: randomUUID(), service: "Full Detail", startsAt: startsAt(), minutes: 180, note: "" })).toMatchObject({ ok: false })
    const commandId = await bookingCard(leadId)
    expect((await foreignOwner.from("pending_actions").select("id").eq("id", commandId)).data).toEqual([])
    // Refused or "already decided" (the claim hides it), but never executed.
    for (const shopId of [shop.shopId, foreign.shopId]) {
      const attempt = await executeApproval(foreignOwner, commandId, shopId, { userId: foreign.ownerId })
      expect(attempt.ok ? attempt.status : "refused").not.toBe("executed")
    }
    expect(await appointmentsFor(commandId)).toEqual([])
    expect((await db.from("pending_actions").select("status").eq("id", commandId).single()).data).toEqual({ status: "pending" })
    expect(await leadRow(leadId)).toMatchObject({ stage: "new" })
  })

  it("an unconnected calendar blocks the booking honestly: nothing booked, the lead unchanged, the card still waiting", async () => {
    const { leadId } = await qualifiedLead()
    const commandId = await bookingCard(leadId)
    vi.mocked(getAccessTokenForShop).mockResolvedValueOnce(null as unknown as string)
    const blocked = await execute(commandId)
    expect(blocked).toMatchObject({ ok: false })
    expect(blocked.ok ? "" : blocked.error).toMatch(/Calendar/)
    expect(await appointmentsFor(commandId)).toEqual([])
    expect((await db.from("pending_actions").select("status, result_id").eq("id", commandId).single()).data).toEqual({ status: "pending", result_id: null })
    expect(await leadRow(leadId)).toMatchObject({ stage: "new" })
    // Once it can be checked, the same card books the same lead.
    expect(await execute(commandId)).toMatchObject({ ok: true, status: "executed" })
    expect(await appointmentsFor(commandId)).toEqual([expect.objectContaining({ lead_id: leadId })])
  })

  it("holds an approval if its lead now belongs to another customer in the same shop", async () => {
    const { leadId } = await qualifiedLead()
    const commandId = await bookingCard(leadId)
    const other = await db.from("customers").insert({ shop_id: shop.shopId, name: "Other Inquirer", phone: phone() }).select("id").single()
    expect(other.error).toBeNull()
    expect((await db.from("leads").update({ customer_id: other.data!.id }).eq("shop_id", shop.shopId).eq("id", leadId)).error).toBeNull()
    expect(await execute(commandId)).toMatchObject({ ok: false })
    expect(await appointmentsFor(commandId)).toEqual([])
    expect(await leadRow(leadId)).toMatchObject({ stage: "new", customer_id: other.data!.id })
    expect(await cardResult(commandId)).toEqual({ status: "pending", result_id: null })
    expect(createCalendarEvent).not.toHaveBeenCalled()
    expect(sendOutboundSms).not.toHaveBeenCalled()
  })

  it.each([1, 2])("keeps the named lead when the lock finds a job and %i subsequent reads fail", async (failures) => {
    const { leadId } = await qualifiedLead()
    const commandId = await bookingCard(leadId)
    let remaining = 0
    // Competing request lands after the preflight lookup. Exercise the real
    // in-lock replay result, dropping only the following appointment reads.
    const racing = new Proxy(owner, {
      get(target, key) {
        if (key === "rpc") return async (fn: string, args: Record<string, unknown>) => {
          if (fn !== "write_appointment_serialized") return target.rpc(fn, args)
          const first = await target.rpc(fn, args)
          expect(first.data?.status).toBe("inserted")
          const replay = await target.rpc(fn, args)
          expect(replay.data?.status).toBe("exists")
          remaining = failures
          return replay
        }
        if (key === "from") return (table: string) => {
          if (table === "appointments" && remaining > 0) {
            remaining--
            throw new Error("Synthetic unavailable read")
          }
          return target.from(table)
        }
        const value = Reflect.get(target, key, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    let result = await execute(commandId, racing)
    expect(remaining).toBe(0)
    if (failures === 2) {
      expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/saved.*same approval/i) })
      expect(await cardResult(commandId)).toEqual({ status: "pending", result_id: null })
      expect(await appointmentsFor(commandId)).toHaveLength(1)
      result = await execute(commandId)
    }
    expect(result).toMatchObject({ ok: true, status: "executed", resultId: leadId, calendarUnconfirmed: true })
    expect(await appointmentsFor(commandId)).toEqual([expect.objectContaining({ lead_id: leadId })])
    expect(await cardResult(commandId)).toEqual({ status: "approved", result_id: leadId })
    expect(await leadRow(leadId)).toMatchObject({ stage: "booked" })
    expect(createCalendarEvent).not.toHaveBeenCalled()
    expect(sendOutboundSms).not.toHaveBeenCalled()
  })

  it("a booking whose write response was lost replays to the same job and records the same canonical result", async () => {
    const { leadId } = await qualifiedLead()
    const commandId = await bookingCard(leadId)
    expect(await execute(commandId, losingTheWriteResponse())).toMatchObject({ ok: false })
    const jobs = await appointmentsFor(commandId)
    expect(jobs).toHaveLength(1)
    expect(await cardResult(commandId)).toEqual({ status: "pending", result_id: null })
    // Approving again finds the job it already wrote, links the lead and settles the card.
    expect(await execute(commandId)).toMatchObject({ ok: true, status: "executed", resultId: leadId, calendarUnconfirmed: true })
    const { data: replayed } = await db.from("pending_actions").select("payload").eq("shop_id", shop.shopId).eq("id", commandId).single()
    expect(replayed?.payload).toMatchObject({ calendar_sync: { status: "unconfirmed", reason: "event_link_unverified" } })
    expect(createCalendarEvent).not.toHaveBeenCalled()
    expect(await appointmentsFor(commandId)).toEqual([expect.objectContaining({ id: jobs[0].id, lead_id: leadId })])
    expect(await leadRow(leadId)).toMatchObject({ stage: "booked" })
    expect(await cardResult(commandId)).toEqual({ status: "approved", result_id: leadId })
    expect(await execute(commandId)).toEqual({ ok: true, status: "already_decided" })
    expect(await cardResult(commandId)).toEqual({ status: "approved", result_id: leadId })
  })

  it("a lead that is gone by approval time is never replaced by a new one: the job stands and needs reconciliation", async () => {
    const { customer, leadId } = await qualifiedLead()
    const commandId = await bookingCard(leadId)
    expect((await db.from("leads").delete().eq("id", leadId)).error).toBeNull()
    const result = await execute(commandId)
    const jobs = await appointmentsFor(commandId)
    if (result.ok) {
      // The owner approved a time; the appointment is the booking truth. It names no lead,
      // and the card records why, instead of a fresh lead appearing in the pipeline.
      expect(jobs).toEqual([expect.objectContaining({ lead_id: null, customer_id: customer.id })])
      const card = (await db.from("pending_actions").select("payload").eq("id", commandId).single()).data!
      expect(card.payload).toMatchObject({ reconciliation: { kind: "lead_reference_unresolved", appointment_id: jobs[0].id } })
    } else {
      expect(jobs).toEqual([])
    }
    expect((await db.from("leads").select("id").eq("shop_id", shop.shopId).eq("customer_id", customer.id)).data).toEqual([])
  })
})
