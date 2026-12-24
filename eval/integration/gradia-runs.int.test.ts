import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { createCalendarEvent, sendEmailMessage } from "@/lib/aurinko"
import { executeApproval } from "@/lib/approvals"
import { sendOutboundSms } from "@/lib/twilio"
import { INTEGRATION_WITH_SESSION, cleanup, ownerSessionClient, seedShop, serviceClient, stagePending, type Seeded } from "./_db"

/**
 * Gradia does the work, start to finish, against the real database: a website lead is added, answered with a menu
 * price, accepted, booked and confirmed with nobody pressing anything. And the other half: a shop it isn't on for,
 * or one that is paused, behaves exactly as before. Demo shop, synthetic people, no provider is ever called.
 */
vi.mock("server-only", () => ({}))
vi.mock("@/lib/aurinko", async original => ({ ...await original<typeof import("@/lib/aurinko")>(), sendEmailMessage: vi.fn(), createCalendarEvent: vi.fn() }))
vi.mock("@/lib/twilio", async original => ({ ...await original<typeof import("@/lib/twilio")>(), sendOutboundSms: vi.fn() }))
vi.mock("@/lib/sms-drafter", () => ({ draftBookingConfirmationSms: vi.fn(async () => "Demo Shop: you're booked.") }))
vi.mock("@/lib/agent-events", () => ({ dispatchAgentEvent: vi.fn(async () => undefined) }))
vi.mock("@/lib/crm-provider", () => ({ pushBookingToCrm: vi.fn(async () => undefined), pushLeadToCrm: vi.fn(async () => undefined) }))
vi.mock("@/lib/embeddings", async original => ({ ...await original<typeof import("@/lib/embeddings")>(), embedText: vi.fn(async () => null) }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/supabase/service", async () => ({ createServiceClient: (await import("./_db")).serviceClient }))
import { respondToQuote } from "@/app/actions/quote-response"
import { POST } from "@/app/api/intake/public-form/[formId]/route"
import { workShop } from "@/lib/run-new-leads"
import { loadRunShop } from "@/lib/runs"

const ORIGIN = "https://demo-shop.example.test"
const PASSWORD = "Synthetic-password-123!"

describe.skipIf(!INTEGRATION_WITH_SESSION)("Gradia does the work", () => {
  let db: SupabaseClient, owner: SupabaseClient, stranger: SupabaseClient
  let demo: Seeded, plain: Seeded
  const forms = new Map<string, string>()

  beforeAll(async () => {
    vi.stubEnv("GRADIA_DASHBOARD_URL", "https://app.example.test")
    db = serviceClient()
    demo = await seedShop(db, { password: PASSWORD }); plain = await seedShop(db, { password: PASSWORD })
    owner = await ownerSessionClient(demo.email, PASSWORD); stranger = await ownerSessionClient(plain.email, PASSWORD)
    for (const [s, client] of [[demo, owner], [plain, stranger]] as const) {
      const form = randomUUID()
      forms.set(s.shopId, form)
      expect((await db.from("shops").update({ timezone: "UTC", quiet_hours_start: 0, quiet_hours_end: 0 }).eq("id", s.shopId)).error).toBeNull()
      expect((await client.rpc("configure_public_intake_form", { p_shop: s.shopId, p_form: form, p_origin: ORIGIN, p_enabled: true, p_revision: 0 })).error).toBeNull()
    }
    // What Gradia does to release it to a demo shop. Starting it is the owner's own button.
    expect((await db.from("shops").update({ run_mode: "paused", is_demo: true }).eq("id", demo.shopId)).error).toBeNull()
  })
  beforeEach(() => vi.clearAllMocks())
  afterAll(async () => { vi.unstubAllEnvs(); for (const s of [demo, plain]) if (s) await cleanup(db, s) })

  let n = 0
  const inquire = async (s: Seeded, over: Record<string, unknown> = {}) => {
    n += 1
    const formId = forms.get(s.shopId)!
    const body = { submission_id: randomUUID(), display_name: `Ada Fictional ${n}`, phone: `+1503555${String(1000 + n)}`, vehicle_text: "2022 Tesla Model Y", service_text: "Full Detail", message: "How much?", ...over }
    const response = await POST(new Request("https://app.example.test", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ formId }) })
    expect(response.status).toBe(202)
  }
  const work = async (s: Seeded) => workShop(db, (await loadRunShop(db, s.shopId))!)
  const count = async (table: string, s: Seeded) => (await db.from(table).select("id", { count: "exact", head: true }).eq("shop_id", s.shopId)).count
  const noProvider = () => { for (const f of [sendOutboundSms, sendEmailMessage, createCalendarEvent]) expect(f).not.toHaveBeenCalled() }

  it("a shop it isn't released to, and a paused one, change nothing by themselves", async () => {
    for (const s of [plain, demo]) {
      await inquire(s)
      expect(await work(s)).toEqual({ done: 0, waiting: 0, asked: 0, leads: 0 })
      for (const table of ["customers", "leads", "quotes", "pending_actions"]) expect(await count(table, s), table).toBe(0)
      const card = await stagePending(db, s.shopId, s.ownerId, "send_sms", { source: "sms_auto_draft", to_phone: "+15035550001", body: "Hi", customer_name: null, reason: null })
      expect(await executeApproval(db, card, s.shopId, { userId: s.ownerId }, { context: "automatic" })).toMatchObject({ ok: false })
      expect((await db.from("pending_actions").select("status").eq("id", card).single()).data).toEqual({ status: "pending" })
    }
    noProvider()
  })

  it("only the owner can start it, and nobody can release it to themselves", async () => {
    expect((await stranger.rpc("set_run_mode", { p_shop: demo.shopId, p_mode: "run" })).error).not.toBeNull()
    expect((await stranger.rpc("set_run_mode", { p_shop: plain.shopId, p_mode: "run" })).error).not.toBeNull()
    expect((await stranger.from("shops").update({ run_mode: "run", run_since: new Date().toISOString() }).eq("id", plain.shopId)).error).not.toBeNull()
    expect((await owner.rpc("set_run_mode", { p_shop: demo.shopId, p_mode: "run" })).data).toBe("run")
    expect((await owner.from("shop_run_changes").select("mode, actor_id").eq("shop_id", demo.shopId)).data).toEqual([{ mode: "run", actor_id: demo.ownerId }])
    // What came in before it was started stays with the owner.
    expect(await work(demo)).toMatchObject({ done: 0, leads: 0 })
    expect(await count("leads", demo)).toBe(0)
  })

  it("a website lead is quoted, accepted, booked and confirmed with nobody pressing anything", async () => {
    await inquire(demo)
    expect(await work(demo)).toMatchObject({ leads: 1 })
    const { data: quote } = await db.from("quotes").select("id, status, total_cents, public_token, lead_id, customer_id").eq("shop_id", demo.shopId).single()
    expect(quote).toMatchObject({ status: "sent", total_cents: 25_000 })
    const cards = async () => (await db.from("pending_actions").select("action_type, status, resolution, payload").eq("shop_id", demo.shopId).eq("payload->>customer_id", quote!.customer_id)).data ?? []
    expect(await cards()).toEqual([expect.objectContaining({ action_type: "send_sms", status: "approved", resolution: "auto" })])
    expect((await cards())[0].payload.body).toContain(quote!.public_token)
    // Looking again sends nothing more.
    expect(await work(demo)).toMatchObject({ leads: 0, done: 0 })
    expect(await cards()).toHaveLength(1)

    // A weekday, mid-morning, well ahead.
    const when = new Date(Date.now() + 14 * 86_400_000)
    while ([0, 6].includes(when.getUTCDay())) when.setUTCDate(when.getUTCDate() + 1)
    when.setUTCHours(10, 0, 0, 0)
    expect(await respondToQuote(quote!.public_token, "accept", when.toISOString())).toMatchObject({ ok: true, bookingStaged: true })
    const after = await work(demo)
    const { data: job, error } = await db.from("appointments").select("id, scheduled_at, duration_minutes, customer_id").eq("shop_id", demo.shopId).maybeSingle()
    expect(error).toBeNull()
    expect(job, JSON.stringify([after, (await db.from("pending_actions").select("action_type, status, run_note, conflict_summary").eq("shop_id", demo.shopId)).data])).toMatchObject({ duration_minutes: 180, customer_id: quote!.customer_id })
    expect(Date.parse(job!.scheduled_at)).toBe(when.getTime())
    expect((await db.from("pending_actions").select("status, resolution").eq("shop_id", demo.shopId).eq("payload->>source", "booking_confirmation")).data).toEqual([{ status: "approved", resolution: "auto" }])
    noProvider()
  })

  it("asks when the menu can't price it, and leaves a second booking for the same time to the owner", async () => {
    await inquire(demo, { service_text: "Something unusual" })
    await work(demo)
    const { data: asked } = await db.from("pending_actions").select("status, payload").eq("shop_id", demo.shopId).eq("payload->>source", "automation:new_lead_instant")
    expect(asked).toEqual([expect.objectContaining({ status: "approved", payload: expect.objectContaining({ body: expect.stringContaining("What would you like done") }) })])

    const { data: job } = await db.from("appointments").select("scheduled_at").eq("shop_id", demo.shopId).single()
    await inquire(demo)
    await work(demo)
    const { data: quote } = await db.from("quotes").select("public_token").eq("shop_id", demo.shopId).eq("status", "sent").single()
    await respondToQuote(quote!.public_token, "accept", job!.scheduled_at)
    await work(demo)
    expect(await count("appointments", demo)).toBe(1)
    const { data: held } = await db.from("pending_actions").select("status, run_note").eq("shop_id", demo.shopId).eq("action_type", "book_appointment").eq("status", "pending")
    expect(held).toEqual([{ status: "pending", run_note: expect.stringContaining("already on your calendar") }])
    noProvider()
  })

  it("never runs a campaign, a cancellation or a hand-off, whatever the app asks for", async () => {
    for (const [type, payload] of [["send_sms", { source: "win_back" }], ["send_sms", { source: "sms_auto_draft", needs_owner: true }], ["send_sms", {}], ["cancel_appointment", { source: "voice" }], ["update_customer", { source: "sms" }]] as const) {
      const card = await stagePending(db, demo.shopId, demo.ownerId, type, { to_phone: "+15035550001", body: "Hi", ...payload })
      expect(await executeApproval(db, card, demo.shopId, { userId: demo.ownerId }, { context: "automatic" }), type).toMatchObject({ ok: false })
      expect((await db.from("pending_actions").select("status").eq("id", card).single()).data).toEqual({ status: "pending" })
    }
  })

  it("Pause stops it at once", async () => {
    expect((await owner.rpc("set_run_mode", { p_shop: demo.shopId, p_mode: "paused" })).data).toBe("paused")
    const before = await count("leads", demo)
    await inquire(demo)
    expect(await work(demo)).toEqual({ done: 0, waiting: 0, asked: 0, leads: 0 })
    expect(await count("leads", demo)).toBe(before)
  })
})
