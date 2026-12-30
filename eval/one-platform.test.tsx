import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
const mail = vi.hoisted(() => ({ people: 1, config: vi.fn(), send: vi.fn(), limit: vi.fn(), rpc: vi.fn() }))
vi.mock("@/lib/notification-email-provider", () => ({ managerNotificationConfig: mail.config, sendManagerNotification: mail.send }))
vi.mock("@/lib/rate-limit", async (original) => ({ ...(await original<typeof import("@/lib/rate-limit")>()), checkRateLimit: mail.limit }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "owner" } }, error: null }) }, rpc: mail.rpc, from: (table: string) => { const q: Record<string, unknown> = {}; for (const m of ["select", "eq"]) q[m] = () => q; q.maybeSingle = async () => ({ data: { plan: "active", tier: "core" }, error: null }); q.then = (r: (v: unknown) => unknown) => r({ count: table === "shop_memberships" ? mail.people : 0, error: null }); return q } }) }))

import { runTeamCommand } from "@/app/actions/team"
import { accessFrom, TeamPanel, type TeamData } from "@/app/team/team-panel"
import { CampaignCard } from "@/components/gradia/campaign-card"
import { LeadPageForm } from "@/components/gradia/lead-page-form"
import { resolveFreeformAudience } from "@/lib/agent-audience"
import { groupCampaigns, runCampaign } from "@/lib/campaigns"
import { menuEstimate } from "@/lib/delegated-approvals"
import { leadPageForm, loadLeadPage } from "@/lib/lead-page"
import { runOwnerTool } from "@/lib/owner-agent"
import { publicFormInstallSnippet } from "@/lib/public-form-install"
import { publicFormSubmissionSchema } from "@/lib/public-form-intake"
import { matchMenuServices } from "@/lib/quotes"
import { STRINGS } from "@/lib/strings"
import { isSuperTool, runSuperTool, SUPER_REPLACES, SUPER_STAGING, superToolDefinitions, type SuperPerson } from "@/lib/super-agent"
import { groupTeamJobs } from "@/lib/team-jobs"
import { canOpenTeamApprovals, presetFor, ROLE_PRESETS, teamCommandSchema, type TeamWorkspace } from "@/lib/team-permissions"

type Row = Record<string, unknown>
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const NOW = new Date("2026-12-22T18:00:00Z") // Tuesday, 10:00 in Los Angeles
const h = { rows: {} as Record<string, Row[]>, fail: null as string | null, intake: null as unknown }
const db = {
  rpc: async (name: string) => (name === "list_lead_intake_review" ? { data: h.intake, error: null } : { data: null, error: null }),
  from(table: string) {
    let rows = [...(h.rows[table] ?? [])]
    const q: Record<string, unknown> = {}
    const keep = (fn: (r: Row) => boolean) => ((rows = rows.filter(fn)), q)
    for (const m of ["select", "order", "limit", "gt", "lte"]) q[m] = () => q
    q.eq = (c: string, v: unknown) => keep((r) => r[c] === undefined || r[c] === v)
    q.neq = (c: string, v: unknown) => keep((r) => r[c] !== v)
    q.in = (c: string, v: unknown[]) => keep((r) => r[c] === undefined || v.includes(r[c]))
    q.is = (c: string, v: unknown) => keep((r) => (r[c] ?? null) === v)
    q.not = (c: string) => keep((r) => r[c] === undefined || r[c] !== null)
    q.gte = (c: string, v: string) => keep((r) => r[c] === undefined || Date.parse(String(r[c])) >= Date.parse(v))
    q.lt = (c: string, v: string) => keep((r) => r[c] === undefined || Date.parse(String(r[c])) < Date.parse(v))
    q.or = (terms: string) => keep((r) => terms.split(",").some((t) => { const [col, , like] = t.split("."); return String(r[col] ?? "").toLowerCase().includes(like.replaceAll("%", "").toLowerCase()) }))
    const done = () => (h.fail === table ? { data: null, error: { message: "unread" } } : { data: rows, error: null })
    q.maybeSingle = q.single = async () => { const r = done(); return { data: r.data?.[0] ?? null, error: r.error } }
    q.then = (resolve: (r: unknown) => unknown) => resolve(done())
    return q
  },
} as never
const shop = { id: ID(9), name: "Shine Co", timezone: "America/Los_Angeles", settings: {}, simulation_mode: false } as never
const SAM: SuperPerson = { id: "sam", name: "Sam Carter", phone: "+15035550142", email: null, vehicle: "2018 Ford F-150" }

