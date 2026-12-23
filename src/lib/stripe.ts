/**
 * Stripe API wrapper (server-only).
 *
 * Connect model: shops own Standard accounts; we charge on their
 * behalf with the `Stripe-Account` header. We store only the
 * `acct_XXX` connected-account id — never a per-shop secret key.
 *
 * Charge flow uses Stripe Invoices instead of direct card charges:
 * the customer gets a hosted-payment email and pays from their phone.
 * No card-on-file UX needed for the pilot.
 *
 * Docs: https://stripe.com/docs/api
 */

import { createHmac, timingSafeEqual } from "node:crypto"

// Env-overridable so tests can point the executor at a mock server.
const STRIPE_API_BASE =
  process.env.STRIPE_API_BASE?.trim() || "https://api.stripe.com/v1"
const STRIPE_API_VERSION = "2024-06-20"

const WEBHOOK_TOLERANCE_SECONDS = 300

export class StripeError extends Error {
  status: number
  code: string | null
  constructor(status: number, message: string, code: string | null = null) {
    super(message)
    this.status = status
    this.code = code
    this.name = "StripeError"
  }
}

function platformKey(): string {
  const k = process.env.STRIPE_SECRET_KEY?.trim()
  if (!k) {
    throw new StripeError(500, "STRIPE_SECRET_KEY is not configured")
  }
  return k
}

function connectClientId(): string {
  const k = process.env.STRIPE_CONNECT_CLIENT_ID?.trim()
  if (!k) {
    throw new StripeError(500, "STRIPE_CONNECT_CLIENT_ID is not configured")
  }
  return k
}

/**
 * URL-encodes a flat dict of params. Stripe accepts only
 * application/x-www-form-urlencoded bodies (no JSON) — keeps the
 * Authorization signature simple too.
 */
function encodeForm(params: Record<string, string | number | boolean | undefined | null>): string {
  const form = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    form.set(k, String(v))
  }
  return form.toString()
}

type StripeFetchOptions = {
  method: "GET" | "POST" | "DELETE"
  path: string
  body?: Record<string, string | number | boolean | undefined | null>
  /** When set, acts on the connected account (Stripe-Account header). */
  stripeAccount?: string | null
  /**
   * Opt-in, used only by the sandbox commercial-billing client. Absent for every
   * legacy caller, whose behavior is unchanged (env key, env base, no timeout).
   */
  commercial?: {
    secretKey: string
    apiBase: string
    /** Stripe replays the stored result for the same key within 24h. */
    idempotencyKey?: string
    timeoutMs: number
    /** Reviewed per-call API version override (meter endpoints). Default: the adapter pin. */
    apiVersion?: string
    /** Filled on success with the `Stripe-Version` the provider echoed. Never contains a secret. */
    responseMeta?: { stripeVersion: string | null }
  }
}

