import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/app/actions/unsubscribe", () => ({ confirmUnsubscribe: vi.fn(), loadUnsubscribe: vi.fn() }))
import { UnsubscribePanel } from "@/components/gradia/unsubscribe-panel"
import { runAutomationSweeps } from "@/lib/automation-sweeps"
import { loadQuietCustomers } from "@/lib/data/win-back"
import { cleanMailingAddress, followUpFooter, isMessageId, needsFooter } from "@/lib/email-footer"
import { followUpRoute, type RouteShop } from "@/lib/follow-up-route"
import { finishPastJob } from "@/lib/jobs"
import { staleMessageReason } from "@/lib/message-freshness"
import { pastUnfinishedJobs, type PastJobRow } from "@/lib/operating-home"
import { STRINGS } from "@/lib/strings"

type Row = Record<string, unknown>
const NOW = new Date("2026-12-22T18:00:00Z")
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString()
const h = { rows: {} as Record<string, Row[]>, inserted: [] as [string, Row][], updated: [] as [string, Row][], fail: null as string | null }

/** Enough of the client to filter rows the way each query asks. Unknown columns never filter. */
const at = (row: Row, col: string): unknown => {
  const [base, key] = col.split("->>")
  return key ? (row[base] as Row | undefined)?.[key] : row[base]
}
const db = {
  rpc: async () => ({ data: null, error: null }),
  from(table: string) {
    let rows = [...(h.rows[table] ?? [])]
    let patch: Row | null = null
    const q: Record<string, unknown> = {}
    const keep = (fn: (r: Row) => boolean) => ((rows = rows.filter(fn)), q)
    const known = (r: Row, col: string) => at(r, col) !== undefined
    for (const m of ["select", "limit", "order", "or", "not", "is", "neq"]) q[m] = () => q
    q.eq = (c: string, v: unknown) => keep((r) => !known(r, c) || at(r, c) === v)
    q.in = (c: string, v: unknown[]) => keep((r) => !known(r, c) || v.includes(at(r, c)))
    q.gte = (c: string, v: string) => keep((r) => !known(r, c) || String(at(r, c)) >= v)
    q.gt = (c: string, v: string) => keep((r) => !known(r, c) || String(at(r, c)) > v)
    q.lt = (c: string, v: string) => keep((r) => !known(r, c) || String(at(r, c)) < v)
    q.lte = (c: string, v: string) => keep((r) => !known(r, c) || String(at(r, c)) <= v)
    q.insert = (row: Row) => (h.inserted.push([table, row]), (rows = [{ id: `new-${table}` }]), q)
    q.update = (row: Row) => ((patch = row), q)
    q.delete = () => (h.updated.push([table, { deleted: true }]), q)
    const done = () => {
      if (patch) h.updated.push([table, patch])
      return { data: h.fail === table ? null : rows, error: h.fail === table ? { message: "unread" } : null, count: rows.length }
    }
    q.maybeSingle = q.single = async () => { const r = done(); return { data: r.data?.[0] ?? null, error: r.error } }
    q.then = (resolve: (r: unknown) => unknown) => resolve(done())
    return q
  },
} as never

const EMAIL_SHOP = { id: "shop", owner_id: "owner", name: "Shine Co", plan: "active", voice_addon: false, credit_period_start: null, settings: { review_link: "https://g.page/r/x/review" }, twilio_phone_number: null, gradia_number_e164: null, a2p_status: null, a2p_verified_at: null, byo_sms_verified: false, aurinko_access_token_enc: "enc" }
const TEXT_SHOP = { ...EMAIL_SHOP, twilio_phone_number: "+15035550100", byo_sms_verified: true }
const DANA = { id: "dana", name: "Dana Reyes", phone: "+15035550142", email: "dana@example.com" }
const yes = (channel: "sms" | "email") => ({ channel, destination: channel === "sms" ? DANA.phone : DANA.email, marketing_consent_at: ago(1), suppressed_at: null })
const cards = () => h.inserted.filter(([t]) => t === "pending_actions").map(([, r]) => r as { action_type: string; payload: Row })
const on = (...keys: string[]) => keys.map((catalog_key) => ({ id: `a-${catalog_key}`, catalog_key, enabled: true, mode: "autopilot", template_overrides: {}, config: {} }))
const sweep = (shop: object) => runAutomationSweeps(db, shop as never, NOW)

