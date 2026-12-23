import { randomUUID } from "node:crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"
import { executeApproval } from "@/lib/approvals"
import { qualificationSchema, unknownQualificationFields } from "@/lib/lead-qualification"
import { toZonedInputValue } from "@/lib/shop-day"
import { createCalendarEvent } from "@/lib/aurinko"
import { STRINGS } from "@/lib/strings"
import { sendOutboundSms } from "@/lib/twilio"

/**
 * The investor demo's acceptance path, from the outside in, on the disposable stack:
 *
 *   one real HTTP inquiry to the shop's public form (exact origin, no session)
 *   → reviewed customer and lead → qualification → approval-gated booking
 *   → booked pipeline → explicit completion outcome → demo reset.
 *
 * Exercise both a direct booking and the owner-shared quote path. The same
 * lead, customer and appointment must survive every handoff. The visitor has
 * no tenant selection, and an accepted quote alone cannot create a job.
 *
 * Synthetic shops, people and numbers only. Calendar, SMS, CRM push, drafting and memory
 * are faked at their provider seams; nothing leaves the machine.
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
vi.mock("@/lib/sms-drafter", () => ({ draftBookingConfirmationSms: vi.fn(async () => "Demo Shop: you're booked.") }))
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
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
// The public route runs as the service role, exactly as in production.
vi.mock("@/lib/supabase/service", async () => {
  const { serviceClient: service } = await import("./_db")
  return { createServiceClient: () => service() }
})

/** Whose session the server actions run as. */
let session: { client: SupabaseClient; seed: Seeded }
vi.mock("@/lib/shop", () => ({ requireUser: async () => ({ id: session.seed.ownerId }), requireShop: async () => ({ id: session.seed.shopId }) }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session.client }))
import { prepareLeadBooking } from "@/app/actions/lead-booking"
import { createOwnerQuote, markQuoteSharedByOwner } from "@/app/actions/quotes"
import { loadPublicQuote, respondToQuote } from "@/app/actions/quote-response"
import { clearDemoData } from "@/app/actions/demo-data"
import { OPTIONS, POST } from "@/app/api/intake/public-form/[formId]/route"

const ORIGIN = "https://demo-shop.example.test"
const DEMO = { display_name: "Ada Rivera (Demo)", phone: "+15550000101", email: "ada.rivera@example.com", vehicle_text: "2022 Tesla Model Y", service_text: "Ceramic coating", message: "What would ceramic coating cost?" }
const BASE = Math.ceil((Date.now() + 30 * 24 * 60 * 60_000) / 3_600_000) * 3_600_000
let slot = 0
const startsAt = () => toZonedInputValue(new Date(BASE + ++slot * 48 * 60 * 60_000), "UTC")

