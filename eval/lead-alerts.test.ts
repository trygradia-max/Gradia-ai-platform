import type { SupabaseClient } from "@supabase/supabase-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { deliverLeadAlerts, leadAlertMessage, leadAlertsAvailable } from "@/lib/lead-alerts"

const job = {
  id: "00000000-0000-4000-8000-000000000001", shop_id: "00000000-0000-4000-8000-000000000002", shop_name: "Demo Detail",
  channel: "website_form" as const, recipient_email: "owner@example.test", sender_email: "alerts@example.test", attempts: 1,
}
const db = (rpc: ReturnType<typeof vi.fn>) => ({ rpc }) as unknown as SupabaseClient
/** One due alert, then none. */
const oneDue = (data: unknown = job) => {
  let given = false
  return vi.fn(async (name: string) => name === "finish_new_lead_alert" ? { data: true, error: null } : { data: given ? null : ((given = true), data), error: null })
}
beforeEach(() => {
  vi.stubEnv("GRADIA_MANAGER_EMAIL_DELIVERY", "enabled")
  vi.stubEnv("GRADIA_NOTIFICATION_PROVIDER", "resend")
  vi.stubEnv("GRADIA_NOTIFICATION_FROM", job.sender_email)
  vi.stubEnv("GRADIA_NOTIFICATION_API_KEY", "synthetic")
  vi.stubEnv("GRADIA_DASHBOARD_URL", "https://app.example.test/dashboard")
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe("new-lead alerts", () => {
  it.each(["GRADIA_MANAGER_EMAIL_DELIVERY", "GRADIA_NOTIFICATION_FROM", "GRADIA_NOTIFICATION_API_KEY", "GRADIA_DASHBOARD_URL"])("claims nothing without %s", async (key) => {
    vi.stubEnv(key, "")
    const rpc = vi.fn()
    expect(leadAlertsAvailable()).toBe(false)
    expect((await deliverLeadAlerts(db(rpc))).state).toBe("disabled")
    expect(rpc).not.toHaveBeenCalled()
  })
  it("sends one email, records it, and stops when nothing is due", async () => {
    const rpc = oneDue(), send = vi.fn<typeof fetch>(async () => new Response('{"id":"accepted-1"}'))
    vi.stubGlobal("fetch", send)
    expect(await deliverLeadAlerts(db(rpc))).toEqual({ state: "done", sent: 1, unsent: 0 })
    expect(send).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith("finish_new_lead_alert", { p_id: job.id, p_attempt: 1, p_outcome: "accepted", p_provider_id: "accepted-1" })
  })
  it("records an unclear result as unclear, without sending again", async () => {
    const rpc = oneDue(), send = vi.fn(async () => { throw new Error("offline") })
    vi.stubGlobal("fetch", send)
    expect(await deliverLeadAlerts(db(rpc))).toMatchObject({ sent: 0, unsent: 1 })
    expect(send).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith("finish_new_lead_alert", expect.objectContaining({ p_outcome: "unknown" }))
  })
  it("sends nothing for a malformed claim or a database error, and never throws", async () => {
    const send = vi.fn()
    vi.stubGlobal("fetch", send)
    for (const rpc of [oneDue({ ...job, sender_email: "other@example.test" }), oneDue({}), vi.fn(async () => ({ data: null, error: { code: "x" } })), vi.fn(async () => { throw new Error("offline") })]) {
      expect((await deliverLeadAlerts(db(rpc as never))).state).toBe("unavailable")
    }
    expect(send).not.toHaveBeenCalled()
  })
  it("links to the inquiry and keeps a shop name on one line", () => {
    const { subject, body } = leadAlertMessage({ ...job, shop_name: "Demo\r\nBcc: x@evil.test" }, "https://app.example.test")
    expect(subject).not.toMatch(/[\r\n]/)
    expect(body).toContain(`https://app.example.test/intake/${job.id}?shop=${job.shop_id}`)
  })
})
