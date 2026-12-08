import { describe, expect, it } from "vitest"

import {
  FOUNDER_APPROVED_COMMERCIAL_CATALOG,
  FOUNDER_PILOT_POLICY,
} from "@/lib/approved-commercial-catalog"
import {
  COMMERCIAL_BILLING_STATES,
  COMMERCIAL_BLOCKING_REASONS,
  COMMERCIAL_CATALOG_VERSION,
  COMMERCIAL_PLAN_KEY,
  FOUNDER_PILOT_PRICE,
  billingDto,
  blockedDto,
  evaluateBillingSnapshot,
  type BillingSnapshot,
  type CommercialBillingDto,
  type CommercialBillingState,
  type CommercialBlockingReason,
} from "@/lib/commercial-billing"
import { readCommercialBillingDto } from "@/lib/commercial-billing-service"
import {
  BILLING_VIEW_KINDS,
  checkoutRedirectUrl,
  describeCommercialBilling,
  formatUsdCents,
  founderPilotTerms,
  isTrustedProviderUrl,
  portalFailureKey,
  readBillingReturn,
  type BillingViewKind,
} from "@/lib/commercial-billing-view"
import { STRINGS } from "@/lib/strings"

const CHECKOUT_URL = "https://checkout.stripe.com/c/pay/cs_test_a1"
const PORTAL_URL = "https://billing.stripe.com/p/session/test_a1"

const dto = (
  state: CommercialBillingState,
  reason: CommercialBlockingReason | null,
  eligible = false,
  checkoutUrl: string | null = null
): CommercialBillingDto => ({
  state,
  eligibleToActivate: eligible,
  blockingReason: reason,
  checkoutUrl,
  catalogVersion: COMMERCIAL_CATALOG_VERSION,
  planKey: COMMERCIAL_PLAN_KEY,
  providerMode: "test",
})

describe("describeCommercialBilling: every reachable server answer", () => {
  const cases: [CommercialBillingDto, BillingViewKind, string][] = [
    [dto("active", null, true), "active", "portal"],
    [dto("checkout_required", "checkout_required"), "not_started", "checkout"],
    [dto("checkout_required", "provider_unavailable"), "provider_unavailable", "retry_checkout"],
    [dto("checkout_required", "price_verification_failed"), "price_unverified", "none"],
    [dto("checkout_pending", "checkout_required", false, CHECKOUT_URL), "checkout_open", "continue_checkout"],
    [dto("checkout_pending", "checkout_required"), "checkout_open", "continue_checkout"],
    [dto("checkout_pending", "checkout_in_progress"), "checkout_starting", "check_again"],
    [dto("checkout_pending", "checkout_completed_awaiting_evidence"), "awaiting_confirmation", "check_again"],
    [dto("checkout_pending", "checkout_conflict"), "checkout_conflict", "check_again"],
    [dto("checkout_pending", "provider_unavailable"), "provider_unavailable", "retry_checkout"],
    [dto("checkout_pending", "session_outcome_unknown"), "reconciliation", "none"],
    [dto("checkout_pending", "customer_outcome_unknown"), "reconciliation", "none"],
    [dto("past_due", "subscription_past_due"), "past_due", "portal"],
    [dto("canceled", "subscription_canceled"), "canceled", "portal"],
    [dto("incomplete", "subscription_incomplete"), "incomplete", "portal"],
    [dto("unconfigured", "billing_unconfigured"), "unconfigured", "none"],
    [dto("unconfigured", "billing_misconfigured"), "misconfigured", "none"],
    [dto("unconfigured", "return_origin_unconfigured"), "misconfigured", "none"],
    [dto("unknown", "owner_required"), "owner_required", "none"],
    [dto("unknown", "billing_state_unavailable"), "unavailable", "check_again"],
    [dto("unknown", "subscription_unknown"), "reconciliation", "none"],
    [dto("reconciliation_required", "catalog_mismatch"), "reconciliation", "none"],
    [dto("reconciliation_required", "duplicate_subscription"), "reconciliation", "none"],
    [dto("reconciliation_required", "stale_in_flight"), "reconciliation", "none"],
    [dto("reconciliation_required", "subscription_period_elapsed"), "reconciliation", "none"],
  ]
  it.each(cases)("%o → %s / %s", (input, kind, primary) => {
    const view = describeCommercialBilling(input)
    expect(view.kind).toBe(kind)
    expect(view.primary).toBe(primary)
    expect(view.subscriptionActive).toBe(kind === "active")
  })
})

