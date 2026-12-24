import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { UsageState } from "@/app/actions/billing"

const billing = vi.hoisted(() => ({ getUsageState: vi.fn() }))
const buying = vi.hoisted(() => ({ choosePackage: vi.fn(), buyPack: vi.fn(), openBillingPortal: vi.fn() }))
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock("@/app/actions/billing", () => billing)
vi.mock("@/app/actions/packages", () => buying)
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { redirect } from "next/navigation"

import BillingPage from "@/app/billing/page"
import { STRINGS } from "@/lib/strings"

const s = STRINGS.pages.billing
const T = STRINGS.packages

const usage = (over: Partial<UsageState> = {}): UsageState => ({
  plan: "active",
  tier: "core",
  managed: true,
  voiceAddon: false,
  credits: { used: 40, allowance: 4000, remaining: 3960, warn: false, over: false },
  minutes: { used: 0, allowance: 0, remaining: 0, warn: false, over: false },
  human: { texts: 990, emails: 3960, calls: null },
  ...over,
})

const page = async (params: Record<string, string | string[] | undefined> = {}) =>
  renderToStaticMarkup(await BillingPage({ searchParams: Promise.resolve(params) }))
const esc = (text: string) => text.replace(/'/g, "&#x27;")

beforeEach(() => {
  for (const fn of [...Object.values(billing), ...Object.values(buying)]) fn.mockReset()
  billing.getUsageState.mockResolvedValue(usage())
})
afterEach(() => vi.unstubAllEnvs())

describe("/billing (server render)", () => {
  it("shows the two packages on sale, reads once and buys nothing", async () => {
    const html = await page()
    for (const price of ["$199", "$499"]) expect(html).toContain(price)
    expect(html).not.toContain("$999")
    expect(html).toContain("Everything in Core, plus:")
    expect(html).toContain("For a small shop")
    expect(html).toContain("For a mid-size shop")
    expect(billing.getUsageState).toHaveBeenCalledTimes(1)
    for (const fn of Object.values(buying)) expect(fn).not.toHaveBeenCalled()
  })

  it("keeps a level-1 heading and a visible way back to the dashboard", async () => {
    const html = await page()
    expect(html).toMatch(/<h1[^>]*>Package and billing<\/h1>/)
    const back = html.match(/<a([^>]*)>Back to dashboard<\/a>/)
    expect(back?.[1]).toContain('href="/dashboard"')
    expect(back?.[1]).toMatch(/class="[^"]*min-h-11/)
  })

  it("says so while checkout is closed", async () => {
    vi.stubEnv("GRADIA_CHECKOUT", "")
    expect(await page()).toContain(esc(T.notOpen))
  })

  it("framework redirects (signed out, no workspace) still propagate", async () => {
    billing.getUsageState.mockImplementation(async () => redirect("/onboarding"))
    await expect(page()).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") })
  })

  it("marks the shop's own package only when it is paid and readable", async () => {
    expect(await page()).toContain(T.current)
    billing.getUsageState.mockResolvedValue(usage({ plan: "past_due" }))
    const late = await page()
    expect(late).not.toContain(`>${T.current}<`)
    expect(late).toContain(esc(T.pastDue))
    billing.getUsageState.mockRejectedValue(new Error("db down"))
    expect(await page()).not.toContain(`>${T.current}<`)
  })

  it("usage is separate from the package and is not called a charge", async () => {
    const html = await page()
    const section = html.slice(html.indexOf('data-testid="billing-usage"'))
    expect(section).toContain(s.usage.heading)
    expect(section).toContain("3,960 of 4,000 credits")
    expect(section).toContain("not a bill")
  })

  it("an unreadable or zero allowance never renders as zero usage", async () => {
    for (const read of [
      () => billing.getUsageState.mockRejectedValue(new Error("db down")),
      () => billing.getUsageState.mockResolvedValue(usage({ plan: "free", credits: { used: 0, allowance: 0, remaining: 0, warn: false, over: false } })),
      () => billing.getUsageState.mockResolvedValue(usage({ credits: { used: 0, allowance: 0, remaining: 0, warn: false, over: false } })),
    ]) {
      read()
      const html = await page()
      expect(html).toContain('data-testid="billing-usage-unavailable"')
      expect(html).not.toContain("0 of 0 credits")
    }
  })

  it("coming back from checkout is a thank-you, never proof of payment", async () => {
    billing.getUsageState.mockResolvedValue(usage({ plan: "free" }))
    const html = await page({ checkout: "done" })
    expect(html).toContain(esc(T.thanks))
    expect(html).not.toContain(`>${T.current}<`)
  })

  it("running low points to the next package", async () => {
    billing.getUsageState.mockResolvedValue(usage({ credits: { used: 3400, allowance: 4000, remaining: 600, warn: true, over: false } }))
    const html = await page()
    expect(html).toContain('href="#growth"')
    expect(html).toContain(T.moveTo("Growth"))
  })
})
