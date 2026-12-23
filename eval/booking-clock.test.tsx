import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ db: null as unknown, prompts: [] as string[], template: "" }))
vi.mock("server-only", () => ({}))
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found") }, useRouter: () => ({}), unstable_rethrow: () => {} }))
vi.mock("@/lib/credits", async (original) => ({ ...(await original<typeof import("@/lib/credits")>()), creditStop: vi.fn(async () => null), recordUsage: vi.fn() }))
vi.mock("@/lib/shop", () => ({ requireShop: async () => ({ id: "shop-a", name: "Shine Co" }) }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mocks.db }))
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => mocks.db }))
vi.mock("@/lib/cron-run", () => ({ runCron: (_name: string, request: Request, handle: (r: Request) => Promise<Response>) => handle(request) }))
vi.mock("@/lib/automations", async (original) => ({
  ...(await original<object>()),
  catalogGateFor: async () => ({ enabled: true, mode: "approval", template: mocks.template }),
  afterCatalogStage: async () => "staged",
}))
// Only the model is replaced: the prompt it would read is what is checked.
vi.mock("@langchain/anthropic", async () => {
  const { RunnableLambda } = await import("@langchain/core/runnables")
  return { ChatAnthropic: class { withStructuredOutput = () => RunnableLambda.from(async (prompt: unknown) => (mocks.prompts.push(String(prompt)), { reply: "Draft" })) } }
})
vi.mock("@/lib/data/call-records", () => ({ getCallRecordView: async () => ({ record: { started_at: AT }, customerName: "Dana Reyes", actions: [], turns: [] }) }))
vi.mock("@/lib/data/customers", () => ({
  getCustomerDetailForCurrentShop: async () => ({
    customer: { id: "cust-1", shop_id: "shop-a", name: "Dana Reyes", phone: null, email: null, tags: [], created_at: AT },
    interactions: [], leads: [], vehicles: [], proposals: [],
    quotes: [{ id: "q-1", status: "sent", total_cents: 70000, is_range: false, created_at: AT, created_by: "owner", line_items: [] }],
    appointments: [{ id: "job-1", service_name: "Full detail", scheduled_at: AT, timezone: null, duration_minutes: 90 }],
  }),
}))

import CallRecordPage from "@/app/(dashboard)/calls/[callId]/page"
import CustomerDetailPage from "@/app/(dashboard)/customers/[id]/page"
import { GET as confirmCron } from "@/app/api/cron/no-show-ladder/route"
import { GET as reminderCron } from "@/app/api/cron/reminders/route"
import { draftAppointmentReminderEmail } from "@/lib/email-drafter"
import { bookingZone } from "@/lib/shop-day"

/**
 * A booking made from an accepted quote or by the assistant stores no time zone. Its
 * texts used the server's clock and named none, so a 10:00 AM job read "6:00 PM". The
 * shop here is in Hawaii and the zone must be named, so no host clock can pass by luck.
 */

const AT = "2026-12-16T20:00:00.000Z" // 10:00 AM in Honolulu
const TOLD = /Wed, Dec 16, 10:00\sAM HST/
type Row = Record<string, unknown>
const SHOP: Row = { id: "shop-a", name: "Shine Co", owner_id: "owner-a", twilio_phone_number: "+15035550100", plan: "active", voice_addon: false, credit_period_start: null, timezone: "Pacific/Honolulu" }