describe("describeCommercialBilling: invariants over the whole state × reason space", () => {
  const reasons: (CommercialBlockingReason | null)[] = [null, ...COMMERCIAL_BLOCKING_REASONS]
  const all = COMMERCIAL_BILLING_STATES.flatMap((state) =>
    reasons.flatMap((reason) => [false, true].map((eligible) => ({ state, reason, eligible })))
  )

  it("reports a subscription active ONLY for state active + server eligibility + no blocking reason", () => {
    for (const { state, reason, eligible } of all) {
      const view = describeCommercialBilling(dto(state, reason, eligible))
      const expected = state === "active" && eligible && reason === null
      expect(view.subscriptionActive, `${state}/${reason}/${eligible}`).toBe(expected)
      expect(view.kind === "active", `${state}/${reason}/${eligible}`).toBe(expected)
    }
  })

  it("offers Checkout only while the database would accept a checkout request", () => {
    for (const { state, reason, eligible } of all) {
      const { primary } = describeCommercialBilling(dto(state, reason, eligible))
      if (primary === "checkout" || primary === "continue_checkout" || primary === "retry_checkout") {
        expect(["checkout_required", "checkout_pending"], `${state}/${reason}`).toContain(state)
        expect(eligible).toBe(false)
      }
    }
  })

  it("offers the Portal only for a subscription the provider has reported", () => {
    for (const { state, reason, eligible } of all) {
      const { primary } = describeCommercialBilling(dto(state, reason, eligible))
      if (primary === "portal") expect(["active", "past_due", "canceled", "incomplete"]).toContain(state)
    }
  })

  it("every view kind has complete owner copy with no raw code or vendor name", () => {
    for (const kind of BILLING_VIEW_KINDS) {
      const copy = STRINGS.pages.billing.states[kind]
      for (const text of [copy.label, copy.title, copy.body, copy.next]) {
        expect(text.trim().length, kind).toBeGreaterThan(0)
        expect(text, kind).not.toMatch(/stripe|_|\$0|!/i)
      }
    }
  })
})

describe("describeCommercialBilling fails closed on anything malformed", () => {
  const bad: [string, unknown][] = [
    ["null", null],
    ["undefined", undefined],
    ["a string", "active"],
    ["an array", [dto("active", null, true)]],
    ["unknown state", { ...dto("active", null, true), state: "trialing" }],
    ["eligibility not boolean", { ...dto("active", null, true), eligibleToActivate: "true" }],
    ["unknown reason", { ...dto("past_due", "subscription_past_due"), blockingReason: "card_declined" }],
  ]
  it.each(bad)("%s → unknown, no action that moves money", (_label, input) => {
    const view = describeCommercialBilling(input)
    expect(view.kind).toBe("unknown")
    expect(view.subscriptionActive).toBe(false)
    expect(["check_again"]).toContain(view.primary)
  })

  it("a live-mode answer is never active and offers nothing", () => {
    const view = describeCommercialBilling({ ...dto("active", null, true), providerMode: "live" })
    expect(view).toMatchObject({ kind: "misconfigured", primary: "none", subscriptionActive: false })
  })

  it("another catalog or plan is held for review, even when it claims active", () => {
    expect(describeCommercialBilling({ ...dto("active", null, true), catalogVersion: "2027-01-01.v1" }).kind).toBe(
      "reconciliation"
    )
    expect(describeCommercialBilling({ ...dto("active", null, true), planKey: "growth" }).kind).toBe("reconciliation")
  })

  it("self-contradictory answers never read as active", () => {
    expect(describeCommercialBilling(dto("active", null, false)).kind).toBe("reconciliation")
    expect(describeCommercialBilling(dto("active", "reconciliation_required", true)).kind).toBe("reconciliation")
    expect(describeCommercialBilling(dto("checkout_required", "checkout_required", true)).kind).toBe("unknown")
    expect(describeCommercialBilling(dto("past_due", "subscription_past_due", true)).kind).toBe("unknown")
  })
})

