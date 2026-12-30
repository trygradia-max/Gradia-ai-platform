import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
const h = vi.hoisted(() => ({ alert: vi.fn(), prices: vi.fn(), portal: vi.fn(), checkout: vi.fn(), sub: vi.fn(), shop: {} as Record<string, unknown> }))
vi.mock("@/lib/alerts", () => ({ sendOpsAlert: h.alert }))
vi.mock("@/lib/app-origin", () => ({ configuredAppOrigin: () => "https://app.test" }))
vi.mock("@/lib/shop", () => ({ requireUser: async () => ({ id: "owner", email: "o@example.com" }), requireShop: async () => ({ id: "s", name: "Shop" }) }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => { const q: Record<string, unknown> = {}; for (const m of ["from", "select", "eq"]) q[m] = () => q; q.maybeSingle = async () => ({ data: h.shop, error: null }); return q } }))
vi.mock("@/lib/stripe", async (original) => ({ ...(await original<typeof import("@/lib/stripe")>()), priceIdFor: h.prices, createPortalSession: h.portal, createPackageCheckout: h.checkout, getPackageSubscription: h.sub }))

import { buyPack, choosePackage, openBillingPortal } from "@/app/actions/packages"
import { hasAutopilot } from "@/lib/entitlements"
import { needsPackage } from "@/lib/package-copy"
import { DIRECT_COST, isOffered, nextTier, SOLD_TIERS, PACKAGES, packageFor, packageHas, packageMargin, packMargin, TARGET_MARGIN, tierForLookupKey, TIERS } from "@/lib/packages"
import { syncPackageSubscription } from "@/lib/plan-billing"
import { checkPlatformLimits, peakCalls } from "@/lib/platform-limits"
import { creditsForCost, DEFAULT_PRICING } from "@/lib/pricing"
import { overflowPhone } from "@/lib/voice-provider"

describe("85% margin, with every allowance used up", () => {
  it.each(TIERS)("%s", (tier) => expect(packageMargin(PACKAGES[tier])).toBeGreaterThanOrEqual(TARGET_MARGIN))
  it.each(["credit", "minute"] as const)("%s pack", (kind) => expect(packMargin(kind)).toBeGreaterThanOrEqual(TARGET_MARGIN))
  it("no listed price can cost more per credit than the margin assumes", () => {
    for (const [key, p] of Object.entries(DEFAULT_PRICING)) {
      // Not paid for with credits: minutes have their own meter, and receiving a message is never charged.
      if (["voice_minute", "number_monthly", "inbound_classify"].includes(key)) continue
      expect(p.wholesale_cents / Math.ceil(p.retail_cents), key).toBeLessThanOrEqual(DIRECT_COST.creditCents)
    }
  })
  it("an expensive AI answer uses more credits, so it can't eat the margin", () => {
    expect(creditsForCost(1, 7)).toBe(7)
    for (const cents of [2.5, 6, 11.4, 40]) expect(cents / creditsForCost(cents, 7)).toBeLessThanOrEqual(DIRECT_COST.creditCents)
  })
})

describe("each package builds on the last", () => {
  it("sells Core only, says so for what only Growth has, and points nowhere", () => {
    expect(SOLD_TIERS).toEqual(["core"])
    expect(TIERS.map(nextTier)).toEqual([null, null, null])
    expect([isOffered("leads"), isOffered("receptionist"), isOffered("campaigns"), isOffered("manager_approvals")]).toEqual([true, false, false, false])
    expect(needsPackage("receptionist")).toBe("Front Desk isn't available yet.")
    expect(TIERS.map((t) => PACKAGES[t].seats)).toEqual([5, 25, 25])
  })
  it("more of everything at every step", () => {
    for (const [i, tier] of TIERS.slice(0, -1).entries()) {
      const a = PACKAGES[tier], b = PACKAGES[TIERS[i + 1]]
      expect([b.priceCents > a.priceCents, b.credits > a.credits, b.voiceMinutes > a.voiceMinutes, b.seats >= a.seats]).toEqual([true, true, true, true])
    }
  })
  const shop = (tier: string | null, plan = "active") => ({ plan, tier, voice_addon: true }) as never
  it("unlocks by package, only while paid", () => {
    expect(TIERS.map((t) => packageHas(shop(t), "campaigns"))).toEqual([false, true, true])
    expect(TIERS.map((t) => packageHas(shop(t), "autopilot"))).toEqual([true, true, true])
    expect(hasAutopilot({ ...(shop("core") as object), voice_addon: false } as never)).toBe(false)
    expect(packageHas(shop("scale", "past_due"), "agent")).toBe(false)
    expect(packageFor({ tier: "free-for-all" }).tier).toBe("core")
    expect(tierForLookupKey("someone_elses_price")).toBeNull()
  })
})

