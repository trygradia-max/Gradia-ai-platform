import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  shop: {} as Record<string, unknown>,
  customer: {} as Record<string, unknown>,
  existing: [] as { id: string }[],
  staged: [] as Record<string, unknown>[],
  stage: vi.fn(async () => "staged"),
  mode: "approval",
}))
vi.mock("@/lib/cron-run", () => ({ runCron: (_n: string, request: Request, handle: (r: Request) => Promise<Response>) => handle(request) }))
vi.mock("@/lib/credits", async (original) => ({ ...(await original<typeof import("@/lib/credits")>()), creditStop: vi.fn(async () => null), recordUsage: vi.fn() }))
vi.mock("@/lib/sms-drafter", () => ({ draftAppointmentReminderSms: async () => "Text draft" }))
vi.mock("@/lib/service-purpose", () => ({ servicePayload: async (_db: unknown, _shop: string, p: Record<string, unknown>) => ({ ...p, service_proof: "proof" }) }))
vi.mock("@/lib/automations", async (original) => ({
  ...(await original<object>()),
  catalogGateFor: async () => ({ enabled: true, mode: h.mode, template: "" }),
  afterCatalogStage: h.stage,
}))
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ["select", "update", "eq", "is", "gte", "lt", "limit"]) q[m] = () => q
      q.insert = (v: Record<string, unknown>) => (h.staged.push(v), q)
      q.single = async () => ({ data: { id: "card-1" }, error: null })
      q.then = (resolve: (r: unknown) => unknown) =>
        resolve({
          data: table === "appointments"
            ? [{ id: "job-1", scheduled_at: "2026-12-23T18:00:00.000Z", timezone: null, service_name: "Full detail", shop: h.shop, customer: h.customer }]
            : h.existing,
          error: null,
        })
      return q
    },
  }),
}))

import { GET } from "@/app/api/cron/reminders/route"

const run = async () =>
  (await GET(new Request("https://gradia.test/cron", { headers: { authorization: "Bearer test-secret" } }))).json()

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "test-secret")
  h.staged = []
  h.existing = []
  h.mode = "approval"
  h.stage.mockClear()
  h.shop = { id: "shop-a", name: "Shine Co", owner_id: "owner-a", timezone: "America/Los_Angeles", twilio_phone_number: null, aurinko_access_token_enc: "enc", settings: {} }
  h.customer = { id: "cust-1", name: "Dana Reyes", phone: "+15035550142", email: "dana@example.com" }
})

describe("appointment reminders choose a channel that can actually send", () => {
  it("emails when the shop has no texting number, with the booking's own time and zone", async () => {
    expect(await run()).toMatchObject({ staged: 1, skipped: 0, failed: 0 })
    expect(h.staged[0]).toMatchObject({ action_type: "send_email", payload: { to_email: "dana@example.com", appointment_id: "job-1", category: "transactional", service_proof: "proof" } })
    const { body, subject } = h.staged[0].payload as { body: string; subject: string }
    expect(body).toMatch(/^Hi Dana,/)
    expect(body).toMatch(/Wed, Dec 23, 10:00\sAM PST/)
    expect(subject).toContain("Full detail")
  })
  it("emails while carriers are still reviewing the number, and texts once they approve", async () => {
    Object.assign(h.shop, { twilio_phone_number: "+15035550100", gradia_number_e164: "+15035550100", a2p_status: "campaign_pending" })
    await run()
    Object.assign(h.shop, { a2p_status: "approved", a2p_verified_at: new Date().toISOString() })
    await run()
    expect(h.staged.map((s) => s.action_type)).toEqual(["send_email", "send_sms"])
  })
  it("a calendar-only connection sends no email", async () => {
    h.shop.settings = { google_access: "calendar" }
    expect(await run()).toMatchObject({ staged: 0, skipped: 1 })
  })
  it("skips a customer with no address, and an appointment that already has an email waiting", async () => {
    h.customer.email = null
    expect(await run()).toMatchObject({ staged: 0, skipped: 1 })
    h.customer.email = "dana@example.com"
    h.existing = [{ id: "card-0" }]
    expect(await run()).toMatchObject({ staged: 0, skipped: 1 })
  })
  it("always waits for approval, even when texts are on autopilot", async () => {
    h.mode = "autopilot"
    await run()
    expect(h.stage).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ mode: "approval" }), "card-1", expect.anything())
  })
})
