import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { UsageState } from "@/app/actions/billing"
import {
  COMMERCIAL_CATALOG_VERSION,
  COMMERCIAL_PLAN_KEY,
  type CommercialBillingDto,
} from "@/lib/commercial-billing"

const actions = vi.hoisted(() => ({
  getCommercialBillingState: vi.fn(),
  requestFounderPilotCheckoutAction: vi.fn(),
  openCommercialBillingPortalAction: vi.fn(),
}))
const legacy = vi.hoisted(() => ({ getUsageState: vi.fn(), toggleVoiceAddon: vi.fn() }))
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}))
vi.mock("@/app/actions/commercial-billing", () => actions)
vi.mock("@/app/actions/billing", () => legacy)
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { redirect } from "next/navigation"

import BillingPage from "@/app/billing/page"
import { STRINGS } from "@/lib/strings"

const s = STRINGS.pages.billing

const ACTIVE: CommercialBillingDto = {
  state: "active",
  eligibleToActivate: true,
  blockingReason: null,
  checkoutUrl: null,
  catalogVersion: COMMERCIAL_CATALOG_VERSION,
  planKey: COMMERCIAL_PLAN_KEY,
  providerMode: "test",
}
const NOT_STARTED: CommercialBillingDto = { ...ACTIVE, state: "checkout_required", eligibleToActivate: false, blockingReason: "checkout_required" }

const usage = (over: Partial<UsageState> = {}): UsageState => ({
  plan: "active",
  voiceAddon: false,
  credits: { used: 40, allowance: 500, remaining: 460, warn: false, over: false },
  minutes: { used: 0, allowance: 0, remaining: 0, warn: false, over: false },
  human: { texts: 230, emails: 460, calls: null },
  ...over,
})

const page = async (params: Record<string, string | string[] | undefined> = {}) =>
  renderToStaticMarkup(await BillingPage({ searchParams: Promise.resolve(params) }))
const esc = (text: string) => text.replace(/'/g, "&#x27;")
const kind = (html: string) => html.match(/data-billing-kind="([a-z_]+)"/)?.[1]

beforeEach(() => {
  for (const fn of [...Object.values(actions), ...Object.values(legacy)]) fn.mockReset()
  actions.getCommercialBillingState.mockResolvedValue(NOT_STARTED)
  legacy.getUsageState.mockResolvedValue(usage())
})

describe("/billing (server render)", () => {
  it("reads commercial state server-side once and creates nothing", async () => {
    const html = await page()
    expect(actions.getCommercialBillingState).toHaveBeenCalledTimes(1)
    expect(actions.requestFounderPilotCheckoutAction).not.toHaveBeenCalled()
    expect(actions.openCommercialBillingPortalAction).not.toHaveBeenCalled()
    expect(kind(html)).toBe("not_started")
  })

  it("keeps a level-1 heading and a visible way back to the dashboard", async () => {
    const html = await page()
    expect(html).toMatch(/<h1[^>]*>Plan and billing<\/h1>/)
    const back = html.match(/<a([^>]*)>Back to dashboard<\/a>/)
    expect(back?.[1]).toContain('href="/dashboard"')
    expect(back?.[1]).toMatch(/class="[^"]*min-h-11/)
  })

  it("a thrown billing read is shown as unreadable, never active and never as no subscription", async () => {
    actions.getCommercialBillingState.mockRejectedValue(new Error("db down"))
    const html = await page()
    expect(kind(html)).toBe("unavailable")
    expect(html).not.toContain(s.states.active.title)
    expect(html).not.toContain(s.states.not_started.title)
  })

  it("framework redirects (signed out, no workspace) still propagate", async () => {
    actions.getCommercialBillingState.mockImplementation(async () => redirect("/onboarding"))
    await expect(page()).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") })
  })

  it("shows the approved terms from the authority", async () => {
    const html = await page()
    expect(html).toContain('data-testid="billing-terms"')
    expect(html).toContain("$199 per month")
    expect(html).toContain(`Catalog ${COMMERCIAL_CATALOG_VERSION}`)
    expect(html).not.toContain('data-testid="billing-terms-unverified"')
  })

  it("separates product usage from the subscription and does not call it a charge", async () => {
    const html = await page()
    const usageSection = html.slice(html.indexOf('data-testid="billing-usage"'))
    expect(usageSection).toContain(s.usage.heading)
    expect(usageSection).toContain("460 of 500 credits")
    expect(usageSection).toContain("not a bill")
    // The status card is separate and earlier in the page.
    expect(html.indexOf('data-testid="billing-status"')).toBeLessThan(html.indexOf('data-testid="billing-usage"'))
  })

  it("an unreadable or zero allowance never renders as zero usage", async () => {
    for (const read of [
      () => legacy.getUsageState.mockRejectedValue(new Error("db down")),
      () => legacy.getUsageState.mockResolvedValue(usage({ plan: "free", credits: { used: 0, allowance: 0, remaining: 0, warn: false, over: false } })),
      () => legacy.getUsageState.mockResolvedValue(usage({ credits: { used: 0, allowance: 0, remaining: 0, warn: false, over: false } })),
    ]) {
      read()
      const html = await page()
      expect(html).toContain('data-testid="billing-usage-unavailable"')
      expect(html).not.toContain("0 of 0 credits")
      expect(kind(html)).toBe("not_started")
    }
  })

  it("a return marker is a notice only; the server state still decides", async () => {
    actions.getCommercialBillingState.mockResolvedValue({ ...NOT_STARTED, state: "checkout_pending", blockingReason: "checkout_completed_awaiting_evidence" })
    const html = await page({ billing_return: "success" })
    expect(html).toContain(esc(s.returnNotices.success))
    expect(kind(html)).toBe("awaiting_confirmation")
    expect(await page({ billing_return: "paid" })).not.toContain('data-testid="billing-return-notice"')
  })

  it("an active subscription offers the Portal; no legacy activation copy remains", async () => {
    actions.getCommercialBillingState.mockResolvedValue(ACTIVE)
    const html = await page()
    expect(kind(html)).toBe("active")
    expect(html).toContain('data-step="portal"')
    expect(html).not.toContain("Contact Gradia to activate")
    expect(html).not.toContain("Your pilot terms are set with your Gradia contact")
  })
})