vi.mock("@/lib/service-purpose", () => ({ servicePayload: async (_d: unknown, _s: string, p: Row) => ({ ...p, service_proof: "proof" }) }))
vi.mock("@/lib/pipeline", async (o) => ({ ...(await o<object>()), advanceQuoteFollowUps: vi.fn() }))
vi.mock("@/lib/memory", () => ({ recordInteraction: vi.fn(async () => ({ ok: true })) }))

beforeEach(() => {
  vi.stubEnv("GRADIA_DASHBOARD_URL", "https://app.gradia.test")
  h.inserted = []; h.updated = []; h.fail = null
  h.rows = { customers: [{ ...DANA, do_not_contact: false, sms_opted_out_at: null }], customer_channel_permissions: [], marketing_email_stops: [], automation_runs: [], pending_actions: [], interactions: [], appointments: [], vehicles: [], services: [], quotes: [], leads: [] }
})
afterEach(() => vi.unstubAllEnvs())

describe("the channel that carries a follow-up", () => {
  const go = (shop: object, sms: "service" | "marketing" | null, email: "service" | "marketing" | null) => followUpRoute(db, shop as RouteShop, DANA, { sms, email })
  it("texts first, and emails when the shop can't text yet", async () => {
    expect(await go(TEXT_SHOP, "service", "service")).toEqual({ channel: "sms", destination: DANA.phone })
    expect(await go(EMAIL_SHOP, "service", "service")).toEqual({ channel: "email", destination: DANA.email })
  })
  it("an offer needs their yes on that channel, and falls to email only with a yes there", async () => {
    expect(await go(TEXT_SHOP, "marketing", "marketing")).toBeNull()
    h.rows.customer_channel_permissions = [yes("email")]
    expect(await go(TEXT_SHOP, "marketing", "marketing")).toMatchObject({ channel: "email" })
  })
  it("STOP, do not contact, unsubscribed and unreadable all mean no", async () => {
    h.rows.customers[0].sms_opted_out_at = ago(1)
    expect(await go(TEXT_SHOP, "service", null)).toBeNull()
    h.rows.marketing_email_stops = [{ shop_id: "shop", destination: DANA.email }]
    expect(await go(EMAIL_SHOP, null, "service")).toBeNull()
    h.rows.marketing_email_stops = []
    h.rows.customers[0].do_not_contact = true
    expect(await go(EMAIL_SHOP, null, "service")).toBeNull()
    h.rows.customers[0].do_not_contact = false
    h.fail = "customer_channel_permissions"
    expect(await go(EMAIL_SHOP, null, "service")).toBeNull()
  })
})

describe("quote follow-ups", () => {
  const quote = (days: number, extra: Row = {}) => ({ id: "q1", shop_id: "shop", customer_id: "dana", lead_id: "lead", status: "sent", sent_at: ago(days), public_token: "tok-123", valid_until: null, customers: DANA, ...extra })
  beforeEach(() => { h.rows.automations = on("quote_followup") })
  it("an email-only shop follows up by email, waiting for approval even on autopilot", async () => {
    h.rows.quotes = [quote(3)]
    await sweep(EMAIL_SHOP)
    expect(cards()).toHaveLength(1)
    expect(cards()[0]).toMatchObject({ action_type: "send_email", payload: { to_email: DANA.email, subject: "Your quote from Shine Co", quote_id: "q1", category: "transactional", follow_up: true, service_proof: "proof" } })
    expect(cards()[0].payload.body).toContain("https://app.gradia.test/q/tok-123")
  })
  it("a later nudge goes by text only with a yes to offers; without one it goes by email", async () => {
    h.rows.quotes = [quote(6)]
    await sweep(TEXT_SHOP)
    expect(cards()[0].action_type).toBe("send_email")
    h.inserted = []
    h.rows.customer_channel_permissions = [yes("sms")]
    h.rows.automations = on("quote_followup").map((a) => ({ ...a, mode: "approval" }))
    await sweep(TEXT_SHOP)
    expect(cards()[0]).toMatchObject({ action_type: "send_sms", payload: { category: "marketing" } })
  })
  it("leaves alone a quote that is old, expired, answered, or already has a card waiting", async () => {
    for (const q of [quote(1), quote(3, { valid_until: "2026-12-01" })]) { h.rows.quotes = [q]; await sweep(EMAIL_SHOP) }
    h.rows.quotes = [quote(3)]
    h.rows.interactions = [{ id: "i", shop_id: "shop", customer_id: "dana", role: "customer", occurred_at: ago(1) }]
    await sweep(EMAIL_SHOP)
    h.rows.interactions = []
    h.rows.pending_actions = [{ id: "p", status: "pending", action_type: "send_email", payload: { customer_id: "dana", source: "operator_propose" } }]
    await sweep(EMAIL_SHOP)
    expect(cards()).toEqual([])
  })
})