async function stripeFetch<T>(opts: StripeFetchOptions): Promise<T> {
  if (opts.commercial && opts.stripeAccount) {
    // Commercial billing is PLATFORM-only. A connected-account context is refused.
    throw new StripeError(500, "Commercial billing never acts on a connected account", "connect_context_refused")
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${opts.commercial?.secretKey ?? platformKey()}`,
    "Stripe-Version": opts.commercial?.apiVersion ?? STRIPE_API_VERSION,
  }
  if (opts.stripeAccount) {
    headers["Stripe-Account"] = opts.stripeAccount
  }
  if (opts.commercial?.idempotencyKey) {
    headers["Idempotency-Key"] = opts.commercial.idempotencyKey
  }

  let url = `${opts.commercial?.apiBase ?? STRIPE_API_BASE}${opts.path}`
  let body: string | undefined
  if (opts.method === "GET" && opts.body) {
    const qs = encodeForm(opts.body)
    if (qs) url += `?${qs}`
  } else if (opts.body) {
    body = encodeForm(opts.body)
    headers["Content-Type"] = "application/x-www-form-urlencoded"
  }

  let res: Response
  let text: string
  if (opts.commercial) {
    // Any transport failure or timeout is AMBIGUOUS: the provider may or may not
    // have acted. It is surfaced as status 0 and never as a definitive rejection.
    try {
      res = await fetch(url, {
        method: opts.method,
        headers,
        body,
        signal: AbortSignal.timeout(opts.commercial.timeoutMs),
      })
      text = await res.text()
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")
      throw new StripeError(0, timedOut ? "Stripe request timed out" : "Stripe request failed", timedOut ? "timeout" : "network_error")
    }
  } else {
    res = await fetch(url, { method: opts.method, headers, body })
    text = await res.text()
  }

  if (!res.ok) {
    let code: string | null = null
    // The commercial path never echoes a raw response body (it could carry payment or URL data).
    let message = opts.commercial ? "Stripe request rejected" : text.slice(0, 300)
    try {
      const parsed = JSON.parse(text) as {
        error?: { code?: string; message?: string }
      }
      code = parsed.error?.code ?? null
      if (parsed.error?.message) message = parsed.error.message
    } catch {
      // body wasn't JSON
    }
    throw new StripeError(res.status, message, code)
  }

  if (opts.commercial) {
    if (opts.commercial.responseMeta) opts.commercial.responseMeta.stripeVersion = res.headers.get("stripe-version")
    try {
      return JSON.parse(text) as T
    } catch {
      // A 2xx whose body cannot be read is an ambiguous outcome, not a failure.
      throw new StripeError(0, "Stripe returned an unreadable response", "unreadable_response")
    }
  }
  return JSON.parse(text) as T
}

// ---------- Connect onboarding ----------

export type StripeConnectedAccount = {
  id: string
  charges_enabled: boolean
  details_submitted: boolean
  email: string | null
}

export async function createConnectedAccount(input: {
  email?: string | null
  country?: string
}): Promise<StripeConnectedAccount> {
  return stripeFetch<StripeConnectedAccount>({
    method: "POST",
    path: "/accounts",
    body: {
      type: "standard",
      country: input.country ?? "US",
      email: input.email ?? null,
    },
  })
}

export async function getConnectedAccount(
  accountId: string
): Promise<StripeConnectedAccount> {
  return stripeFetch<StripeConnectedAccount>({
    method: "GET",
    path: `/accounts/${encodeURIComponent(accountId)}`,
  })
}

export type StripeAccountLink = {
  url: string
  expires_at: number
}

export async function createAccountOnboardingLink(input: {
  accountId: string
  refreshUrl: string
  returnUrl: string
}): Promise<StripeAccountLink> {
  // Confirm the Connect client ID is configured at link-creation time
  // so we fail fast with a clear error instead of an opaque Stripe one.
  connectClientId()
  return stripeFetch<StripeAccountLink>({
    method: "POST",
    path: "/account_links",
    body: {
      account: input.accountId,
      refresh_url: input.refreshUrl,
      return_url: input.returnUrl,
      type: "account_onboarding",
    },
  })
}

// ---------- Embedded Connect (Account Sessions) ----------

export type StripeAccountSession = {
  /** Short-lived secret consumed by @stripe/connect-js on the client. */
  client_secret: string
  /** Unix seconds; sessions are ~60 min and refresh automatically. */
  expires_at: number
}

/**
 * Mints an Account Session scoped to a single connected account, with
 * the embedded onboarding component enabled. This is the modern (2024+)
 * replacement for Stripe-hosted Account Links: the entire KYC + bank
 * + identity flow renders inside our own UI via
 * `<ConnectAccountOnboarding />`, so the operator never leaves Gradia.
 *
 * Docs: https://stripe.com/docs/connect/get-started-connect-embedded-components
 */
export async function createAccountSession(input: {
  accountId: string
  /** Set true to also enable Payments/Payouts dashboards later. */
  enablePayments?: boolean
  enablePayouts?: boolean
}): Promise<StripeAccountSession> {
  const body: Record<string, string | number | boolean> = {
    account: input.accountId,
    "components[account_onboarding][enabled]": true,
    // Sensible default: account-management lets the operator update
    // bank/identity later from inside Gradia without a re-onboard.
    "components[account_management][enabled]": true,
  }
  if (input.enablePayments) {
    body["components[payments][enabled]"] = true
  }
  if (input.enablePayouts) {
    body["components[payouts][enabled]"] = true
  }
  return stripeFetch<StripeAccountSession>({
    method: "POST",
    path: "/account_sessions",
    body,
  })
}

// ---------- Listing paid invoices (backfill) ----------

export type StripePaidInvoice = {
  id: string
  number: string | null
  hosted_invoice_url: string | null
  currency: string | null
  description: string | null
  amount_paid: number
  customer: string | null
  status_transitions: { paid_at: number | null } | null
  lines: { data?: Array<{ description?: string | null }> } | null
}

type StripeListPage<T> = {
  data: T[]
  has_more: boolean
}

/**
 * Iterates every paid invoice on the connected account, page by page.
 * Stripe caps page size at 100; we follow has_more / starting_after
 * until exhausted. Backfill callers typically have at most a few
 * hundred historical invoices.
 */
export async function* iteratePaidInvoices(
  stripeAccount: string
): AsyncGenerator<StripePaidInvoice, void, void> {
  let startingAfter: string | undefined
  for (;;) {
    const body: Record<string, string | number | boolean | undefined> = {
      status: "paid",
      limit: 100,
    }
    if (startingAfter) body.starting_after = startingAfter

    const page = await stripeFetch<StripeListPage<StripePaidInvoice>>({
      method: "GET",
      path: "/invoices",
      body,
      stripeAccount,
    })

    for (const inv of page.data) {
      yield inv
    }
    if (!page.has_more || page.data.length === 0) break
    startingAfter = page.data[page.data.length - 1].id
  }
}

// ---------- Subscription (platform-side: the Gradia plan) ----------

export type StripeCheckoutSession = {
  id: string
  url: string | null
}

// ---------- Packages (core, growth, scale) ----------

export type PackageSubscription = {
  id: string
  status: string
  customer: string | null
  current_period_start?: number | null
  metadata?: { shop_id?: string } | null
  items?: { data?: Array<{ id: string; price?: { id?: string; lookup_key?: string | null } }> }
}

/** Stripe's own current record. Every webhook reads this instead of trusting the order events arrive in. */
export function getPackageSubscription(id: string): Promise<PackageSubscription> {
  return stripeFetch<PackageSubscription>({ method: "GET", path: `/subscriptions/${encodeURIComponent(id)}` })
}

/** The one live price behind a lookup key. Refuses one whose amount isn't what Gradia shows. */
export async function priceIdFor(input: { lookupKey: string; priceCents: number; monthly: boolean }): Promise<string> {
  const found = await stripeFetch<{ data?: Array<{ id: string; unit_amount: number | null; currency: string; recurring?: { interval?: string; interval_count?: number } | null }> }>({
    method: "GET",
    path: "/prices",
    body: { "lookup_keys[0]": input.lookupKey, active: true, limit: 2 },
  })
  const [price, extra] = found.data ?? []
  const monthly = price?.recurring?.interval === "month" && (price.recurring.interval_count ?? 1) === 1
  if (!price || extra || price.currency !== "usd" || price.unit_amount !== input.priceCents || (input.monthly ? !monthly : Boolean(price.recurring))) {
    throw new StripeError(500, `Price ${input.lookupKey} is missing or doesn't match`, "price_mismatch")
  }
  return price.id
}