describe("Stripe decides the package", () => {
  const base = { id: "s", plan: "free", tier: "core", voice_addon: false, voice_live: false, stripe_subscription_id: null, credit_period_start: "2026-12-01T00:00:00Z" }
  let saved: Record<string, unknown> | null
  const db = (row: object | null) => {
    saved = null
    const q: Record<string, unknown> = {}
    for (const m of ["from", "select", "eq"]) q[m] = () => q
    q.maybeSingle = async () => ({ data: row, error: null })
    q.update = (v: Record<string, unknown>) => { saved = v; return { eq: async () => ({ error: null }) } }
    return q as never
  }
  const sub = (over: object = {}, key = PACKAGES.growth.lookupKey) => async () => ({ id: "sub_1", status: "active", customer: "cus_1", current_period_start: Date.parse("2026-12-20T00:00:00Z") / 1000, metadata: { shop_id: "s" }, items: { data: [{ id: "si", price: { id: "p", lookup_key: key } }] }, ...over })
  beforeEach(() => h.alert.mockReset())

  it("turns on what was bought, and running it again changes nothing", async () => {
    expect(await syncPackageSubscription(db(base), "sub_1", sub())).toBe("synced")
    expect(saved).toMatchObject({ plan: "active", tier: "growth", voice_addon: true, stripe_customer_id: "cus_1", credit_period_start: "2026-12-20T00:00:00.000Z" })
    await syncPackageSubscription(db({ ...base, plan: "active", stripe_subscription_id: "sub_1", credit_period_start: "2026-12-20T00:00:00.000Z" }), "sub_1", sub())
    expect(saved).not.toHaveProperty("credit_period_start")
  })
  it("a failed payment pauses, a cancel ends it, and calls stop with them", async () => {
    const live = { ...base, plan: "active", tier: "growth", voice_addon: true, stripe_subscription_id: "sub_1" }
    await syncPackageSubscription(db(live), "sub_1", sub({ status: "past_due" }))
    expect(saved).toMatchObject({ plan: "past_due", tier: "growth", voice_addon: false, voice_live: false })
    await syncPackageSubscription(db(live), "sub_1", sub({ status: "canceled" }))
    expect(saved).toMatchObject({ plan: "free", tier: "core", voice_addon: false })
  })
  it("ignores an old subscription ending, and flags a shop paying twice", async () => {
    const other = { ...base, plan: "active", stripe_subscription_id: "sub_new" }
    expect(await syncPackageSubscription(db(other), "sub_1", sub({ status: "canceled" }))).toBe("other_subscription")
    expect(h.alert).not.toHaveBeenCalled()
    expect(await syncPackageSubscription(db(other), "sub_1", sub())).toBe("other_subscription")
    expect(h.alert).toHaveBeenCalledTimes(1)
    expect(saved).toBeNull()
  })
  it("leaves other Stripe products alone", async () => {
    expect(await syncPackageSubscription(db(base), "sub_1", sub({}, "kickoff_deposit"))).toBe("not_a_package")
    expect(await syncPackageSubscription(db(base), "sub_1", sub({ metadata: {} }))).toBe("no_shop")
    expect(saved).toBeNull()
  })
})