describe("Super Agent", () => {
  let staged: [string, Row][]
  let people: SuperPerson[]
  const run = async (name: string, input: unknown = {}) => {
    if (!isSuperTool(name)) throw new Error(name)
    const r = await runSuperTool({ supabase: db, shop, ownerId: "owner" }, { findCustomers: async () => people, describe: (p) => p.name, stage: async (t, p) => (staged.push([t, p]), true) }, name, input, NOW)
    return { ...r, data: JSON.parse(r.content) }
  }
  const job = (over: Row = {}): Row => ({ id: "j1", customer_id: "sam", vehicle_id: null, quote_id: null, service_name: "Full detail", scheduled_at: "2026-12-24T22:00:00Z", duration_minutes: 120, status: "booked", quoted_amount_cents: 25_000, internal_note: null, ...over })
  beforeEach(() => {
    staged = []
    people = [SAM]
    h.fail = null
    h.rows = {
      customers: [{ id: "sam", name: "Sam Carter" }],
      services: [
        { name: "Full detail", price_cents: 25_000, base_price_by_size: null, duration_minutes: 120 },
        { name: "Full detail + ceramic", price_cents: 120_000, base_price_by_size: null, duration_minutes: 480 },
        { name: "Tint", price_cents: 40_000, base_price_by_size: null, duration_minutes: 180 },
      ],
    }
  })

  it("says who, when on the shop's clock, how much and who's doing it", async () => {
    h.rows.appointments = [job(), job({ id: "j2", quoted_amount_cents: null, scheduled_at: "2026-12-26T18:00:00Z" }), job({ id: "b", customer_id: null, internal_note: "[block-time]" })]
    h.rows.shop_memberships = [{ id: "m1", display_name: "Mia" }]
    h.rows.shop_assignments = [{ member_id: "m1", appointment_id: "j1" }]
    const { data } = await run("schedule")
    expect(data.jobs[0]).toMatchObject({ customer: "Sam Carter", service: "Full detail", price: "$250", assigned_to: ["Mia"] })
    expect(data.jobs[0].when).toContain("2:00")
    expect(data.totals).toEqual({ jobs: 2, agreed_price: "$250", jobs_without_a_price: 1, jobs_with_nobody_assigned: 1, jobs_per_person: { Mia: 1 } })
  })
  it("adds up money by the shop's days and never calls it cash", async () => {
    // 11 PM on the 31st at the shop is already January in UTC.
    h.rows.appointments = [job({ status: "completed", scheduled_at: "2027-01-01T07:00:00Z" }), job({ id: "j2", status: "completed", scheduled_at: "2027-01-01T09:00:00Z" }), job({ id: "j3" })]
    const { data } = await run("job_money", { from_day: "2026-12-01", to_day: "2026-12-31" })
    expect(data).toMatchObject({ jobs: 1, total: "$250", counted: "jobs marked done" })
    expect(data.meaning).toContain("isn't money collected")
    expect((await run("job_money", { from_day: "2026-12-31", to_day: "2026-12-01" })).data.blocked).toBeTruthy()
  })
  it("reports a failed read as a failure, never as an empty shop", async () => {
    h.fail = "appointments"
    const r = await run("schedule")
    expect(r.isError).toBe(true)
    expect(r.data.error).toContain("could not be read")
  })
  it("counts open quotes without guessing a range or counting expired ones", async () => {
    h.rows.quotes = [
      { customer_id: "sam", total_cents: 90_000, is_range: false, sent_at: "2026-12-19T18:00:00Z", viewed_at: null, valid_until: null, status: "sent" },
      { customer_id: "sam", total_cents: 10, is_range: true, sent_at: null, viewed_at: null, valid_until: "2026-12-22", status: "viewed" },
      { customer_id: "sam", total_cents: 50_000, is_range: false, sent_at: null, viewed_at: null, valid_until: "2026-12-21", status: "sent" },
    ]
    expect((await run("open_quotes")).data).toMatchObject({ count: 2, total: "$900", price_ranges_left_out_of_the_total: 1, expired: 1, quotes: [{ customer: "Sam Carter", days_since_sent: 3 }, {}] })
  })

  it("prepares a quote at the exact menu price and links the one open lead", async () => {
    h.rows.leads = [{ id: "lead", customer_id: "sam", quote_id: null, status: "new" }]
    const { data } = await run("propose_quote", { customer_query: "sam", services: ["full detail", "Tint"] })
    expect(data).toMatchObject({ ready_for_approval: 1, total: "$650" })
    expect(staged).toEqual([["create_quote", expect.objectContaining({ services: ["Full detail", "Tint"], customer_id: "sam", lead_id: "lead", phone: SAM.phone })]])
  })
  it.each([
    [["Wash"], "isn't on the menu"],
    [["detail"], "more than one service"],
  ])("asks instead of guessing a price: %s", async (services, why) => {
    expect((await run("propose_quote", { customer_query: "sam", services })).data.blocked).toContain(why)
    expect(staged).toEqual([])
  })
  it("quotes someone who is still only a lead, and asks when two match", async () => {
    people = []
    h.rows.leads = [{ id: "l1", customer_id: null, quote_id: null, customer_name: "Dana Webb", phone: "+15035550111", car_info: "Audi Q5", status: "new" }]
    expect((await run("propose_quote", { customer_query: "dana", services: ["Tint"] })).data.for).toBe("Dana Webb")
    expect(staged[0][1]).toMatchObject({ lead_id: "l1", car_info: "Audi Q5" })
    staged = []
    h.rows.leads.push({ id: "l2", customer_id: null, quote_id: null, customer_name: "Dana Cole", phone: "+15035550112", car_info: null, status: "new" })
    expect((await run("propose_quote", { customer_query: "dana", services: ["Tint"] })).data.candidates).toHaveLength(2)
    expect(staged).toEqual([])
  })

  it("prepares a move on the shop's clock, and only for one clear booking", async () => {
    h.rows.appointments = [job()]
    const { data } = await run("change_booking", { customer_query: "sam", change: "move", new_time: "2026-12-26T14:00" })
    expect(data.new_time).toContain("2:00")
    expect(staged).toEqual([["reschedule_appointment", expect.objectContaining({ appointment_id: "j1", iso_new_start_time: "2026-12-26T22:00:00.000Z", current_scheduled_at: "2026-12-24T22:00:00Z" })]])
    staged = []
    h.rows.appointments.push(job({ id: "j2", scheduled_at: "2026-12-28T18:00:00Z" }))
    expect((await run("change_booking", { customer_query: "sam", change: "cancel" })).data.bookings).toHaveLength(2)
    expect(staged).toEqual([])
    await run("change_booking", { customer_query: "sam", change: "cancel", job_day: "2026-12-28" })
    expect(staged).toEqual([["cancel_appointment", expect.objectContaining({ appointment_id: "j2" })]])
    expect(staged[0][1]).not.toHaveProperty("iso_new_start_time")
  })
  it("reads the whole shop with the owner's own access, which can't open the intake table", async () => {
    h.fail = "lead_workflows"
    h.rows.shops = [{ name: "Shine Co", timezone: "America/Los_Angeles" }]
    h.rows.appointments = [job()]
    h.rows.pending_actions = [{ id: "p", action_type: "send_sms", payload: { customer_name: "Sam Carter", reason: "Asked a question" }, created_at: "2026-12-22T17:00:00Z", status: "pending" }]
    h.intake = { total: 1, items: [{ id: ID(1), channel: "website_form", provider: "gradia", state: "identity_review", revision: 1, event_count: 1, last_received_at: "2026-12-22T17:30:00Z", payload: {} }] }
    const { data, isError } = await run("business_today")
    expect(isError).toBeFalsy()
    expect(data).toMatchObject({ waiting_for_your_approval: [{ for: "Sam Carter" }], new_inquiries_to_sort: [{ channel: "website_form" }], jobs: [{ customer: "Sam Carter" }] })
    h.intake = null
    expect((await run("business_today")).isError).toBe(true)
  })
  it("keeps the booking's own day when only a time is given", async () => {
    h.rows.appointments = [job()]
    const { data } = await run("change_booking", { customer_query: "sam", change: "move", new_time: "16:30" })
    expect(staged[0][1]).toMatchObject({ iso_new_start_time: "2026-12-25T00:30:00.000Z" })
    expect(data.moves_to_another_day).toBe(false)
  })
  it.each([[undefined], ["Saturday at 3pm"], ["2026-12-01T10:00"], ["99:99"]])("won't prepare a move to %s", async (new_time) => {
    h.rows.appointments = [job()]
    expect((await run("change_booking", { customer_query: "sam", change: "move", new_time })).data.blocked).toBeTruthy()
    expect(staged).toEqual([])
  })

  describe("switch", () => {
    afterEach(() => vi.unstubAllEnvs())
    const call = (over: object, name: string) => runOwnerTool({ supabase: db, shop: { ...(shop as object), ...over } as never, ownerId: "owner" }, { type: "tool_use", id: "t", name, input: {} } as never)
    it("does nothing until it is turned on", async () => {
      expect((await call({}, "business_today")).content).toContain("Unknown tool")
    })
    it("prepares nothing while Shadow Mode is on", async () => {
      vi.stubEnv("GRADIA_SUPER_AGENT", "true")
      for (const name of SUPER_STAGING) expect(JSON.parse((await call({ simulation_mode: true }, name)).content)).toMatchObject({ shadow_mode: true, staged: 0 })
    })
    it("has no tool that sends, charges or changes a record", () => {
      expect(superToolDefinitions().map((t) => t.name)).toEqual(["business_today", "schedule", "job_money", "open_quotes", "customer_history", "propose_quote", "change_booking", "remember"])
      expect([...SUPER_REPLACES]).toEqual(["upcoming_appointments", "revenue_in_window"])
    })
  })
})

