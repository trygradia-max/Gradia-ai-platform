import {
  FOUNDER_APPROVED_COMMERCIAL_CATALOG,
  FOUNDER_PILOT_POLICY,
} from "@/lib/approved-commercial-catalog"
import {
  COMMERCIAL_BILLING_STATES,
  COMMERCIAL_CATALOG_VERSION,
  COMMERCIAL_PLAN_KEY,
  FOUNDER_PILOT_PRICE,
  isBlockingReason,
  type CommercialBillingDto,
  type CommercialBlockingReason,
} from "@/lib/commercial-billing"

/**
 * Owner billing page view model (pure, no I/O). It decides what an owner may be
 * told and offered for one server-returned `CommercialBillingDto`. It never
 * decides billing truth: the database and `evaluateBillingSnapshot` do. Every
 * shape it does not recognise fails CLOSED: not active, no Checkout, no Portal.
 */

export const BILLING_VIEW_KINDS = [
  "active",
  "not_started",
  "checkout_open",
  "checkout_starting",
  "awaiting_confirmation",
  "checkout_conflict",
  "provider_unavailable",
  "price_unverified",
  "past_due",
  "canceled",
  "incomplete",
  "unconfigured",
  "misconfigured",
  "owner_required",
  "unavailable",
  "reconciliation",
  "unknown",
] as const
export type BillingViewKind = (typeof BILLING_VIEW_KINDS)[number]

/** Tones map 1:1 onto `StatusPill` tones (semantic status tokens only). */
export type BillingTone = "good" | "warn" | "bad" | "accent" | "muted"

/**
 * The one primary step the page may offer. `checkout` variants call
 * `requestFounderPilotCheckoutAction`; `portal` calls
 * `openCommercialBillingPortalAction`; `check_again` only re-reads.
 */
export type BillingPrimaryStep =
  | "checkout"
  | "continue_checkout"
  | "retry_checkout"
  | "portal"
  | "check_again"
  | "none"

export type BillingView = {
  kind: BillingViewKind
  tone: BillingTone
  primary: BillingPrimaryStep
  /** True only for reviewed, persisted, active Founder Pilot evidence. */
  subscriptionActive: boolean
}

const VIEW: Record<BillingViewKind, Omit<BillingView, "kind">> = {
  active: { tone: "good", primary: "portal", subscriptionActive: true },
  not_started: { tone: "muted", primary: "checkout", subscriptionActive: false },
  checkout_open: { tone: "accent", primary: "continue_checkout", subscriptionActive: false },
  checkout_starting: { tone: "accent", primary: "check_again", subscriptionActive: false },
  awaiting_confirmation: { tone: "accent", primary: "check_again", subscriptionActive: false },
  checkout_conflict: { tone: "warn", primary: "check_again", subscriptionActive: false },
  provider_unavailable: { tone: "warn", primary: "retry_checkout", subscriptionActive: false },
  price_unverified: { tone: "bad", primary: "none", subscriptionActive: false },
  past_due: { tone: "bad", primary: "portal", subscriptionActive: false },
  canceled: { tone: "muted", primary: "portal", subscriptionActive: false },
  incomplete: { tone: "warn", primary: "portal", subscriptionActive: false },
  unconfigured: { tone: "muted", primary: "none", subscriptionActive: false },
  misconfigured: { tone: "bad", primary: "none", subscriptionActive: false },
  owner_required: { tone: "muted", primary: "none", subscriptionActive: false },
  unavailable: { tone: "warn", primary: "check_again", subscriptionActive: false },
  reconciliation: { tone: "warn", primary: "none", subscriptionActive: false },
  unknown: { tone: "warn", primary: "check_again", subscriptionActive: false },
}

function view(kind: BillingViewKind): BillingView {
  return { kind, ...VIEW[kind] }
}

const stateSet: ReadonlySet<string> = new Set(COMMERCIAL_BILLING_STATES)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Maps a DTO to the owner view. The DTO is re-validated here even though the
 * server built it: a malformed, live-mode, other-catalog or self-contradictory
 * answer is shown as unknown or on hold, never as active and never as a zero amount.
 */