export function createPackageCheckout(input: {
  shopId: string
  priceId: string
  pack?: "credit" | "minute"
  customerId?: string | null
  customerEmail?: string | null
  successUrl: string
  cancelUrl: string
}): Promise<StripeCheckoutSession> {
  return stripeFetch<StripeCheckoutSession>({
    method: "POST",
    path: "/checkout/sessions",
    body: {
      mode: input.pack ? "payment" : "subscription",
      "line_items[0][price]": input.priceId,
      "line_items[0][quantity]": 1,
      client_reference_id: input.shopId,
      "metadata[shop_id]": input.shopId,
      ...(input.pack ? { "metadata[pack]": input.pack } : { "subscription_data[metadata][shop_id]": input.shopId }),
      ...(input.customerId ? { customer: input.customerId } : { customer_email: input.customerEmail ?? undefined }),
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
    },
  })
}

/** Stripe's own page: card, invoices, cancel. With `change`, it opens on the new package and shows the amount first. */
export function createPortalSession(input: {
  customerId: string
  returnUrl: string
  change?: { subscriptionId: string; itemId: string; priceId: string }
}): Promise<{ url: string }> {
  const flow = "flow_data[subscription_update_confirm]"
  return stripeFetch<{ url: string }>({
    method: "POST",
    path: "/billing_portal/sessions",
    body: {
      customer: input.customerId,
      return_url: input.returnUrl,
      ...(input.change
        ? {
            "flow_data[type]": "subscription_update_confirm",
            [`${flow}[subscription]`]: input.change.subscriptionId,
            [`${flow}[items][0][id]`]: input.change.itemId,
            [`${flow}[items][0][price]`]: input.change.priceId,
            [`${flow}[items][0][quantity]`]: 1,
          }
        : {}),
    },
  })
}