describe("menu prices", () => {
  const menu = [{ name: "Full detail", price_cents: 25_000 }, { name: "Full detail + ceramic", price_cents: 120_000 }]
  it("charges for exactly the service named", () => {
    expect(matchMenuServices(menu, ["Full Detail "]).matched).toEqual([menu[0]])
    expect(matchMenuServices(menu, ["ceramic"]).matched).toEqual([menu[1]])
    expect(menuEstimate(["Full detail"], menu)).toBe(25_000)
    expect(menuEstimate(["Full detail", "Wash"], menu)).toBeNull()
    expect(menuEstimate([], menu)).toBeNull()
  })
})

describe("campaigns", () => {
  const msg = (id: string, over: Row = {}, row: Row = {}) => ({ id, action_type: "send_sms", status: "pending", payload: { category: "marketing", campaign_id: "c", body: `Hi ${id}`, customer_name: id, reason: "Win back", ...over }, ...row }) as never
  it("groups only offers prepared together, and keeps flagged drafts out of Send all", () => {
    const [c, ...rest] = groupCampaigns([msg("a"), msg("b", { verifier: { flagged: true } }), msg("d", {}, { status: "edit_requested" }), msg("e", { category: "transactional" }), msg("f", { campaign_id: null }), msg("g", { campaign_id: "alone" }), msg("i", {}, { action_type: "create_quote" })])
    expect(rest).toEqual([])
    expect(c.items.map((i: { id: string }) => i.id)).toEqual(["a", "b", "d"])
    expect(c.sendable.map((i: { id: string }) => i.id)).toEqual(["a"])
    expect(c).toMatchObject({ reason: "Win back", kind: "sms" })
  })
  it("sends one by one, keeps going past one refusal, and reports what didn't go", async () => {
    const sent: string[] = []
    const approve = vi.fn(async (id: string) => (id === "b" ? { ok: false as const, error: "No yes on file" } : { ok: true as const }))
    const result = await runCampaign(["a", "b", "c"], approve, { stopped: () => false, onSent: (id) => sent.push(id), onProgress: () => {} })
    expect(result).toEqual({ sent: 2, failed: 1, left: 0, stopped: false, reasons: ["No yes on file"] })
    expect(sent).toEqual(["a", "c"])
  })
  it("stops when asked, and when everyone is refused for the same reason", async () => {
    let n = 0
    const approve = vi.fn(async () => (n++, { ok: true as const }))
    expect(await runCampaign(["a", "b", "c"], approve, { stopped: () => n >= 1, onSent: () => {}, onProgress: () => {} })).toMatchObject({ sent: 1, left: 2, stopped: true })
    const refuse = vi.fn(async () => ({ ok: false as const, error: "Quiet hours" }))
    expect(await runCampaign(["a", "b", "c", "d", "e"], refuse, { stopped: () => false, onSent: () => {}, onProgress: () => {} })).toMatchObject({ sent: 0, failed: 3, left: 2 })
    expect(refuse).toHaveBeenCalledTimes(3)
  })
  it("shows real messages and asks before sending", () => {
    const [c] = groupCampaigns([msg("a"), msg("b"), msg("d")])
    const html = renderToStaticMarkup(<CampaignCard campaign={c as never} expanded={false} onToggle={() => {}} onSent={() => {}} />)
    expect(html).toContain("Hi a")
    expect(html).toContain("Send all 3")
    expect(html).not.toContain(STRINGS.pages.campaign.sure(3))
  })
  it("reaches only people whose yes covers that exact number", async () => {
    const customer = (id: string, phone: string) => ({ id, name: id, phone, email: `${id}@example.com`, do_not_contact: false, sms_opted_out_at: null, last_transaction_at: null })
    h.fail = null
    h.rows = {
      customers: [customer("yes", "+15035550101"), customer("never", "+15035550102"), customer("old-number", "+15035550103"), customer("someone-else", "+15035550104")],
      customer_channel_permissions: [
        { customer_id: "yes", destination: "+15035550101", channel: "sms", marketing_consent_at: "2026-01-01", suppressed_at: null },
        { customer_id: "old-number", destination: "+15035550199", channel: "sms", marketing_consent_at: "2026-01-01", suppressed_at: null },
        { customer_id: "not-them", destination: "+15035550104", channel: "sms", marketing_consent_at: "2026-01-01", suppressed_at: null },
        { customer_id: "yes", destination: "yes@example.com", channel: "email", marketing_consent_at: "2026-01-01", suppressed_at: null },
      ],
      marketing_email_stops: [{ destination: "yes@example.com" }],
    }
    const plan = { entity: "customers", channel: "sms", filters: {}, message_intent: "hi", max_recipients: 50, cooldown_days: 7 } as const
    const sms = await resolveFreeformAudience(db, shop, plan as never)
    expect(sms.targets.map((t) => t.customerId)).toEqual(["yes"])
    expect(sms.stats.skipped_no_permission).toBe(3)
    expect((await resolveFreeformAudience(db, shop, { ...plan, channel: "email" } as never)).targets).toEqual([])
    h.fail = "customer_channel_permissions"
    expect(await resolveFreeformAudience(db, shop, plan as never)).toMatchObject({ targets: [], blocked: expect.stringContaining("said yes") })
    h.fail = null
  })
})