describe("after the job", () => {
  const done = { shop_id: "shop", customer_id: "dana", occurred_at: ago(1), role: "system", metadata: { kind: "job_status", to: "completed", appointment_id: "job" } }
  beforeEach(() => {
    h.rows.interactions = [done]
    h.rows.appointments = [{ id: "job", shop_id: "shop", customer_id: "dana", vehicle_id: "car", service_ids: ["coat"], service_name: "Ceramic coating", scheduled_at: ago(1), status: "completed" }]
    h.rows.services = [{ id: "coat", name: "Ceramic coating", category: "protection" }]
    h.rows.vehicles = [{ id: "car", shop_id: "shop", maintenance_schedule: [], customers: DANA }]
  })
  it("a completed job sets the next-service date even with every follow-up off", async () => {
    h.rows.automations = []
    await sweep(EMAIL_SHOP)
    expect(h.updated.find(([t]) => t === "vehicles")?.[1]).toMatchObject({ maintenance_schedule: [{ service_id: "coat", interval_months: 12 }] })
    expect(cards()).toEqual([])
  })
  it("the thank-you is a plain service email; the review request carries the unsubscribe footer", async () => {
    h.rows.automations = on("job_completed")
    await sweep(EMAIL_SHOP)
    expect(cards()[0].payload).toMatchObject({ category: "transactional", appointment_id: "job" })
    expect(cards()[0].payload).not.toHaveProperty("follow_up")
    h.inserted = []
    h.rows.automations = on("review_request")
    await sweep(EMAIL_SHOP)
    expect(cards()[0].payload).toMatchObject({ follow_up: true, subject: "How did we do?" })
    expect(cards()[0].payload.body).toContain("https://g.page/r/x/review")
  })
  it("invites them back when the service is due, only with a yes and nothing booked", async () => {
    h.rows.interactions = []
    h.rows.appointments = []
    h.rows.automations = on("service_due")
    h.rows.vehicles[0].maintenance_schedule = [{ service_id: "coat", interval_months: 12, next_due_at: ago(-7) }]
    await sweep(EMAIL_SHOP)
    expect(cards()).toEqual([])
    h.rows.customer_channel_permissions = [yes("email")]
    await sweep(EMAIL_SHOP)
    expect(cards()[0]).toMatchObject({ action_type: "send_email", payload: { category: "marketing", subject: "Your Ceramic coating is due" } })
    h.inserted = []
    h.rows.appointments = [{ id: "next", customer_id: "dana", scheduled_at: ago(-3) }]
    await sweep(EMAIL_SHOP)
    expect(cards()).toEqual([])
  })
})

describe("closing out a past job", () => {
  const row = (over: Partial<PastJobRow>): PastJobRow => ({ id: "j", scheduled_at: ago(1), duration_minutes: 120, service_name: "Detail", internal_note: null, status: "booked", customer: { name: "Dana" }, ...over })
  it("asks only once the visit is over, newest first, and never about blocked time", () => {
    const jobs = pastUnfinishedJobs([row({ id: "old", scheduled_at: ago(5) }), row({ id: "new" }), row({ id: "running", scheduled_at: new Date(NOW.getTime() - 3_600_000).toISOString() }), row({ id: "block", internal_note: "[block-time]" })], NOW)
    expect(jobs.map((j) => j.id)).toEqual(["new", "old"])
  })
  it("finishes a job left on any step, and refuses one that hasn't started", async () => {
    h.rows.appointments = [{ id: "j", shop_id: "shop", customer_id: "dana", scheduled_at: ago(1), status: "booked" }]
    expect(await finishPastJob(db, "shop", "j", NOW)).toEqual({ ok: true, status: "completed" })
    expect(h.updated[0]).toMatchObject(["appointments", { status: "completed" }])
    h.rows.appointments[0].scheduled_at = ago(-1)
    expect(await finishPastJob(db, "shop", "j", NOW)).toMatchObject({ ok: false })
  })
})