describe("buying", () => {
  beforeEach(() => {
    for (const f of [h.prices, h.portal, h.checkout, h.sub]) f.mockReset()
    h.prices.mockResolvedValue("price_1"); h.checkout.mockResolvedValue({ url: "https://pay" }); h.portal.mockResolvedValue({ url: "https://portal" })
    h.sub.mockResolvedValue({ items: { data: [{ id: "si_1" }] } })
    h.shop = { id: "s", plan: "free", tier: "core", stripe_customer_id: null, stripe_subscription_id: null }
    vi.stubEnv("GRADIA_CHECKOUT", "true")
  })
  afterEach(() => vi.unstubAllEnvs())
  it("does nothing until checkout is switched on", async () => {
    vi.stubEnv("GRADIA_CHECKOUT", "yes")
    expect([(await choosePackage("core")).ok, (await buyPack("credit")).ok]).toEqual([false, false])
    expect(h.prices).not.toHaveBeenCalled()
  })
  it("a new shop checks out; a paying shop confirms the change on Stripe instead of buying a second plan", async () => {
    expect(await choosePackage("core")).toEqual({ ok: true, url: "https://pay" })
    expect(h.prices).toHaveBeenCalledWith({ lookupKey: "gradia_core_99_2026_12", priceCents: 9_900, monthly: true })
    h.shop = { ...h.shop, plan: "active", stripe_customer_id: "cus", stripe_subscription_id: "sub" }
    h.checkout.mockClear()
    expect(await choosePackage("core")).toEqual({ ok: true, url: "https://portal" })
    expect(h.checkout).not.toHaveBeenCalled()
    expect(h.portal.mock.calls[0][0].change).toEqual({ subscriptionId: "sub", itemId: "si_1", priceId: "price_1" })
  })
  it("refuses the packages that aren't on sale, before Stripe is asked anything", async () => {
    for (const tier of ["growth", "scale"]) expect((await choosePackage(tier)).ok).toBe(false)
    expect(h.prices).not.toHaveBeenCalled()
  })
  it("refuses an unknown package, minutes without a phone, and a page with no customer", async () => {
    expect((await choosePackage("free")).ok).toBe(false)
    h.shop = { ...h.shop, plan: "active" }
    expect((await buyPack("minute")).ok).toBe(false)
    expect((await buyPack("credit")).ok).toBe(true)
    expect((await openBillingPortal()).ok).toBe(false)
  })
})

describe("the shared accounts", () => {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 23, 12, m)).toISOString()
  it("counts the most calls open at once", () => {
    expect(peakCalls([{ started_at: at(0), ended_at: at(5) }, { started_at: at(2), ended_at: at(6) }, { started_at: at(5), ended_at: at(9) }, { started_at: at(7), ended_at: null }])).toBe(2)
    expect(peakCalls([])).toBe(0)
  })
  it("warns once at 70%, and records the stop at 100%", async () => {
    h.alert.mockReset(); vi.stubEnv("GLOBAL_DAILY_COST_CEILING_CENTS", "1000")
    const rows: Record<string, unknown>[] = []
    const q: Record<string, unknown> = {}
    for (const m of ["select", "gte", "order"]) q[m] = () => q
    q.range = async () => ({ data: [], error: null })
    q.insert = async (r: Record<string, unknown>) => (rows.some((x) => x.kind === r.kind && x.level === r.level) ? { error: { code: "23505" } } : (rows.push(r), { error: null }))
    const db = { rpc: async () => ({ data: { today_cents: 1_050, month_ai_cents: 36_000, database_bytes: 40e6 }, error: null }), from: () => q } as never
    expect((await checkPlatformLimits(db)).alerted).toBe(3)
    expect(rows.map((r) => [r.kind, r.level])).toEqual([["daily_spend", 70], ["daily_spend", 100], ["ai_month", 70]])
    expect((await checkPlatformLimits(db)).alerted).toBe(0)
    expect(h.alert).toHaveBeenCalledTimes(3)
    vi.unstubAllEnvs()
  })
  it("sends overflow calls to the owner, never back into the shop's own line", () => {
    const shop = (escalation_phone: string | null) => ({ phone: "+15035550100", gradia_number_e164: "+15035550199", voice_config: { escalation_phone } }) as never
    expect(overflowPhone(shop("(503) 555-0142"))).toBe("+15035550142")
    expect([overflowPhone(shop("503-555-0100")), overflowPhone(shop("+15035550199")), overflowPhone(shop(null))]).toEqual([null, null, null])
  })
})