describe("team", () => {
  const workspace = (role: "owner" | "manager" | "staff", capabilities: string[] = []) => ({ id: ID(1), name: "Shine Co", role, capabilities, location_id: ID(9) }) as TeamWorkspace
  const form = (entries: [string, string][]) => { const f = new FormData(); for (const [k, v] of entries) f.append(k, v); return f }
  it("gives each preset exactly the access it describes, all of it valid", () => {
    for (const p of ROLE_PRESETS) {
      const access = accessFrom(form([["preset", p.key], ["capabilities", "baseline.draft"]]))
      expect(access).toEqual({ role: p.role, capabilities: p.capabilities })
      expect(teamCommandSchema.safeParse({ operation: "invite", shopId: ID(1), email: "a@b.co", name: "A", ...access }).success).toBe(true)
      expect(presetFor(access)).toBe(p.key)
    }
    expect(ROLE_PRESETS.find((p) => p.key === "front_desk")!.capabilities).not.toContain("approvals.quotes")
  })
  it("adds the customer view a custom approval needs", () => {
    expect(accessFrom(form([["preset", "custom"], ["capabilities", "approvals.quotes"]]))).toEqual({ role: "manager", capabilities: ["crm.read", "approvals.quotes"] })
    expect(teamCommandSchema.safeParse({ operation: "invite", shopId: ID(1), email: "a@b.co", name: "A", role: "manager", capabilities: ["approvals.bookings"] }).success).toBe(false)
    expect(teamCommandSchema.safeParse({ operation: "invite", shopId: ID(1), email: "a@b.co", name: "A", role: "staff", capabilities: ["approvals.quotes", "crm.read"] }).success).toBe(false)
  })
  it("opens the approvals list for a manager with any approval, never for staff", () => {
    expect(canOpenTeamApprovals(workspace("manager", ["crm.read", "approvals.quotes"]))).toBe(true)
    expect(canOpenTeamApprovals(workspace("manager", ["crm.read"]))).toBe(false)
    expect(canOpenTeamApprovals(workspace("staff", ["crm.read", "approvals.quotes"]))).toBe(false)
  })
  it("puts today first, keeps unfinished work, drops finished work from other days", () => {
    const j = (id: string, scheduled_at: string, status = "booked") => ({ id, scheduled_at, status })
    const g = groupTeamJobs([j("later", "2026-12-24T18:00:00Z"), j("late-today", "2026-12-23T05:00:00Z"), j("done-today", "2026-12-22T17:00:00Z", "completed"), j("stuck", "2026-12-20T18:00:00Z", "in_progress"), j("old", "2026-12-20T18:00:00Z", "paid")], "America/Los_Angeles", NOW)
    expect([g.today, g.upcoming, g.earlier].map((l) => l.map((x) => x.id))).toEqual([["done-today", "late-today"], ["later"], ["stuck"]])
  })
  const data = (): TeamData => ({
    zone: "America/Los_Angeles",
    members: [{ id: ID(2), user_id: ID(3), display_name: "Olive", role: "owner", active: true, capabilities: [] }, { id: ID(4), user_id: ID(5), display_name: "Tess", role: "staff", active: true, capabilities: [] }],
    customers: [], assignments: [{ id: ID(6), member_id: ID(4), customer_id: null, appointment_id: ID(7) }], invitations: [], audit: [], notes: [],
    jobs: [{ id: ID(7), customer_id: ID(8), customer: { name: "Sam Carter", phone: "+15035550142" }, service_name: "Tint", scheduled_at: new Date().toISOString(), status: "checked_in", vehicle: "2018 Ford F-150" }],
  })
  it("shows a technician their job with one-tap progress and no people controls", () => {
    const html = renderToStaticMarkup(<TeamPanel workspace={workspace("staff")} data={data()} />)
    for (const text of ["Sam Carter · 2018 Ford F-150", "Start work", "tel:+15035550142"]) expect(html).toContain(text)
    for (const text of [STRINGS.pages.team.people, STRINGS.pages.team.invite, 'aria-pressed']) expect(html).not.toContain(text)
  })
  it("lets the owner assign anyone, and a manager only technicians", () => {
    const owner = renderToStaticMarkup(<TeamPanel workspace={workspace("owner")} data={data()} />)
    expect(owner.match(/aria-pressed/g)).toHaveLength(2)
    expect(owner).toContain('aria-pressed="true"')
    const manager = renderToStaticMarkup(<TeamPanel workspace={workspace("manager", ["crm.read", "assignments.manage"])} data={data()} />)
    expect(manager.match(/aria-pressed/g)).toHaveLength(1)
    expect(manager).not.toContain("Start work")
  })

  describe("invites", () => {
    const token = "a".repeat(64)
    const invite = () => runTeamCommand({ operation: "invite", shopId: ID(1), email: "tess@example.com", name: "Tess\r\nBcc: x", role: "staff", capabilities: [] })
    beforeEach(() => {
      vi.clearAllMocks()
      vi.stubEnv("GRADIA_DASHBOARD_URL", "https://app.example.com")
      mail.limit.mockResolvedValue({ allowed: true })
      mail.config.mockReturnValue({ from: "hello@example.com", apiKey: "k" })
      mail.rpc.mockImplementation(async (name: string) => ({ data: name === "team_workspaces" ? [workspace("owner")] : { id: ID(6), token }, error: null }))
    })
    afterEach(() => vi.unstubAllEnvs())
    it("emails the link after the # so it stays out of logs, on one line per value", async () => {
      mail.send.mockResolvedValue({ state: "accepted", providerId: "x" })
      expect(await invite()).toMatchObject({ ok: true, token, emailed: true })
      const sent = mail.send.mock.calls[0][0]
      expect(sent.recipient_email).toBe("tess@example.com")
      expect(sent.body).toContain(`https://app.example.com/join#${token}`)
      expect(sent.body).toContain("Hi Tess Bcc: x,")
      expect(sent.subject).not.toMatch(/[\r\n]/)
    })
    it("holds the whole team, and says it is full only at the very end", async () => {
      mail.people = 30
      expect(await invite()).toMatchObject({ ok: true })
      vi.clearAllMocks()
      mail.people = 100
      expect(await invite()).toEqual({ ok: false, message: STRINGS.packages.seatLimit })
      expect(mail.rpc).not.toHaveBeenCalledWith("team_invite", expect.anything())
      mail.people = 1
    })
    it.each([
      ["the sender isn't set up", () => mail.config.mockReturnValue(null)],
      ["too many were sent today", () => mail.limit.mockResolvedValue({ allowed: false })],
      ["the provider didn't confirm", () => mail.send.mockResolvedValue({ state: "unknown", providerId: null })],
    ])("still gives the owner the link when %s", async (_why, arrange) => {
      arrange()
      expect(await invite()).toMatchObject({ ok: true, token, emailed: false })
    })
  })
})