describe("the view agrees with the merged billing authority", () => {
  const reviewedActive: BillingSnapshot = {
    account: {
      state: "active",
      stateReason: null,
      catalogVersion: COMMERCIAL_CATALOG_VERSION,
      planKey: COMMERCIAL_PLAN_KEY,
      providerMode: "test",
      hasPlatformCustomer: true,
      version: 4,
    },
    attempt: null,
    evidence: {
      id: "00000000-0000-4000-8000-000000000001",
      derivedState: "active",
      providerStatus: "active",
      catalogVersion: COMMERCIAL_CATALOG_VERSION,
      planKey: COMMERCIAL_PLAN_KEY,
      priceLookupKey: FOUNDER_PILOT_PRICE.lookupKey,
      evidenceSource: "signed_webhook",
      livemode: false,
    },
  }
  const of = (snapshot: BillingSnapshot | null) => describeCommercialBilling(billingDto(evaluateBillingSnapshot(snapshot)))

  it("an unreadable record is 'couldn't be read', not 'no subscription'", () => {
    expect(of(null).kind).toBe("unavailable")
    expect(of({ account: null, attempt: null, evidence: null }).kind).toBe("not_started")
  })

  it("only reviewed signed evidence is active; live or polled evidence is held", () => {
    expect(of(reviewedActive).kind).toBe("active")
    expect(of({ ...reviewedActive, evidence: { ...reviewedActive.evidence!, livemode: true } }).kind).toBe(
      "reconciliation"
    )
    // Known merged inconsistency (COMMERCIAL_SANDBOX_ACCEPTANCE limitation 7): polled
    // evidence is held. The page must show that hold, not invent "active".
    expect(of({ ...reviewedActive, evidence: { ...reviewedActive.evidence!, evidenceSource: "provider_poll" } }).kind).toBe(
      "reconciliation"
    )
  })

  it("a disabled or live-key runtime reads as switched off without touching the database", async () => {
    const client = { rpc: () => Promise.reject(new Error("must not be called")) } as never
    expect(describeCommercialBilling(await readCommercialBillingDto(client, { ok: false, reason: "billing_unconfigured" }, "s")).kind).toBe(
      "unconfigured"
    )
    expect(describeCommercialBilling(await readCommercialBillingDto(client, { ok: false, reason: "billing_misconfigured" }, "s")).kind).toBe(
      "misconfigured"
    )
  })

  it("a forbidden read is owner-only and a failed read is unavailable", async () => {
    const runtime = { ok: true, stripe: {} as never, returnOrigin: null } as const
    const forbidden = { rpc: async () => ({ data: null, error: { code: "42501" } }) } as never
    const failed = { rpc: async () => ({ data: null, error: { code: "XX000" } }) } as never
    const garbage = { rpc: async () => ({ data: { shop_id: "nope" }, error: null }) } as never
    expect(describeCommercialBilling(await readCommercialBillingDto(forbidden, runtime, "s")).kind).toBe("owner_required")
    expect(describeCommercialBilling(await readCommercialBillingDto(failed, runtime, "s")).kind).toBe("unavailable")
    expect(describeCommercialBilling(await readCommercialBillingDto(garbage, runtime, "s")).kind).toBe("unavailable")
  })

  it("blocked DTOs from the actions map to a non-active view", () => {
    expect(describeCommercialBilling(blockedDto("unknown", "billing_state_unavailable")).kind).toBe("unavailable")
    expect(describeCommercialBilling(blockedDto("checkout_pending", "checkout_conflict")).kind).toBe("checkout_conflict")
  })
})

