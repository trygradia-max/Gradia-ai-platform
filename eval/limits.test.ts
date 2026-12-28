import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
const h = vi.hoisted(() => ({ shop: null as Record<string, unknown> | null, spent: 0, granted: 0, down: false, halted: false }))
vi.mock("@/lib/platform-limits", () => ({ platformStopped: async () => h.halted }))
vi.mock("@/app/actions/billing", () => ({}))
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ["select", "eq", "gte", "order", "range"]) q[m] = () => q
      q.maybeSingle = async () => ({ data: h.shop, error: null })
      q.then = (r: (v: unknown) => unknown) => r(h.down ? { data: null, error: { message: "down" } } : { data: [{ credits: table === "credit_grants" ? h.granted : h.spent }], error: null })
      return q
    },
  }),
}))

import { limitNotice } from "@/components/gradia/limit-notice"
import { runCampaign } from "@/lib/campaigns"
import { creditStop } from "@/lib/credits"
import { PACKAGES } from "@/lib/packages"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.packages
const session = {} as never

describe("the hard stop", () => {
  beforeEach(() => Object.assign(h, { shop: { id: "s", plan: "active", tier: "core", credit_period_start: "2026-12-01" }, spent: 0, granted: 0, down: false, halted: false }))
  it("lets the last credit through and nothing after it", async () => {
    h.spent = PACKAGES.core.credits - 4
    expect(await creditStop(session, "s", 4)).toBeNull()
    h.spent = PACKAGES.core.credits - 3
    expect(await creditStop(session, "s", 4)).toBe(T.outOfCredits)
    h.granted = 1_000
    expect(await creditStop(session, "s", 4)).toBeNull()
  })
  it("stops an unpaid shop, a daily halt, and anything it can't read", async () => {
    for (const plan of ["free", "past_due"]) {
      h.shop = { ...h.shop, plan }
      expect(await creditStop(session, "s")).toBe(T.inactive)
    }
    h.shop = { ...h.shop, plan: "active" }
    h.halted = true
    expect(await creditStop(session, "s")).toBe(T.platformStopped)
    h.halted = false
    h.down = true
    expect(await creditStop(session, "s")).toBe(T.limitUnreadable)
    h.shop = null
    expect(await creditStop(session, "s")).toBe(T.limitUnreadable)
  })
  it("a campaign that runs out stops instead of failing one by one", async () => {
    h.spent = PACKAGES.core.credits - 8
    const approve = vi.fn(async () => {
      const error = await creditStop(session, "s", 4)
      if (error) return { ok: false as const, error }
      h.spent += 4
      return { ok: true as const }
    })
    const run = await runCampaign(Array.from({ length: 50 }, (_, i) => String(i)), approve, { stopped: () => false, onSent: () => {}, onProgress: () => {} })
    expect(run).toMatchObject({ sent: 2, failed: 3, left: 45, reasons: [T.outOfCredits] })
  })
})

describe("no paid step without a stop in front of it", () => {
  // Calls that cost money: a model, a text, an email.
  const PAID = /\b(draft(Custom|Appointment|Booking|Review|Sms|Email)\w*|classify(Sms|Email)|planAgentFromProblem|summarizeFacts|streamOwnerAgent|streamBiAgent|runBiAgent|extractLeadFromRawText|transcribeAudio|parseWhisperIntent|suggestLesson|extractCustomerFromThread|parseVehicleWithLlm|sendOutboundSms|sendEmailMessage|previewFreeformPlan)\(/
  const STOP = /creditStop|checkFeatureAccess|precheckCredits|isOverCreditLimit/
  /** Files with a paid call and no stop of their own, and why that is right. */
  const REVIEWED: Record<string, string> = {
    "src/lib/review-request.ts": "called by agent-runtime, which checks first",
    "src/lib/agent-audience.ts": "previews; every caller checks first",
    "src/lib/bi-agent.ts": "the assistant itself; both chat routes check first",
    "src/lib/alerts.ts": "Gradia's own alerts to the founder",
    "src/app/api/cron/roi-receipt/route.ts": "Gradia's weekly note to a paying owner, one text",
  }
  it("every caller checks, or is on the reviewed list", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((p) => /\.tsx?$/.test(p)).map((p) => join("src", p).replace(/\\/g, "/"))
    const open = files.filter((file) => {
      const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
      const calls = code.split("\n").filter((line) => PAID.test(line) && !/\bfunction\b/.test(line))
      return calls.length > 0 && !STOP.test(code)
    })
    expect(open.sort()).toEqual(Object.keys(REVIEWED).sort())
  })
})

describe("the notice on every page", () => {
  const usage = (over: object = {}) => ({ plan: "active", tier: "growth", managed: true, voiceAddon: true, credits: { used: 10, allowance: 8000, remaining: 7990, warn: false, over: false }, minutes: { used: 0, allowance: 150, remaining: 150, warn: false, over: false }, human: { texts: 1997, emails: 0, calls: 50 }, ...over }) as never
  it("is quiet with room, warns when low, and says plainly when Gradia has stopped", () => {
    expect(limitNotice(usage())).toBeNull()
    expect(limitNotice(usage({ credits: { used: 6500, allowance: 8000, remaining: 1500, warn: true, over: false }, human: { texts: 375 } }))).toMatchObject({ stopped: false, title: T.lowTitle(375) })
    expect(limitNotice(usage({ credits: { used: 8000, allowance: 8000, remaining: 0, warn: true, over: true } }))).toMatchObject({ stopped: true, title: T.stoppedTitle })
    expect(limitNotice(usage({ minutes: { used: 150, allowance: 150, remaining: 0, warn: true, over: true } }))).toMatchObject({ title: T.minutesTitle })
    expect(limitNotice(usage({ plan: "past_due" }))).toMatchObject({ title: T.pausedTitle })
    // An unreadable ledger holds sending, but never claims the shop used everything.
    expect(limitNotice(usage({ credits: { used: Infinity, allowance: 8000, remaining: 0, warn: true, over: true } }))).toBeNull()
  })
})