/** Returns only the shop columns a query names, so a forgotten column is caught. */
function database(timezone: string | null = null) {
  const staged: Row[] = []
  const pick = (names: string) => Object.fromEntries(names.split(",").map((c) => c.trim()).map((c) => [c, SHOP[c]]))
  mocks.db = {
    from(table: string) {
      let columns = ""
      const job = () => ({ id: "job-1", scheduled_at: AT, timezone, service_name: "Full detail", customer: { id: "cust-1", name: "Dana Reyes", phone: "+15035550142" }, shop: pick(/shops!inner\(([^)]*)\)/.exec(columns)?.[1] ?? "") })
      // The confirmation is only staged with proof that this booking is this customer's.
      const row = () => (table === "shops" ? pick(columns) : table === "appointments" ? { id: "job-1", shop_id: "shop-a", customer_id: "cust-1" } : { id: "card-1" })
      const q: Row = {
        select: (c: string) => ((columns = c), q), insert: (v: Row) => (staged.push(v), q),
        maybeSingle: async () => ({ data: row(), error: null }), single: async () => ({ data: row(), error: null }),
        then: (done: (v: unknown) => unknown) => Promise.resolve({ data: table === "appointments" ? [job()] : [], error: null }).then(done),
      }
      for (const m of ["update", "eq", "is", "in", "gte", "lt", "order", "limit"]) q[m] = () => q
      return q
    },
  }
  return staged
}
const tick = (cron: typeof confirmCron) => cron(new Request("https://gradia.test/cron", { headers: { authorization: "Bearer test-secret" } }))

beforeEach(() => {
  mocks.prompts.length = 0
  mocks.template = ""
  vi.stubEnv("CRON_SECRET", "test-secret")
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key")
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-unit-signing-material")
})

describe("a booking with no time zone of its own", () => {
  it("is confirmed on the shop's clock, with the zone named", async () => {
    const staged = database()
    expect(await (await tick(confirmCron)).json()).toMatchObject({ staged: 1, failed: 0 })
    const body = (staged[0].payload as Row).body as string
    expect(body).toMatch(TOLD)
    // One odd character would turn the whole text into costlier segments.
    expect(body.replace("—", "-").replace("—", "-")).toMatch(/^[\x20-\x7E]*$/)
  })
  it("says the same time in the owner's own confirmation wording", async () => {
    const staged = database()
    mocks.template = "See you {when}."
    await tick(confirmCron)
    expect((staged[0].payload as Row).body).toMatch(/^See you Wed, Dec 16, 10:00\sAM HST\.$/)
  })
  it("is reminded on the shop's clock, by text and by email", async () => {
    database()
    expect(await (await tick(reminderCron)).json()).toMatchObject({ staged: 1, failed: 0 })
    await draftAppointmentReminderEmail({ shopName: "Shine Co", customerName: "Dana", service: null, isoStartTime: AT, timezone: bookingZone(null, SHOP.timezone as string), vehicle: null }).catch(() => null)
    expect(mocks.prompts).toHaveLength(2)
    for (const prompt of mocks.prompts) expect(prompt).toMatch(TOLD)
  })
  it("keeps its own zone when it has one", async () => {
    const staged = database("America/Los_Angeles")
    await tick(confirmCron)
    expect((staged[0].payload as Row).body).toMatch(/Wed, Dec 16, 12:00\sPM PST/)
  })
  it.each([[null, "Pacific/Honolulu", "Pacific/Honolulu"], ["", "Pacific/Honolulu", "Pacific/Honolulu"], ["Mars/Base", "Pacific/Honolulu", "Pacific/Honolulu"], ["America/Denver", "Pacific/Honolulu", "America/Denver"], [null, null, "UTC"]])("zone %j in a %j shop is told in %s", (own, shop, told) => {
    expect(bookingZone(own, shop)).toBe(told)
  })
})

describe("what the owner sees", () => {
  it("the customer's file and the call record are on the shop's clock", async () => {
    database()
    const file = renderToStaticMarkup(await CustomerDetailPage({ params: Promise.resolve({ id: "cust-1" }) }))
    expect(file.match(/Wed, Dec 16, 10:00\sAM/g)).toHaveLength(2) // the job and the quote
    const call = renderToStaticMarkup(await CallRecordPage({ params: Promise.resolve({ callId: "call-1" }) }))
    expect(call).toMatch(/Wed, Dec 16, 10:00\sAM/)
  })
})