export function describeCommercialBilling(dto: unknown): BillingView {
  if (!isRecord(dto)) return view("unknown")
  const { state, eligibleToActivate, blockingReason, providerMode, catalogVersion, planKey } = dto
  if (typeof state !== "string" || !stateSet.has(state)) return view("unknown")
  if (typeof eligibleToActivate !== "boolean") return view("unknown")
  if (blockingReason !== null && !isBlockingReason(blockingReason)) return view("unknown")
  // Live mode is unrepresentable on purpose; anything but the sandbox fails closed.
  if (providerMode !== "test") return view("misconfigured")
  if (catalogVersion !== COMMERCIAL_CATALOG_VERSION || planKey !== COMMERCIAL_PLAN_KEY) {
    return view("reconciliation")
  }
  const reason = blockingReason as CommercialBlockingReason | null

  if (state === "active") {
    // Active requires the server's eligibility AND no blocking reason. Anything else is a contradiction.
    return eligibleToActivate && reason === null ? view("active") : view("reconciliation")
  }
  // Eligibility outside "active" is a contradiction: never trust the weaker signal.
  if (eligibleToActivate) return view("unknown")

  switch (state) {
    case "checkout_required":
      if (reason === "checkout_required") return view("not_started")
      if (reason === "provider_unavailable") return view("provider_unavailable")
      if (reason === "price_verification_failed") return view("price_unverified")
      return view("unknown")
    case "checkout_pending":
      switch (reason) {
        case "checkout_required":
          return view("checkout_open")
        case "checkout_in_progress":
          return view("checkout_starting")
        case "checkout_completed_awaiting_evidence":
          return view("awaiting_confirmation")
        case "checkout_conflict":
          return view("checkout_conflict")
        case "provider_unavailable":
          return view("provider_unavailable")
        default:
          // Any other stored reason is an ambiguous provider outcome: hold, never retry.
          return view("reconciliation")
      }
    case "past_due":
      return view("past_due")
    case "canceled":
      return view("canceled")
    case "incomplete":
      return view("incomplete")
    case "unconfigured":
      return reason === "billing_unconfigured" ? view("unconfigured") : view("misconfigured")
    case "reconciliation_required":
      return view("reconciliation")
    case "unknown":
      if (reason === "owner_required") return view("owner_required")
      if (reason === "billing_state_unavailable") return view("unavailable")
      if (reason === "subscription_unknown") return view("reconciliation")
      return view("unknown")
    default:
      return view("unknown")
  }
}

// ---------- Provider redirects ----------

const PROVIDER_HOST = { checkout: "checkout.stripe.com", portal: "billing.stripe.com" } as const

/**
 * Re-checks a URL the server returned before the browser follows it. The server
 * adapter already refuses anything else; this keeps a regression there from
 * turning into an open redirect. It validates, it never builds a URL.
 */
export function isTrustedProviderUrl(value: unknown, kind: keyof typeof PROVIDER_HOST): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  return (
    parsed.protocol === "https:" &&
    parsed.hostname === PROVIDER_HOST[kind] &&
    parsed.port === "" &&
    !parsed.username &&
    !parsed.password
  )
}

/**
 * The only Checkout result the page may follow: an open session for this exact
 * catalog with a verified URL. Everything else is displayed, never followed.
 */
export function checkoutRedirectUrl(dto: CommercialBillingDto | null | undefined): string | null {
  if (!dto) return null
  if (describeCommercialBilling(dto).kind !== "checkout_open") return null
  return isTrustedProviderUrl(dto.checkoutUrl, "checkout") ? dto.checkoutUrl : null
}

export type PortalFailureKey =
  | "owner_required"
  | "no_platform_customer"
  | "portal_unavailable"
  | "switched_off"
  | "fallback"

/** Which owner sentence a refused Portal request gets. Unknown reasons get the neutral fallback. */
export function portalFailureKey(reason: unknown): PortalFailureKey {
  switch (reason) {
    case "owner_required":
    case "no_platform_customer":
    case "portal_unavailable":
      return reason
    case "billing_unconfigured":
    case "billing_misconfigured":
    case "return_origin_unconfigured":
      return "switched_off"
    default:
      return "fallback"
  }
}

// ---------- Return markers ----------

export type BillingReturnNotice = "success" | "canceled" | "portal"

/**
 * `?billing_return=` is set by the server-built return URLs. It proves nothing
 * about payment; it only picks which neutral notice to show.
 */