describe("lead page", () => {
  const formId = ID(20), origin = "https://app.example.com"
  it("loads only for a real page on Gradia's own address", async () => {
    const rpc = vi.fn(async () => ({ data: { shop_name: "Shine Co", services: ["Tint"] }, error: null }))
    expect(await loadLeadPage({ rpc } as never, formId, origin)).toEqual({ shopName: "Shine Co", services: ["Tint"] })
    expect(rpc).toHaveBeenCalledWith("public_lead_page", { p_form: formId, p_origin: origin })
    expect(await loadLeadPage({ rpc } as never, "nope", origin)).toBeNull()
    expect(await loadLeadPage({ rpc } as never, formId, "http://localhost:3000")).toBeNull()
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(await loadLeadPage({ rpc: async () => ({ data: null, error: null }) } as never, formId, origin)).toBeNull()
    expect(leadPageForm([{ allowed_origin: "https://shop.com" }], origin)).toBeUndefined()
  })
  it("asks only what intake accepts, and never shows offer wording that isn't approved", () => {
    const html = renderToStaticMarkup(<LeadPageForm formId={formId} shopName="Shine Co" services={["Tint"]} />)
    const names = [...html.matchAll(/ name="([a-z_]+)"/g)].map((m) => m[1]).filter((n) => n !== "gradia_check")
    const filled = Object.fromEntries(names.map((n) => [n, n === "email" ? "a@b.co" : "+15035550100"]))
    expect(publicFormSubmissionSchema.safeParse({ submission_id: ID(1), ...filled }).success).toBe(true)
    expect(html).not.toContain("marketing_opt_in")
  })
  it("refuses a bot that fills the box people can't see, on both forms", () => {
    expect(publicFormSubmissionSchema.safeParse({ submission_id: ID(1), email: "a@b.co", gradia_check: "https://spam" }).success).toBe(false)
    expect(publicFormInstallSnippet({ appOrigin: origin, formId })).toContain('name="gradia_check"')
  })
})