describe("provider redirects", () => {
  it("accept only https on the exact provider host for that flow", () => {
    expect(isTrustedProviderUrl(CHECKOUT_URL, "checkout")).toBe(true)
    expect(isTrustedProviderUrl(PORTAL_URL, "portal")).toBe(true)
    for (const url of [
      PORTAL_URL,
      "http://checkout.stripe.com/c/pay/x",
      "https://checkout.stripe.com.evil.example/c/pay/x",
      "https://evil.example/checkout.stripe.com",
      "https://user:pw@checkout.stripe.com/c/pay/x",
      "https://checkout.stripe.com:8443/c/pay/x",
      "javascript:alert(1)",
      "data:text/html,hi",
      "/billing",
      "",
      `https://checkout.stripe.com/${"a".repeat(2100)}`,
    ]) {
      expect(isTrustedProviderUrl(url, "checkout"), url).toBe(false)
    }
    expect(isTrustedProviderUrl(CHECKOUT_URL, "portal")).toBe(false)
    expect(isTrustedProviderUrl(null, "checkout")).toBe(false)
    expect(isTrustedProviderUrl({ href: CHECKOUT_URL }, "checkout")).toBe(false)
  })

  it("follow a Checkout URL only for an open checkout with a verified link", () => {
    expect(checkoutRedirectUrl(dto("checkout_pending", "checkout_required", false, CHECKOUT_URL))).toBe(CHECKOUT_URL)
    expect(checkoutRedirectUrl(dto("checkout_pending", "checkout_required", false, null))).toBeNull()
    expect(checkoutRedirectUrl(dto("checkout_pending", "checkout_required", false, "https://evil.example/x"))).toBeNull()
    expect(checkoutRedirectUrl(dto("checkout_pending", "checkout_completed_awaiting_evidence", false, CHECKOUT_URL))).toBeNull()
    expect(checkoutRedirectUrl(dto("checkout_pending", "checkout_in_progress", false, CHECKOUT_URL))).toBeNull()
    expect(checkoutRedirectUrl(dto("reconciliation_required", "session_outcome_unknown", false, CHECKOUT_URL))).toBeNull()
    expect(checkoutRedirectUrl({ ...dto("active", null, true), checkoutUrl: CHECKOUT_URL })).toBeNull()
    expect(checkoutRedirectUrl(null)).toBeNull()
  })

  it("map every Portal refusal to owner copy without echoing the code", () => {
    expect(portalFailureKey("owner_required")).toBe("owner_required")
    expect(portalFailureKey("no_platform_customer")).toBe("no_platform_customer")
    expect(portalFailureKey("portal_unavailable")).toBe("portal_unavailable")
    expect(portalFailureKey("billing_misconfigured")).toBe("switched_off")
    expect(portalFailureKey("billing_unconfigured")).toBe("switched_off")
    expect(portalFailureKey("return_origin_unconfigured")).toBe("switched_off")
    expect(portalFailureKey("billing_state_unavailable")).toBe("fallback")
    expect(portalFailureKey(undefined)).toBe("fallback")
  })
})

describe("return marker", () => {
  it("only the three server-built markers pick a notice; it never changes state", () => {
    expect(readBillingReturn("success")).toBe("success")
    expect(readBillingReturn(["canceled", "success"])).toBe("canceled")
    expect(readBillingReturn("portal")).toBe("portal")
    expect(readBillingReturn("paid")).toBeNull()
    expect(readBillingReturn(undefined)).toBeNull()
  })
})

describe("Founder Pilot terms come from the approved authority", () => {
  it("match the catalog, the policy and the sellable price exactly", () => {
    const terms = founderPilotTerms()
    const plan = FOUNDER_APPROVED_COMMERCIAL_CATALOG.plans.find((p) => p.key === COMMERCIAL_PLAN_KEY)!
    expect(terms).not.toBeNull()
    expect(terms!.monthlyBaseCents).toBe(plan.monthlyBaseCents)
    expect(terms!.monthlyBaseCents).toBe(FOUNDER_PILOT_PRICE.unitAmountCents)
    expect(terms!.includedSeats).toBe(plan.includedSeats)
    expect(terms!.extraSeatCents).toBe(plan.extraSeatCents)
    expect(terms!.includedActiveAgents).toBe(FOUNDER_PILOT_POLICY.includedActiveAgents)
    expect(terms!.defaultCapCents).toBe(FOUNDER_PILOT_POLICY.defaultMonthlyOverageCapCents)
    expect(terms!.maximumCapCents).toBe(FOUNDER_PILOT_POLICY.maximumMonthlyOverageCapCents)
    expect(terms!.buildAndTestDays).toBe(FOUNDER_PILOT_POLICY.buildAndTestDays)
    expect(terms!.included).toEqual(
      plan.payg.rates.filter((r) => r.includedQuantity > 0).map((r) => ({ metric: r.metric, unitLabel: r.unitLabel, quantity: r.includedQuantity }))
    )
    expect(terms!.rates.map((r) => r.metric)).toEqual(plan.payg.rates.map((r) => r.metric))
  })

  it("every seat role and excluded state has owner wording", () => {
    for (const key of [...FOUNDER_PILOT_POLICY.billableRoles, ...FOUNDER_PILOT_POLICY.excludedSeatStates]) {
      expect(STRINGS.pages.billing.terms.roles[key], key).toBeTruthy()
    }
  })

  it("formats cents without inventing precision", () => {
    expect(formatUsdCents(19_900)).toBe("$199")
    expect(formatUsdCents(35)).toBe("$0.35")
    expect(formatUsdCents(5)).toBe("$0.05")
  })
})