// ---------- Commercial platform billing transport (sandbox only) ----------

/** Resolved, already-validated sandbox configuration. See stripe-commercial.ts. */
export type CommercialStripeTransportConfig = {
  secretKey: string
  apiBase: string
  timeoutMs: number
}

/**
 * The ONE request path used by the commercial platform client. It reuses
 * stripeFetch (same pinned API version, same error shape) and adds only an
 * idempotency key and a hard timeout. It has no `stripeAccount` parameter:
 * commercial billing is PLATFORM billing and never acts on a connected account.
 */
export async function stripeCommercialRequest<T>(
  config: CommercialStripeTransportConfig,
  input: {
    // DELETE exists ONLY for the opt-in test-clock acceptance harness, which fences it behind an allowlist of
    // the exact test objects it created (`stripe-test-clock-acceptance.ts`). No other commercial caller uses it.
    method: "GET" | "POST" | "DELETE"
    path: string
    body?: Record<string, string | number | boolean | undefined | null>
    idempotencyKey?: string
    apiVersion?: string
    responseMeta?: { stripeVersion: string | null }
  }
): Promise<T> {
  return stripeFetch<T>({
    method: input.method,
    path: input.path,
    body: input.body,
    commercial: {
      secretKey: config.secretKey,
      apiBase: config.apiBase,
      timeoutMs: config.timeoutMs,
      idempotencyKey: input.idempotencyKey,
      apiVersion: input.apiVersion,
      responseMeta: input.responseMeta,
    },
  })
}

// ---------- Webhook signature verification ----------

/**
 * Verifies the Stripe-Signature header per Stripe's spec:
 *   - Header is `t={unix_seconds},v1={hex_hmac_sha256}` (and possibly
 *     more v1=... entries — any one matching is sufficient).
 *   - Signed payload is `${timestamp}.${rawBody}`.
 *   - HMAC-SHA256 with the endpoint's signing secret (whsec_...).
 *   - Reject ages > 5 minutes (replay protection).
 *
 * Returns true on valid + fresh signature; false on anything that
 * doesn't match. Fails closed when the secret isn't configured so
 * misconfig surfaces as 401 rather than silent acceptance.
 */
export function verifyStripeSignature(input: {
  rawBody: string
  signature: string | null
}): boolean {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim()
  if (!secret) return false
  if (!input.signature) return false

  let timestamp: string | null = null
  const candidateSignatures: string[] = []
  for (const part of input.signature.split(",")) {
    const [k, v] = part.trim().split("=")
    if (!k || !v) continue
    if (k === "t") timestamp = v
    else if (k === "v1") candidateSignatures.push(v)
  }
  if (!timestamp || candidateSignatures.length === 0) return false

  const ts = Number.parseInt(timestamp, 10)
  if (!Number.isFinite(ts)) return false
  const ageSeconds = Math.abs(Date.now() / 1000 - ts)
  if (ageSeconds > WEBHOOK_TOLERANCE_SECONDS) return false

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${input.rawBody}`)
    .digest("hex")
  const expectedBuf = Buffer.from(expected)

  for (const sig of candidateSignatures) {
    const sigBuf = Buffer.from(sig)
    if (sigBuf.length !== expectedBuf.length) continue
    try {
      if (timingSafeEqual(expectedBuf, sigBuf)) return true
    } catch {
      // length mismatch already filtered; ignore
    }
  }
  return false
}