export function readBillingReturn(value: unknown): BillingReturnNotice | null {
  const raw = Array.isArray(value) ? value[0] : value
  return raw === "success" || raw === "canceled" || raw === "portal" ? raw : null
}

// ---------- Approved Founder Pilot terms (from the authority, never typed here) ----------

export type FounderPilotUsageRate =
  | { metric: string; unitLabel: string; kind: "fixed"; unitCents: number }
  | { metric: string; unitLabel: string; kind: "markup"; minimumUnitCents: number; multiplier: number }

export type FounderPilotTerms = {
  label: string
  catalogVersion: string
  monthlyBaseCents: number
  interval: string
  includedSeats: number
  extraSeatCents: number
  extraSeatProration: string
  includedActiveAgents: number
  billableRoles: readonly string[]
  excludedSeatStates: readonly string[]
  included: { metric: string; unitLabel: string; quantity: number }[]
  rates: FounderPilotUsageRate[]
  defaultCapCents: number
  maximumCapCents: number
  rollover: boolean
  highestValueOnly: boolean
  buildAndTestDays: number
}

/**
 * Reads the Founder Pilot terms from the approved catalog and policy. If the
 * catalog, the policy and the sellable price disagree, returns null and the page
 * shows no price at all rather than a wrong one.
 */
export function founderPilotTerms(): FounderPilotTerms | null {
  const plan = FOUNDER_APPROVED_COMMERCIAL_CATALOG.plans.find((p) => p.key === COMMERCIAL_PLAN_KEY)
  if (!plan || plan.key !== FOUNDER_PILOT_POLICY.planKey) return null
  if (plan.monthlyBaseCents !== FOUNDER_PILOT_PRICE.unitAmountCents) return null
  if (FOUNDER_PILOT_PRICE.currency !== FOUNDER_APPROVED_COMMERCIAL_CATALOG.currency) return null
  if (plan.payg.mode !== "postpaid" || plan.payg.monthlyCapCents !== FOUNDER_PILOT_POLICY.defaultMonthlyOverageCapCents) {
    return null
  }
  return {
    label: plan.label,
    catalogVersion: COMMERCIAL_CATALOG_VERSION,
    monthlyBaseCents: plan.monthlyBaseCents,
    interval: FOUNDER_PILOT_PRICE.interval,
    includedSeats: plan.includedSeats,
    extraSeatCents: plan.extraSeatCents,
    extraSeatProration: FOUNDER_PILOT_POLICY.extraSeatProration,
    includedActiveAgents: FOUNDER_PILOT_POLICY.includedActiveAgents,
    billableRoles: FOUNDER_PILOT_POLICY.billableRoles,
    excludedSeatStates: FOUNDER_PILOT_POLICY.excludedSeatStates,
    included: plan.payg.rates
      .filter((rate) => rate.includedQuantity > 0)
      .map((rate) => ({ metric: rate.metric, unitLabel: rate.unitLabel, quantity: rate.includedQuantity })),
    rates: plan.payg.rates.map((rate): FounderPilotUsageRate =>
      rate.pricing.kind === "fixed"
        ? { metric: rate.metric, unitLabel: rate.unitLabel, kind: "fixed", unitCents: rate.pricing.retailUnitCents }
        : {
            metric: rate.metric,
            unitLabel: rate.unitLabel,
            kind: "markup",
            minimumUnitCents: rate.pricing.minimumRetailUnitCents,
            multiplier: rate.pricing.multiplierBps / 10_000,
          }
    ),
    defaultCapCents: FOUNDER_PILOT_POLICY.defaultMonthlyOverageCapCents,
    maximumCapCents: FOUNDER_PILOT_POLICY.maximumMonthlyOverageCapCents,
    rollover: FOUNDER_PILOT_POLICY.includedUsageRollover,
    highestValueOnly: FOUNDER_PILOT_POLICY.outcomeChargeRule === "highest_value_only",
    buildAndTestDays: FOUNDER_PILOT_POLICY.buildAndTestDays,
  }
}

/** USD from integer cents: whole dollars without decimals, otherwise two places. */
export function formatUsdCents(cents: number): string {
  const whole = Number.isInteger(cents) && cents % 100 === 0
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })
}
