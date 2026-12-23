import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ rows: {} as Record<string, Record<string, unknown>[]>, inquiry: null as string | null, inserted: [] as [string, Record<string, unknown>][] }))
import { runAutomationForTarget, type AutomationConfig } from "@/lib/automations"
import { issueServiceProof, servicePayload, verifyServiceProof } from "@/lib/service-purpose"

const SHOP = "00000000-0000-4000-8000-000000000001", CUSTOMER = "00000000-0000-4000-8000-000000000002"
const FLOW = "00000000-0000-4000-8000-000000000003", CALL = "00000000-0000-4000-8000-000000000004", JOB = "00000000-0000-4000-8000-000000000005"
const phone = "+15035550101"
const db = {
  rpc: async (name: string, args: Record<string, unknown>) => {
    if (name !== "inquiry_reply_evidence") return { data: null, error: null }
    const match = args.p_customer === CUSTOMER && args.p_destination === phone && (!args.p_workflow || args.p_workflow === h.inquiry)
    return { data: match ? h.inquiry : null, error: null }
  },
  from: (table: string) => {
    let rows = [...(h.rows[table] ?? [])]
    const q: Record<string, unknown> = {}
    for (const m of ["select", "neq", "limit", "order", "update", "in"]) q[m] = () => q
    q.eq = (col: string, v: unknown) => ((rows = rows.filter((r) => !(col in r) || r[col] === v)), q)
    q.insert = (row: Record<string, unknown>) => (h.inserted.push([table, row]), (rows = [{ id: `new-${table}` }]), q)
    q.maybeSingle = q.single = async () => ({ data: rows[0] ?? null, error: null })
    q.then = (resolve: (r: unknown) => unknown) => resolve({ data: rows, error: null })
    return q
  },
} as never
const shop = { id: SHOP, owner_id: "owner", name: "Demo Detail", plan: "active", voice_addon: false, credit_period_start: null } as never
const config = (key: AutomationConfig["key"]): AutomationConfig => ({ key, automationId: "auto", enabled: true, mode: "approval", template: "", config: {} })
const target = { customerId: CUSTOMER, toPhone: phone, customerName: "Ada", body: "Hi Ada", triggerRef: "ref", reason: "r", category: "transactional" as const }
const staged = () => h.inserted.filter(([t]) => t === "pending_actions").map(([, row]) => row.payload as Record<string, unknown>)
const message = { shopId: SHOP, customerId: CUSTOMER, channel: "sms" as const, destination: phone, body: "Hi Ada" }

beforeAll(() => vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-unit-signing-material"))
afterAll(() => vi.unstubAllEnvs())
beforeEach(() => {
  h.inquiry = null
  h.inserted = []
  h.rows = {
    appointments: [{ id: JOB, shop_id: SHOP, customer_id: CUSTOMER }],
    call_records: [{ id: CALL, shop_id: SHOP, customer_id: CUSTOMER, started_at: new Date(Date.now() - 60_000).toISOString() }],
  }
})

describe("automated service texts carry proof the send step accepts", () => {
  it("a job thank-you is bound to its job, a missed call text to its call", async () => {
    for (const about of [{ appointmentId: JOB }, { callRecordId: CALL }]) {
      h.inserted = []
      expect(await runAutomationForTarget(db, shop, config("job_completed"), { ...target, ...about })).toEqual({ ok: true, status: "staged" })
      expect(await verifyServiceProof(db, message, staged()[0].service_proof)).toBe(true)
    }
  })
  it("a new lead text is bound to the inquiry they sent with that number", async () => {
    h.inquiry = FLOW
    expect(await runAutomationForTarget(db, shop, config("new_lead_instant"), target)).toEqual({ ok: true, status: "staged" })
    expect(await verifyServiceProof(db, message, staged()[0].service_proof)).toBe(true)
    // Another number, another customer or an edited message is not what they asked for.
    for (const patch of [{ destination: "+15035550199" }, { customerId: "00000000-0000-4000-8000-00000000000f" }, { body: "Buy now" }]) expect(await verifyServiceProof(db, { ...message, ...patch }, staged()[0].service_proof)).toBe(false)
  })
  it("makes no draft, and spends no run, when nothing shows they asked", async () => {
    expect(await runAutomationForTarget(db, shop, config("new_lead_instant"), target)).toEqual({ ok: true, status: "skipped_unverified" })
    h.rows.call_records[0].started_at = new Date(Date.now() - 49 * 3_600_000).toISOString()
    expect(await runAutomationForTarget(db, shop, config("missed_call_textback"), { ...target, callRecordId: CALL })).toEqual({ ok: true, status: "skipped_unverified" })
    expect(h.inserted).toEqual([])
  })
  it("an inquiry never excuses other automations, and a call never allows an email", async () => {
    h.inquiry = FLOW
    expect(await runAutomationForTarget(db, shop, config("missed_call_textback"), target)).toMatchObject({ status: "skipped_unverified" })
    expect((await servicePayload(db, SHOP, { ...message, to_phone: phone, customer_id: CUSTOMER, category: "transactional", source: "operator_propose", inquiry_id: FLOW })).service_proof).toBeNull()
    expect(await issueServiceProof(db, { ...message, channel: "email", destination: "a@example.test" }, { kind: "call", id: CALL })).toBeNull()
  })
  it("marketing drafts stay marketing: no proof is attached", async () => {
    await runAutomationForTarget(db, shop, config("lead_revival"), { ...target, category: "marketing", appointmentId: JOB })
    expect(staged()[0]).toMatchObject({ category: "marketing" })
    expect(staged()[0]).not.toHaveProperty("service_proof")
  })
})