describe("messages the world has overtaken", () => {
  const T = STRINGS.pages.approvals.stale
  const why = (payload: Row) => staleMessageReason(db, "shop", payload, NOW)
  it("a reminder for a job that started, moved or was canceled is not sent", async () => {
    const reminder = { source: "appointment_reminder", appointment_id: "job", iso_start_time: ago(-1) }
    h.rows.appointments = [{ id: "job", scheduled_at: ago(-1) }]
    expect(await why(reminder)).toBeNull()
    h.rows.appointments[0].scheduled_at = ago(-2)
    expect(await why(reminder)).toBe(T.jobMoved)
    h.rows.appointments[0].scheduled_at = ago(0.1)
    expect(await why(reminder)).toBe(T.jobStarted)
    h.rows.appointments = []
    expect(await why(reminder)).toBe(T.jobGone)
    h.fail = "appointments"
    expect(await why(reminder)).toBe(T.unread)
  })
  it("a quote follow-up stops once they answer the quote or write back", async () => {
    const nudge = { source: "automation:quote_followup", quote_id: "q", drafted_at: ago(1) }
    h.rows.quotes = [{ id: "q", status: "viewed", valid_until: null, customer_id: "dana" }]
    expect(await why(nudge)).toBeNull()
    h.rows.interactions = [{ id: "i", customer_id: "dana", role: "customer", occurred_at: ago(0.5) }]
    expect(await why(nudge)).toBe(T.wroteBack)
    h.rows.quotes[0].status = "accepted"
    expect(await why(nudge)).toBe(T.quoteAnswered)
  })
})

describe("the address and unsubscribe link", () => {
  const id = "00000000-0000-4000-8000-000000000001"
  const shop = (settings: Row) => ({ id: "shop", name: "Shine Co", settings })
  it("goes on offers and check-ins, not on answers or booking mail", () => {
    expect(needsFooter({ category: "marketing" }, false)).toBe(true)
    expect(needsFooter({ category: "transactional", follow_up: true }, false)).toBe(true)
    expect(needsFooter({ category: "marketing" }, true)).toBe(false)
    expect(needsFooter({ category: "transactional" }, false)).toBe(false)
  })
  it("needs a real address, and holds the email without one or once they unsubscribed", async () => {
    expect(cleanMailingAddress("PO Box 123\nSalem, OR 97301")).toBe("PO Box 123, Salem, OR 97301")
    for (const bad of ["Salem", "no number here at all", "https://x.test/123456"]) expect(cleanMailingAddress(bad)).toBeNull()
    expect(await followUpFooter(db, shop({}), id, DANA.email)).toMatchObject({ ok: false })
    const ok = await followUpFooter(db, shop({ mailing_address: "PO Box 123, Salem, OR 97301" }), id, DANA.email)
    expect(ok).toMatchObject({ ok: true, footer: expect.stringContaining(`https://app.gradia.test/u/${id}`) })
    h.rows.marketing_email_stops = [{ shop_id: "shop", destination: DANA.email }]
    expect(await followUpFooter(db, shop({ mailing_address: "PO Box 123, Salem, OR 97301" }), id, DANA.email)).toMatchObject({ ok: false })
  })
  it("opening the page only asks; the token must be a message id", () => {
    const html = renderToStaticMarkup(<UnsubscribePanel token={id} shopName="Shine Co" />)
    expect(html).toContain("Stop follow-up and offer emails from Shine Co?")
    expect(isMessageId(id)).toBe(true)
    expect(isMessageId("../x")).toBe(false)
  })
})

describe("win back", () => {
  it("lists quiet customers, invites only a yes, and says why for the rest", async () => {
    h.rows.customers = [
      { ...DANA, do_not_contact: false, sms_opted_out_at: null, last_visit_at: ago(300), last_service_at: null, last_transaction_at: null },
      { id: "recent", name: "R", phone: null, email: "r@example.com", do_not_contact: false, sms_opted_out_at: null, last_visit_at: ago(20), last_service_at: null, last_transaction_at: null },
    ]
    h.rows.appointments = [{ customer_id: "dana", service_name: "Full detail", scheduled_at: ago(300) }]
    const load = () => loadQuietCustomers(db, { ...EMAIL_SHOP, timezone: null } as never, undefined, NOW)
    expect(await load()).toMatchObject([{ id: "dana", lastService: "Full detail", route: null, why: "no_yes" }])
    h.rows.customer_channel_permissions = [yes("email")]
    expect(await load()).toMatchObject([{ id: "dana", route: { channel: "email" }, why: null }])
    h.rows.interactions = [{ customer_id: "dana", role: "gradia", occurred_at: ago(5) }]
    expect(await load()).toMatchObject([{ why: "recent" }])
    h.fail = "customers"
    expect(await load()).toBeNull()
  })
})