describe.skipIf(!INTEGRATION_WITH_SESSION)("investor demo: external website inquiry → governed workflow → completion → reset", () => {
  const password = randomUUID()
  let db: SupabaseClient, owner: SupabaseClient, foreignOwner: SupabaseClient
  let shop: Seeded, foreign: Seeded

  beforeAll(async () => {
    db = serviceClient()
    shop = await seedShop(db, { password })
    foreign = await seedShop(db, { password })
    owner = await ownerSessionClient(shop.email, password)
    foreignOwner = await ownerSessionClient(foreign.email, password)
  })
  afterEach(() => vi.clearAllMocks())
  afterAll(async () => {
    for (const s of [shop, foreign]) if (s) await cleanup(db, s)
  })

  const asOwner = () => (session = { client: owner, seed: shop })
  const configure = (client: SupabaseClient, shopId: string, formId: string, patch: Record<string, unknown> = {}) =>
    client.rpc("configure_public_intake_form", { p_shop: shopId, p_form: formId, p_origin: ORIGIN, p_enabled: true, p_revision: 0, ...patch })
  const send = (formId: string, body: unknown, headers: Record<string, string> = {}) =>
    POST(
      new Request(`https://app.example.test/api/intake/public-form/${formId}`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ formId }) },
    )
  const stored = async (formId: string, submissionId: string) =>
    (await db.from("lead_intake_envelopes").select("workflow_id, shop_id, payload, provider, channel").eq("provider_event_id", `${formId}:${submissionId}`)).data ?? []

  /** Every line the app logs while a visitor's request is handled. */
  function captureLogs() {
    const lines: string[] = []
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void lines.push(JSON.stringify(args))),
    )
    return { lines, restore: () => spies.forEach((s) => s.mockRestore()) }
  }

  it.each(["direct booking", "accepted quote"])("takes a website inquiry through %s, owner approval, completion and reset", async (path) => {
    const retained = await db.from("lead_intake_envelopes").select("id").eq("shop_id", shop.shopId)
    expect(retained.error).toBeNull()
    expect((await db.from("services").update({ name: DEMO.service_text }).eq("shop_id", shop.shopId).eq("id", shop.serviceId)).error).toBeNull()
    const logs = captureLogs()
    const formId = randomUUID(), submissionId = randomUUID()
    // The owner generates and switches on the install code. It starts disabled in the UI; the
    // acceptance sends the same two commands the UI sends.
    expect((await configure(owner, shop.shopId, formId, { p_enabled: false })).error).toBeNull()
    expect((await send(formId, { submission_id: submissionId, ...DEMO })).status).toBe(403) // disabled: refused
    expect((await configure(owner, shop.shopId, formId, { p_enabled: true, p_revision: 1 })).error).toBeNull()

    // The visitor's browser: exact origin, no cookie, no session, no tenant in the body.
    const first = await send(formId, { submission_id: submissionId, ...DEMO })
    expect(first.status).toBe(202)
    expect(await first.json()).toEqual({ accepted: true })
    expect(first.headers.get("access-control-allow-credentials")).toBeNull()
    // A retry of the same inquiry: same answer, no second record.
    const retry = await send(formId, { submission_id: submissionId, ...DEMO })
    expect(retry.status).toBe(202)
    expect(await stored(formId, submissionId)).toHaveLength(1)
    // The same id with different words is a conflict, not a second inquiry.
    expect((await send(formId, { submission_id: submissionId, ...DEMO, message: "different" })).status).toBe(409)
    expect(await stored(formId, submissionId)).toHaveLength(1)
    // Handling the visitor's requests logged nothing about the visitor. (Scoped to the public
    // form: later steps run the existing booking executor, which this file does not change.)
    logs.restore()
    for (const secret of [DEMO.phone, DEMO.email, DEMO.message, DEMO.display_name]) expect(logs.lines.join("\n")).not.toContain(secret)

    const [envelope] = await stored(formId, submissionId)
    expect(envelope).toMatchObject({ shop_id: shop.shopId, provider: "public_website_form", channel: "website_form" })
    const workflowId = envelope.workflow_id as string
    // Evidence, not a person: nothing was created, sent or consented to by arriving.
    for (const table of ["customers", "leads", "interactions", "pending_actions", "appointments"]) {
      expect((await db.from(table).select("id").eq("shop_id", shop.shopId)).data).toEqual([])
    }
    expect(sendOutboundSms).not.toHaveBeenCalled()

    // Reviewed customer: the owner links the inquiry to the demo customer the seed provides.
    const customer = (await db.from("customers").insert({ shop_id: shop.shopId, name: DEMO.display_name, phone: DEMO.phone, email: DEMO.email, source: "demo" }).select("id,name,phone,email,updated_at").single()).data!
    asOwner()
    expect((await owner.rpc("link_intake_customer", { p_shop: shop.shopId, p_workflow: workflowId, p_revision: 1, p_customer: customer.id, p_snapshot: customer, p_command: randomUUID() })).error).toBeNull()
    const filed = await owner.rpc("file_intake_lead", { p_shop: shop.shopId, p_workflow: workflowId, p_revision: 2, p_customer: customer.id, p_lead: null, p_open_leads: [], p_command: randomUUID() })
    expect(filed.data?.status).toBe("created")
    const leadId = filed.data.lead_id as string
    expect((await db.from("leads").select("id, source, customer_id").eq("customer_id", customer.id)).data).toEqual([{ id: leadId, source: "website_form", customer_id: customer.id }])

    // Qualification: what the customer asked for, recorded and read back.
    const fields = {
      ...unknownQualificationFields(),
      service: { status: "reported", source: "customer", evidence_revision: null, service_id: shop.serviceId, text: "Ceramic coating" },
      timing: { status: "reported", source: "customer", evidence_revision: null, earliest: new Date(BASE).toISOString().slice(0, 10), latest: new Date(BASE + 60 * 24 * 60 * 60_000).toISOString().slice(0, 10), text: "Before the holidays" },
    }
    expect((await owner.rpc("update_lead_qualification", { p_shop: shop.shopId, p_workflow: workflowId, p_command: randomUUID(), p_revision: 0, p_customer: customer.id, p_vehicle: null, p_review_state: "in_progress", p_fields: fields, p_open_questions: [] })).error).toBeNull()
    const qualification = qualificationSchema.parse((await owner.rpc("read_lead_qualification", { p_shop: shop.shopId, p_workflow: workflowId })).data)
    expect(qualification).toMatchObject({ revision: 1, review_state: "in_progress", identity: { customer_id: customer.id } })

    const request = { source: { leadId }, commandId: randomUUID(), service: DEMO.service_text, startsAt: startsAt(), minutes: 180, note: "" }
    let cardId: string = request.commandId
    let quoteId: string | null = null
    let quoteToken: string | null = null
    const cards = () => db.from("pending_actions").select("id, status, payload").eq("shop_id", shop.shopId).eq("action_type", "book_appointment")
    if (path === "accepted quote") {
      const draft = await createOwnerQuote({ customerId: customer.id, leadId, selections: [{ serviceId: shop.serviceId, multiplierKeys: [] }] })
      expect(draft).toMatchObject({ ok: true, totalCents: 25000 })
      if (!draft.ok || !draft.publicToken) throw new Error("No public quote link")
      const token = draft.publicToken
      quoteId = draft.quoteId
      quoteToken = token
      const lead = () => db.from("leads").select("quote_id, stage").eq("shop_id", shop.shopId).eq("id", leadId).single()
      expect((await lead()).data).toEqual({ quote_id: quoteId, stage: "new" })
      const slot = new Date(request.startsAt + "Z").toISOString()
      expect(await respondToQuote(token, "accept", slot)).toEqual({ ok: false, error: STRINGS.quotePublic.notReady })
      expect((await cards()).data).toEqual([])
      // The owner shares the link outside Gradia. No provider send is simulated here.
      expect(await markQuoteSharedByOwner(quoteId)).toEqual({ ok: true })
      expect((await lead()).data?.stage).toBe("quote_sent")
      const views = await Promise.all([loadPublicQuote(token), loadPublicQuote(token)])
      for (const page of views) {
        expect(page).toMatchObject({ customers: { name: DEMO.display_name }, status: "viewed", total_cents: 25000 })
        expect(page?.line_items).toEqual([{ name: DEMO.service_text, price_cents: 25000 }])
        expect(JSON.stringify(page)).not.toContain(DEMO.phone)
        expect(JSON.stringify(page)).not.toContain(DEMO.email)
        expect(page).not.toHaveProperty("internal_note")
      }
      expect((await db.from("quotes").select("id, customer_id, lead_id, status").eq("shop_id", shop.shopId)).data)
        .toEqual([{ id: quoteId, lead_id: leadId, customer_id: customer.id, status: "viewed" }])
      const accept = () => respondToQuote(token, "accept", slot)
      for (const answer of [await accept(), await accept()]) {
        expect(answer).toEqual({ ok: true, status: "accepted", bookingStaged: true })
      }
      expect(await loadPublicQuote(token)).toMatchObject({ status: "accepted", bookingStaged: true })
      const pending = (await cards()).data!
      expect(pending).toEqual([expect.objectContaining({
        status: "pending", payload: expect.objectContaining({ lead_id: leadId, quote_id: quoteId, iso_start_time: slot }),
      })])
      cardId = pending[0].id
      expect(await prepareLeadBooking(request)).toMatchObject({ ok: false, approvalId: cardId })
    } else {
      expect(await prepareLeadBooking(request)).toEqual({ ok: true, approvalId: cardId })
    }
    expect((await db.from("appointments").select("id").eq("shop_id", shop.shopId)).data).toEqual([])
    expect(createCalendarEvent).not.toHaveBeenCalled()
    const approve = () => executeApproval(owner, cardId, shop.shopId, { userId: shop.ownerId })
    const decisions = await Promise.all([approve(), approve()])
    expect(decisions).toEqual(expect.arrayContaining([
      expect.objectContaining({ ok: true, status: "executed", resultId: leadId }),
      expect.objectContaining({ ok: true, status: "already_decided" }),
    ]))
    const jobs = (await db.from("appointments").select("id, lead_id, customer_id, quote_id, status, pending_action_id, duration_minutes, aurinko_event_id").eq("shop_id", shop.shopId)).data!
    expect(jobs).toHaveLength(1)
    const [job] = jobs
    expect(job).toMatchObject({ lead_id: leadId, customer_id: customer.id, quote_id: quoteId, status: "booked", pending_action_id: cardId, duration_minutes: 180, aurinko_event_id: expect.stringMatching(/^ev-int-/) })
    expect((await db.from("customers").select("id").eq("shop_id", shop.shopId)).data).toEqual([{ id: customer.id }])
    expect((await db.from("leads").select("id, stage, status").eq("shop_id", shop.shopId)).data).toEqual([{ id: leadId, stage: "booked", status: "booked" }])
    if (quoteId) expect((await db.from("quotes").select("id, status").eq("shop_id", shop.shopId)).data).toEqual([{ id: quoteId, status: "booked" }])
    if (quoteToken) expect(await loadPublicQuote(quoteToken)).toMatchObject({ status: "booked", bookingStaged: false })
    expect(createCalendarEvent).toHaveBeenCalledTimes(1)
    expect(sendOutboundSms).not.toHaveBeenCalled()

    // Completion is explicit, ordered and audited; it is never inferred from the booking.
    const progress = (expected: string, status: string) => owner.rpc("team_job_progress", { p_shop: shop.shopId, p_appointment: job.id, p_expected: expected, p_status: status })
    expect((await progress("booked", "completed")).error).not.toBeNull()
    for (const [from, to] of [["booked", "checked_in"], ["checked_in", "in_progress"], ["in_progress", "completed"]]) expect((await progress(from, to)).error).toBeNull()
    expect((await db.from("appointments").select("status").eq("id", job.id).single()).data).toEqual({ status: "completed" })

    // Another shop saw none of it.
    for (const table of ["lead_workflows", "lead_intake_envelopes", "leads", "appointments", "pending_actions"]) {
      expect((await db.from(table).select("id").eq("shop_id", foreign.shopId)).data).toEqual([])
    }
    // Refused outright (no table grant) or empty: either way nothing is readable.
    expect((await foreignOwner.from("lead_workflows").select("id").eq("id", workflowId)).data ?? []).toEqual([])
    expect((await anonClient().from("lead_intake_envelopes").select("id")).data ?? []).toEqual([])

    // Reset: one action returns the shop to its seeded state, and the next run starts clean.
    const real = await db.rpc("submit_public_intake_form", { p_form: formId, p_origin: ORIGIN, p_submission: randomUUID(), p_payload: { display_name: "Real Person", phone: "+15035550123" } })
    expect(real.error).toBeNull()
    const cleared = await clearDemoData()
    expect(cleared).toMatchObject({ ok: true, keptInquiries: 0 })
    if (cleared.ok) {
      expect(cleared.deleted).toMatchObject({ website_inquiries: 1, customers: 1, leads: 1, appointments: 1 })
      expect(cleared.deleted.pending_actions).toBeGreaterThanOrEqual(1)
    }
    expect((await db.from("lead_workflows").select("id").eq("id", workflowId)).data).toEqual([])
    // The booking card that named the demo lead is gone with it, and nothing names either of them.
    expect((await db.from("pending_actions").select("id").eq("id", cardId)).data).toEqual([])
    for (const table of ["customers", "leads", "appointments"]) {
      expect((await db.from(table).select("id").eq("shop_id", shop.shopId)).data).toEqual([])
    }
    expect((await db.from("pending_actions").select("id").eq("shop_id", shop.shopId).or(`payload->>lead_id.eq.${leadId},payload->>customer_id.eq.${customer.id}`)).data).toEqual([])
    // A real person's inquiry is never swept, and neither is the other shop's.
    const left = (await db.from("lead_intake_envelopes").select("id, payload").eq("shop_id", shop.shopId)).data!
    expect(left).toHaveLength(retained.data!.length + 1)
    for (const row of retained.data!) expect(left).toContainEqual(expect.objectContaining({ id: row.id }))
    for (const row of left) expect(row.payload).toMatchObject({ display_name: "Real Person" })
    expect((await db.from("quotes").select("id").eq("shop_id", shop.shopId)).data).toEqual([])
    // Idempotent: a second reset finds nothing to do.
    const again = await clearDemoData()
    expect(again.ok && again.deleted.website_inquiries).toBeFalsy()

  })

  it("a form key is a routing label, not a credential: tenant, origin and key rotation are enforced", async () => {
    const logs = captureLogs()
    const a = randomUUID(), a2 = randomUUID(), b = randomUUID()
    expect((await configure(owner, shop.shopId, a)).error).toBeNull()
    expect((await configure(foreignOwner, foreign.shopId, b)).error).toBeNull()
    const body = () => ({ submission_id: randomUUID(), ...DEMO })

    // A visitor cannot pick the tenant: not by body, and not by borrowing another shop's form id.
    expect((await send(a, { ...body(), shop_id: foreign.shopId })).status).toBe(400)
    expect((await send(a, { ...body(), thread_key: "merge-with-someone" })).status).toBe(400)
    expect((await send(a, { ...body(), consent: "yes" })).status).toBe(400)
    // The wrong browser origin, a missing one, and an unknown key are all the same refusal.
    expect((await send(a, body(), { origin: "https://evil.example.test" })).status).toBe(403)
    expect((await send(a, body(), { origin: "null" })).status).toBe(403)
    expect((await send(randomUUID(), body())).status).toBe(403)
    // Preflight answers only the configured origin and never allows credentials.
    const preflight = (id: string, origin: string) =>
      OPTIONS(new Request("https://app.example.test", { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } }), { params: Promise.resolve({ formId: id }) })
    expect((await preflight(a, ORIGIN)).headers.get("access-control-allow-origin")).toBe(ORIGIN)
    expect((await preflight(a, ORIGIN)).headers.get("access-control-allow-credentials")).toBeNull()
    expect((await preflight(a, "https://evil.example.test")).status).toBe(403)

    // Each shop's inquiry lands only in that shop, even for the same submission id.
    const shared = randomUUID()
    expect((await send(a, { submission_id: shared, ...DEMO })).status).toBe(202)
    expect((await send(b, { submission_id: shared, ...DEMO })).status).toBe(202)
    const rows = (await db.from("lead_intake_envelopes").select("shop_id, workflow_id").in("provider_event_id", [`${a}:${shared}`, `${b}:${shared}`])).data!
    expect(new Set(rows.map((r) => r.shop_id))).toEqual(new Set([shop.shopId, foreign.shopId]))
    expect(new Set(rows.map((r) => r.workflow_id)).size).toBe(2)
    // A foreign owner can neither re-point nor rotate this shop's form.
    expect((await configure(foreignOwner, foreign.shopId, a, { p_revision: 1, p_enabled: false })).error?.code).toBe("42501")
    expect((await configure(foreignOwner, shop.shopId, a, { p_revision: 1, p_enabled: false })).error?.code).toBe("42501")

    // Rotation: a new key goes live, the old one is switched off. The old key stops at once,
    // including for a retry of an inquiry it had already accepted, and keeps its evidence.
    const accepted = randomUUID()
    expect((await send(a, { submission_id: accepted, ...DEMO })).status).toBe(202)
    expect((await configure(owner, shop.shopId, a2)).error).toBeNull()
    expect((await send(a2, body())).status).toBe(202)
    expect((await configure(owner, shop.shopId, a, { p_enabled: false, p_revision: 1 })).error).toBeNull()
    expect((await send(a, body())).status).toBe(403)
    expect((await send(a, { submission_id: accepted, ...DEMO })).status).toBe(403)
    expect((await preflight(a, ORIGIN)).status).toBe(403)
    expect((await send(a2, body())).status).toBe(202)
    expect(await stored(a, accepted)).toHaveLength(1)
    // A stale screen cannot silently undo a revocation.
    expect((await configure(owner, shop.shopId, a, { p_enabled: true, p_revision: 1 })).error?.code).toBe("PT409")

    // Nothing here is reachable without an owner session or the service role.
    for (const client of [anonClient(), owner, foreignOwner]) {
      expect((await client.from("public_intake_forms").select("id")).error).not.toBeNull()
      expect((await client.rpc("submit_public_intake_form", { p_form: a2, p_origin: ORIGIN, p_submission: randomUUID(), p_payload: { email: "x@example.test" } })).error).not.toBeNull()
    }
    // Replies never carry an id, the shop, or whether a person already exists.
    const reply = await send(a2, body())
    expect(await reply.text()).toBe(JSON.stringify({ accepted: true }))

    logs.restore()
    for (const secret of [DEMO.phone, DEMO.email, DEMO.message]) expect(logs.lines.join("\n")).not.toContain(secret)
  })

  it("the reset refuses outsiders and never removes a real person's inquiry or one that hangs off a real customer", async () => {
    // Earlier tests in this file leave demo-looking inquiries behind; start from a clean slate.
    expect((await owner.rpc("clear_demo_website_inquiries", { p_shop: shop.shopId })).error).toBeNull()
    const formId = randomUUID()
    expect((await configure(owner, shop.shopId, formId)).error).toBeNull()
    const real = randomUUID(), linked = randomUUID()
    expect((await send(formId, { submission_id: real, display_name: "Real Person", phone: "+15035550123" })).status).toBe(202)
    expect((await send(formId, { submission_id: linked, phone: "+15550000102" })).status).toBe(202)
    const [linkedRow] = await stored(formId, linked)
    const realCustomer = (await db.from("customers").insert({ shop_id: shop.shopId, name: "Real Customer", phone: "+15035550124", source: "walk-in" }).select("id,name,phone,email,updated_at").single()).data!
    expect((await owner.rpc("link_intake_customer", { p_shop: shop.shopId, p_workflow: linkedRow.workflow_id, p_revision: 1, p_customer: realCustomer.id, p_snapshot: realCustomer, p_command: randomUUID() })).error).toBeNull()

    for (const client of [anonClient(), foreignOwner, db]) {
      expect((await client.rpc("clear_demo_website_inquiries", { p_shop: shop.shopId })).error).not.toBeNull()
    }
    const result = await owner.rpc("clear_demo_website_inquiries", { p_shop: shop.shopId })
    expect(result.error).toBeNull()
    expect(result.data).toEqual({ removed: 0, kept: 1 })
    expect(await stored(formId, real)).toHaveLength(1)
    expect(await stored(formId, linked)).toHaveLength(1)
  })

  it("keeps an inquiry after its lead moves to a real customer with no lead source", async () => {
    const formId = randomUUID()
    expect((await configure(owner, shop.shopId, formId)).error).toBeNull()
    const submission = randomUUID()
    const contact = { display_name: "Demo Contact", phone: "+15550000189" }
    expect((await send(formId, { submission_id: submission, ...contact })).status).toBe(202)
    const [row] = await stored(formId, submission)
    const demo = await db.from("customers").insert({
      shop_id: shop.shopId, name: contact.display_name, phone: contact.phone, source: "demo",
    }).select("id,name,phone,email,updated_at").single()
    expect(demo.error).toBeNull()
    const linked = await owner.rpc("link_intake_customer", {
      p_shop: shop.shopId, p_workflow: row.workflow_id, p_revision: 1,
      p_customer: demo.data!.id, p_snapshot: demo.data, p_command: randomUUID(),
    })
    expect(linked.error).toBeNull()
    const filed = await owner.rpc("file_intake_lead", {
      p_shop: shop.shopId, p_workflow: row.workflow_id, p_revision: 2, p_customer: demo.data!.id,
      p_lead: null, p_open_leads: [], p_command: randomUUID(),
    })
    expect(filed.data?.status).toBe("created")
    const real = await db.from("customers").insert({
      shop_id: shop.shopId, name: "Walk In", phone: "+15035550189", source: "walk-in",
    }).select("id").single()
    expect(real.error).toBeNull()
    const moved = await db.from("leads").update({ customer_id: real.data!.id, source: null })
      .eq("shop_id", shop.shopId).eq("id", filed.data.lead_id).select("id").single()
    expect(moved.error).toBeNull()
    const check = await owner.rpc("clear_demo_website_inquiries", { p_shop: shop.shopId })
    expect(check.error).toBeNull()
    expect(await stored(formId, submission)).toHaveLength(1)
  })
})
