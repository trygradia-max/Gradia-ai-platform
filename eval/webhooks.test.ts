import { createHmac } from "node:crypto"
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest"

import { sendOpsAlert } from "@/lib/alerts"
import { encryptSecret } from "@/lib/crypto"
import { verifyTwilioSignature } from "@/lib/twilio"
import { verifyStripeSignature } from "@/lib/stripe"
import { verifyAurinkoSignature } from "@/lib/aurinko"

/**
 * Tier 1 (pure) — webhook signature verification. Every inbound webhook is a
 * security boundary: a verifier that silently starts accepting bad signatures
 * is a remote-write hole, and nothing crashes to tell you. Pure HMAC, so these
 * run free on every change. We forge valid signatures with the same scheme,
 * then assert tamper / wrong-secret / replay / missing-header all reject.
 *
 * P0-006 extends this suite (ADR-001 C3 — extend, never parallel-track) with
 * route-level tests for the Twilio inbound SMS handler: signature verification
 * strictly BEFORE the provider_events claim, claim strictly BEFORE side
 * effects, duplicates suppressed with the same success TwiML, and failures
 * marked so a provider retry can reprocess. DB and vendor layers are mocked
 * here; the real-Postgres proofs live in
 * eval/integration/twilio-inbound-replay.int.test.ts.
 *
 * P0-007 extends it again (same C3 condition, plus C5) for the Vapi webhook's
 * end-of-call branch: claim after per-shop secret verification, replay
 * suppression across transcript/metering/budget/call-record writes, strict
 * metering semantics (a lost usage write fails the event), and the
 * maxDuration < staleAfterSeconds lock. Real-Postgres proofs:
 * eval/integration/vapi-replay.int.test.ts.
 *
 * P0-008 extends it for the Twilio delivery-status callback route: signature
 * verification against the credential class that actually signed the request
 * (subaccount → BYO → env master — the subaccount fixture is the missing
 * case that let the bug ship), no credential fallback for unknown shops,
 * shop-scoped interaction updates, replay/out-of-order/unknown-sid behavior,
 * and fail-closed DB failure paths. Real-Postgres proofs:
 * eval/integration/twilio-status-callback.int.test.ts.
 */

// ── Route-dependency mocks (Twilio inbound route tests only — the pure
// signature suites above/below never touch these). Verifiers stay REAL.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/headers", () => ({ headers: async () => new Headers() }))
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => fakeDb.client(),
}))
vi.mock("@/lib/provider-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/provider-events")>()),
  claimProviderEvent: vi.fn(),
  completeProviderEvent: vi.fn(async () => true),
  failProviderEvent: vi.fn(async () => true),
}))
vi.mock("@/lib/customers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/customers")>()),
  findOrCreateCustomer: vi.fn(async () => ({ ok: false as const, error: "no customer" })),
}))
vi.mock("@/lib/memory", () => ({
  recordInteraction: vi.fn(async () => ({ ok: true as const, id: "int-1", embedded: false })),
}))
vi.mock("@/lib/alerts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/alerts")>()),
  sendOpsAlert: vi.fn(async () => ({
    delivered: false,
    reason: "unconfigured" as const,
    channels: { webhook: "unconfigured" as const, sms: "unconfigured" as const },
  })),
}))
vi.mock("@/lib/customer-context", () => ({
  getCrossChannelHint: vi.fn(async () => null),
}))
vi.mock("@/lib/knowledge", () => ({
  searchShopKnowledge: vi.fn(async () => []),
  formatKnowledgeForPrompt: vi.fn(() => ""),
}))
vi.mock("@/lib/credits", () => ({ creditStop: vi.fn(async () => null),
  recordUsage: vi.fn(async () => "written"),
}))
vi.mock("@/lib/pricing", () => ({
  getPricing: vi.fn(async () => ({})),
  priceUsage: vi.fn(() => ({ wholesale_cost: 1, retail_cost: 0 })),
}))
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 99, resetInSeconds: 60 })),
}))
vi.mock("@/lib/sms-classifier", () => ({
  classifySms: vi.fn(async () => ({
    status: "ok" as const,
    invoked: true as const,
    durationMs: 1,
    value: { is_lead: false, customer_name: "", vehicle: "", service: "", summary: "" },
  })),
}))
vi.mock("@/lib/sms-drafter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms-drafter")>()),
  draftSmsReply: vi.fn(async () => ({
    status: "held" as const,
    reason: "provider_failure" as const,
    reasons: ["provider_failure" as const],
    invoked: true,
    durationMs: 1,
  })),
}))

/** A boundary `ok` classification result (the route-level mocks return these). */
const classified = (v: Partial<{ is_lead: boolean; customer_name: string; vehicle: string; service: string; summary: string }>) => ({
  status: "ok" as const,
  invoked: true as const,
  durationMs: 1,
  value: { is_lead: false, customer_name: "", vehicle: "", service: "", summary: "", ...v },
})
const heldByProvider = {
  status: "held" as const,
  reason: "provider_failure" as const,
  reasons: ["provider_failure" as const],
  invoked: true,
  durationMs: 1,
}
vi.mock("@/lib/lead-intake", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/lead-intake")>()
  return {
    ...actual,
    recordLeadIntake: vi.fn(async () => ({
      status: "recorded" as const,
      envelopeId: "env-1",
      workflowId: "wf-1",
      transitionId: "tr-1",
      revision: 1,
      state: "identity_review" as const,
    })),
  }
})
// ── Vapi route dependencies (P0-007 suite below) ──
vi.mock("@/lib/call-records", () => ({
  persistCallRecord: vi.fn(async () => {}),
}))
vi.mock("@/lib/voice-provider", () => ({
  voiceBudgetState: vi.fn(async () => ({
    usedMinutes: 0,
    budget: 100,
    warn: false,
    over: false,
  })),
}))
vi.mock("@/lib/vapi-tools", () => ({
  captureLead: vi.fn(async () => "ok"),
  proposeBooking: vi.fn(async () => "ok"),
  quoteService: vi.fn(async () => "ok"),
  proposeQuote: vi.fn(async () => "ok"),
  lookupCustomerHistory: vi.fn(async () => "ok"),
  lookupShopPolicy: vi.fn(async () => "ok"),
  rescheduleAppointment: vi.fn(async () => "ok"),
  cancelAppointment: vi.fn(async () => "ok"),
}))

/**
 * Minimal chainable Supabase stub. Every chained method returns the same
 * thenable; terminals resolve the per-table result configured for the test.
 * Calls are logged (with args) so tests can assert which tables were (not)
 * written and how queries were scoped. `ops` optionally overrides the
 * result per opening operation (select/insert/update) on a table, so one
 * test can make a lookup succeed while the update on the same table fails.
 */
const fakeDb = {
  tables: {} as Record<string, { data: unknown; error: unknown }>,
  ops: {} as Record<string, Record<string, { data: unknown; error: unknown }>>,
  calls: [] as Array<{ table: string; method: string; args: unknown[] }>,
  reset() {
    this.tables = {}
    this.ops = {}
    this.calls = []
  },
  client() {
    return {
      rpc: async (name:string,args:unknown) => {
        if(name!=="record_sms_keyword"&&name!=="record_sms_status_evidence") throw new Error("Unexpected RPC")
        fakeDb.calls.push({table:name,method:"rpc",args:[args]})
        return fakeDb.tables[name] ?? {data:null,error:null}
      },
      from: (table: string) => {
        let op: string | null = null
        const resultFor = () =>
          (op ? fakeDb.ops[table]?.[op] : undefined) ??
          fakeDb.tables[table] ?? { data: null, error: null }
        const q: Record<string, unknown> = {
          then: (resolve: (v: unknown) => unknown) =>
            Promise.resolve(resultFor()).then(resolve),
        }
        for (const m of [
          "select", "eq", "is", "gt", "order", "limit", "insert", "update",
        ]) {
          q[m] = (...args: unknown[]) => {
            if (!op && (m === "select" || m === "insert" || m === "update")) {
              op = m
            }
            fakeDb.calls.push({ table, method: m, args })
            return q
          }
        }
        q.maybeSingle = () => Promise.resolve(resultFor())
        q.single = () => Promise.resolve(resultFor())
        return q
      },
    }
  },
}

const SECRETS: Record<string, string> = {
  TWILIO_AUTH_TOKEN: "twilio_test_token",
  STRIPE_WEBHOOK_SECRET: "whsec_test_secret",
  AURINKO_SIGNING_SECRET: "aurinko_test_secret",
  VAPI_WEBHOOK_SECRET: "vapi_test_secret",
}

const saved: Record<string, string | undefined> = {}
beforeAll(() => {
  for (const [k, v] of Object.entries(SECRETS)) {
    saved[k] = process.env[k]
    process.env[k] = v
  }
})
afterAll(() => {
  for (const k of Object.keys(SECRETS)) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const nowSec = () => Math.floor(Date.now() / 1000)
const STALE = () => nowSec() - 100_000 // well outside any replay window

describe("Twilio (HMAC-SHA1 over url + sorted form pairs)", () => {
  const url = "https://app.test/api/twilio/sms"
  const form = new URLSearchParams({
    From: "+15035550133",
    To: "+15035550111",
    Body: "do you do ceramic?",
  })
  const sign = (u: string, f: URLSearchParams) => {
    let s = u
    for (const k of [...f.keys()].sort()) s += k + (f.get(k) ?? "")
    return createHmac("sha1", SECRETS.TWILIO_AUTH_TOKEN).update(s).digest("base64")
  }

  it("accepts a valid signature", () => {
    expect(verifyTwilioSignature({ url, form, signature: sign(url, form) })).toBe(true)
  })
  it("rejects a tampered body", () => {
    const sig = sign(url, form)
    const tampered = new URLSearchParams(form)
    tampered.set("Body", "free money")
    expect(verifyTwilioSignature({ url, form: tampered, signature: sig })).toBe(false)
  })
  it("rejects a signature made with the wrong token", () => {
    const bad = createHmac("sha1", "wrong").update(url).digest("base64")
    expect(verifyTwilioSignature({ url, form, signature: bad })).toBe(false)
  })
  it("rejects a missing signature", () => {
    expect(verifyTwilioSignature({ url, form, signature: null })).toBe(false)
  })
})

describe("Stripe (HMAC-SHA256 over `t.body`, with replay window)", () => {
  const body = JSON.stringify({ id: "evt_1", type: "invoice.paid" })
  const header = (ts: number, secret = SECRETS.STRIPE_WEBHOOK_SECRET, b = body) => {
    const v1 = createHmac("sha256", secret).update(`${ts}.${b}`).digest("hex")
    return `t=${ts},v1=${v1}`
  }

  it("accepts a valid, fresh signature", () => {
    expect(verifyStripeSignature({ rawBody: body, signature: header(nowSec()) })).toBe(true)
  })
  it("rejects a tampered body", () => {
    const sig = header(nowSec())
    expect(verifyStripeSignature({ rawBody: body + " ", signature: sig })).toBe(false)
  })
  it("rejects a replayed (stale-timestamp) signature", () => {
    expect(verifyStripeSignature({ rawBody: body, signature: header(STALE()) })).toBe(false)
  })
  it("rejects the wrong secret and a missing header", () => {
    expect(verifyStripeSignature({ rawBody: body, signature: header(nowSec(), "whsec_wrong") })).toBe(false)
    expect(verifyStripeSignature({ rawBody: body, signature: null })).toBe(false)
  })
})

describe("Aurinko (HMAC-SHA256 over `v0:ts:body`, 5-min window)", () => {
  const body = JSON.stringify({ subscription: 1, notifications: [] })
  const sign = (ts: number, b = body, secret = SECRETS.AURINKO_SIGNING_SECRET) =>
    createHmac("sha256", secret).update(`v0:${ts}:${b}`).digest("hex")

  it("accepts a valid, fresh signature", () => {
    const ts = nowSec()
    expect(verifyAurinkoSignature({ rawBody: body, timestamp: String(ts), signature: sign(ts) })).toBe(true)
  })
  it("rejects a tampered body", () => {
    const ts = nowSec()
    expect(verifyAurinkoSignature({ rawBody: body + "x", timestamp: String(ts), signature: sign(ts) })).toBe(false)
  })
  it("rejects a replayed (stale-timestamp) signature", () => {
    const ts = STALE()
    expect(verifyAurinkoSignature({ rawBody: body, timestamp: String(ts), signature: sign(ts) })).toBe(false)
  })
  it("rejects a missing timestamp or signature", () => {
    expect(verifyAurinkoSignature({ rawBody: body, timestamp: null, signature: sign(nowSec()) })).toBe(false)
    expect(verifyAurinkoSignature({ rawBody: body, timestamp: String(nowSec()), signature: null })).toBe(false)
  })
})

describe("Aurinko webhook route — subscription validation ping vs signed notifications", () => {
  // Aurinko's "Notification URL Verification": on subscription create it
  // POSTs `?validationToken=<random>` and requires the token echoed back as
  // text/plain 200. The route used to run signature verification first and
  // 401 the ping, so createMessagesSubscription failed and Gmail connections
  // never persisted (founder repro 2026-09-02: accounts with tokens, zero
  // subscriptions). The echo must come BEFORE verification and touch
  // nothing; every real notification must still be signed.
  const ROUTE_URL = "https://app.test/api/aurinko/webhook"
  const notification = JSON.stringify({
    subscription: 1,
    resource: "/email/messages",
    accountId: 4242,
    payloads: [{ id: "msg_1", changeType: "created" }],
  })
  const sign = (ts: number, b: string) =>
    createHmac("sha256", SECRETS.AURINKO_SIGNING_SECRET).update(`v0:${ts}:${b}`).digest("hex")

  let AURINKO_POST: (req: Request) => Promise<Response>
  beforeAll(async () => {
    ;({ POST: AURINKO_POST } = await import("@/app/api/aurinko/webhook/route"))
  })
  beforeEach(() => {
    vi.clearAllMocks()
    fakeDb.reset()
  })

  it("echoes the validation token as text/plain 200 with no signature and no side effects", async () => {
    const token = "aurinko-validation-7f3a"
    const res = await AURINKO_POST(
      new Request(`${ROUTE_URL}?validationToken=${encodeURIComponent(token)}`, {
        method: "POST",
        body: "",
      })
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toMatch(/^text\/plain/)
    expect(await res.text()).toBe(token)
    expect(fakeDb.calls).toHaveLength(0)
  })

  it("echoes the token even when the ping carries no body and unrelated headers", async () => {
    const res = await AURINKO_POST(
      new Request(`${ROUTE_URL}?validationToken=abc123`, {
        method: "POST",
        headers: { "content-type": "application/json" },
      })
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("abc123")
    expect(fakeDb.calls).toHaveLength(0)
  })

  it("a real notification without a signature still 401s — the bypass is the validation ping only", async () => {
    const res = await AURINKO_POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: notification,
      })
    )
    expect(res.status).toBe(401)
    expect(fakeDb.calls).toHaveLength(0)
  })

  it("an empty validationToken is not a ping — unsigned request still 401s", async () => {
    const res = await AURINKO_POST(
      new Request(`${ROUTE_URL}?validationToken=`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: notification,
      })
    )
    expect(res.status).toBe(401)
    expect(fakeDb.calls).toHaveLength(0)
  })

  it("a forged signature on a real notification still 401s", async () => {
    const ts = nowSec()
    const res = await AURINKO_POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-aurinko-request-timestamp": String(ts),
          "x-aurinko-signature": sign(ts, notification + "x"),
        },
        body: notification,
      })
    )
    expect(res.status).toBe(401)
    expect(fakeDb.calls).toHaveLength(0)
  })

  it("a correctly signed notification passes verification and reaches the shop lookup", async () => {
    fakeDb.tables.shops = { data: null, error: null }
    const ts = nowSec()
    const res = await AURINKO_POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-aurinko-request-timestamp": String(ts),
          "x-aurinko-signature": sign(ts, notification),
        },
        body: notification,
      })
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, skipped: "no shop" })
    expect(fakeDb.calls.some((c) => c.table === "shops" && c.method === "select")).toBe(true)
  })
})

describe("Twilio inbound SMS route — claim after verify + replay suppression (P0-006, ADR-001 C3)", () => {
  const ROUTE_URL = "https://app.test/api/twilio/sms"
  const SID = "SM_p0006_test"
  const SHOP = {
    id: "shop-1",
    owner_id: "owner-1",
    name: "Test Shop",
    twilio_phone_number: "+15035550111",
  }

  const signRoute = (u: string, f: URLSearchParams) => {
    let s = u
    for (const k of [...f.keys()].sort()) s += k + (f.get(k) ?? "")
    return createHmac("sha1", SECRETS.TWILIO_AUTH_TOKEN).update(s).digest("base64")
  }

  const makeForm = (over: Record<string, string> = {}) =>
    new URLSearchParams({
      MessageSid: SID,
      AccountSid: "ACtest",
      From: "+15035550133",
      To: "+15035550111",
      Body: "do you do ceramic?",
      ...over,
    })

  /** sig: undefined → sign correctly; null → omit header; string → use as-is. */
  const post = (form: URLSearchParams, sig?: string | null) => {
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
    }
    if (sig !== null) headers["x-twilio-signature"] = sig ?? signRoute(ROUTE_URL, form)
    return POST(new Request(ROUTE_URL, { method: "POST", headers, body: form.toString() }))
  }

  const claimed = (outcome = "claimed", attempts = 1) => ({
    outcome,
    id: "pe-1",
    attempts,
    shouldProcess: ["claimed", "reclaimed_failed", "reclaimed_stale"].includes(outcome),
  })

  let POST: (req: Request) => Promise<Response>
  /* eslint-disable @typescript-eslint/no-explicit-any */
  let claimMock: any
  let completeMock: any
  let failMock: any
  let recordInteractionMock: any
  let classifyMock: any
  let recordUsageMock: any
  let findOrCreateMock: any
  let rateLimitMock: any
  let draftMock: any
  let intakeMock: any
  /* eslint-enable @typescript-eslint/no-explicit-any */

  const savedEnv: Record<string, string | undefined> = {}
  beforeAll(async () => {
    // The route derives its public URL from GRADIA_DASHBOARD_URL /
    // forwarded headers; pin the test to the raw request URL.
    for (const k of ["GRADIA_DASHBOARD_URL", "TWILIO_ACCOUNT_SID", "TWILIO_PILOT_SHOP_NUMBERS"]) {
      savedEnv[k] = process.env[k]
    }
    delete process.env.GRADIA_DASHBOARD_URL
    process.env.TWILIO_ACCOUNT_SID = "ACtest"
    // The fixture shop has no credentials of its own: it is an explicitly
    // allowlisted pilot on the master account (I1).
    process.env.TWILIO_PILOT_SHOP_NUMBERS = "shop-1=+15035550111"
    ;({ POST } = await import("@/app/api/twilio/sms/route"))
    claimMock = vi.mocked((await import("@/lib/provider-events")).claimProviderEvent)
    completeMock = vi.mocked((await import("@/lib/provider-events")).completeProviderEvent)
    failMock = vi.mocked((await import("@/lib/provider-events")).failProviderEvent)
    recordInteractionMock = vi.mocked((await import("@/lib/memory")).recordInteraction)
    classifyMock = vi.mocked((await import("@/lib/sms-classifier")).classifySms)
    recordUsageMock = vi.mocked((await import("@/lib/credits")).recordUsage)
    findOrCreateMock = vi.mocked((await import("@/lib/customers")).findOrCreateCustomer)
    rateLimitMock = vi.mocked((await import("@/lib/rate-limit")).checkRateLimit)
    draftMock = vi.mocked((await import("@/lib/sms-drafter")).draftSmsReply)
    intakeMock = vi.mocked((await import("@/lib/lead-intake")).recordLeadIntake)
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    fakeDb.reset()
    fakeDb.tables.shops = { data: SHOP, error: null }
    fakeDb.tables.pending_actions = { data: { id: "pa-1" }, error: null }
    fakeDb.tables.interactions = { data: [], error: null }
    claimMock.mockResolvedValue(claimed())
    completeMock.mockResolvedValue(true)
    failMock.mockResolvedValue(true)
    recordInteractionMock.mockResolvedValue({ ok: true, id: "int-1", embedded: false })
    classifyMock.mockResolvedValue(classified({ is_lead: false }))
    recordUsageMock.mockResolvedValue("written")
    findOrCreateMock.mockResolvedValue({ ok: false, error: "no customer" })
    rateLimitMock.mockResolvedValue({ allowed: true, remaining: 99, resetInSeconds: 60 })
    draftMock.mockResolvedValue(heldByProvider)
    intakeMock.mockResolvedValue({
      status: "recorded",
      envelopeId: "env-1",
      workflowId: "wf-1",
      transitionId: "tr-1",
      revision: 1,
      state: "identity_review",
    })
  })

  it("rejects a forged signature BEFORE any claim — no provider_events reach, no side effects", async () => {
    const res = await post(makeForm(), "not-a-real-signature")
    expect(res.status).toBe(401)
    expect(claimMock).not.toHaveBeenCalled()
    expect(intakeMock).not.toHaveBeenCalled()
    expect(recordInteractionMock).not.toHaveBeenCalled()
    expect(classifyMock).not.toHaveBeenCalled()
    expect(recordUsageMock).not.toHaveBeenCalled()
  })

  it("rejects a missing signature without claiming", async () => {
    const res = await post(makeForm(), null)
    expect(res.status).toBe(401)
    expect(claimMock).not.toHaveBeenCalled()
    expect(intakeMock).not.toHaveBeenCalled()
  })

  it("a shop without its own credentials and not allowlisted is refused, even master-signed — no claim (I1)", async () => {
    process.env.TWILIO_PILOT_SHOP_NUMBERS = ""
    try {
      const res = await post(makeForm())
      expect(res.status).toBe(401)
      expect(claimMock).not.toHaveBeenCalled()
      expect(intakeMock).not.toHaveBeenCalled()
    } finally {
      process.env.TWILIO_PILOT_SHOP_NUMBERS = "shop-1=+15035550111"
    }
  })

  it("a forged request cannot poison a MessageSid — the legitimate delivery still processes", async () => {
    const forged = await post(makeForm(), "forged-signature")
    expect(forged.status).toBe(401)
    expect(claimMock).not.toHaveBeenCalled()
    expect(intakeMock).not.toHaveBeenCalled()

    const real = await post(makeForm())
    expect(real.status).toBe(200)
    expect(claimMock).toHaveBeenCalledTimes(1)
    expect(intakeMock).toHaveBeenCalledTimes(1)
    expect(claimMock.mock.calls[0][1]).toMatchObject({
      provider: "twilio",
      eventId: SID,
      shopId: SHOP.id,
    })
  })

  it("valid first delivery: claims before any side effect, processes once, completes, stages one card", async () => {
    classifyMock.mockResolvedValue(
      classified({
        is_lead: true,
        customer_name: "Dana",
        service: "ceramic coating",
        vehicle: "",
        summary: "wants ceramic",
      })
    )
    const res = await post(makeForm())
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("<Response></Response>")

    // Ordering: claim strictly before the intake write, then the rest.
    expect(claimMock).toHaveBeenCalledTimes(1)
    expect(intakeMock).toHaveBeenCalledTimes(1)
    expect(claimMock.mock.invocationCallOrder[0]).toBeLessThan(
      intakeMock.mock.invocationCallOrder[0]
    )
    expect(intakeMock.mock.invocationCallOrder[0]).toBeLessThan(
      recordInteractionMock.mock.invocationCallOrder[0]
    )
    expect(intakeMock.mock.calls[0][1]).toEqual({
      shopId: SHOP.id,
      channel: "sms",
      provider: "twilio",
      providerEventId: SID,
      receivedAt: expect.any(String),
      evidenceRef: null,
      threadKey: null,
      payload: { phone: "+15035550133", message: "do you do ceramic?" },
    })
    expect(claimMock.mock.invocationCallOrder[0]).toBeLessThan(
      recordInteractionMock.mock.invocationCallOrder[0]
    )
    expect(claimMock.mock.invocationCallOrder[0]).toBeLessThan(
      classifyMock.mock.invocationCallOrder[0]
    )
    expect(recordInteractionMock).toHaveBeenCalledTimes(1)
    expect(classifyMock).toHaveBeenCalledTimes(1)
    expect(recordUsageMock).toHaveBeenCalledTimes(1)
    expect(completeMock).toHaveBeenCalledWith(expect.anything(), "twilio", SID)
    expect(failMock).not.toHaveBeenCalled()
  })

  it("duplicate after completion: same success TwiML, ZERO side effects", async () => {
    claimMock.mockResolvedValue(claimed("duplicate_completed"))
    const res = await post(makeForm())
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("<Response></Response>")
    expect(recordInteractionMock).not.toHaveBeenCalled()
    expect(intakeMock).not.toHaveBeenCalled()
    expect(classifyMock).not.toHaveBeenCalled()
    expect(recordUsageMock).not.toHaveBeenCalled()
    expect(completeMock).not.toHaveBeenCalled()
    expect(fakeDb.calls.filter((c) => c.table !== "shops")).toHaveLength(0)
  })

  it("duplicate while the winner is still processing: loser exits cleanly with success", async () => {
    claimMock.mockResolvedValue(claimed("duplicate_processing"))
    const res = await post(makeForm())
    expect(res.status).toBe(200)
    expect(intakeMock).not.toHaveBeenCalled()
    expect(recordInteractionMock).not.toHaveBeenCalled()
    expect(completeMock).not.toHaveBeenCalled()
    expect(failMock).not.toHaveBeenCalled()
  })

  it("claim storage failure fails closed — 5xx, nothing processed unguarded", async () => {
    claimMock.mockRejectedValue(new Error("db unreachable"))
    const res = await post(makeForm())
    expect(res.status).toBe(500)
    expect(intakeMock).not.toHaveBeenCalled()
    expect(recordInteractionMock).not.toHaveBeenCalled()
    expect(classifyMock).not.toHaveBeenCalled()
  })

  it("an intake write failure fails the claim before a customer lookup or interaction", async () => {
    intakeMock.mockRejectedValue(new Error("intake down"))
    const res = await post(makeForm())
    expect(res.status).toBe(500)
    expect(intakeMock).toHaveBeenCalledTimes(1)
    expect(findOrCreateMock).not.toHaveBeenCalled()
    expect(recordInteractionMock).not.toHaveBeenCalled()
    expect(classifyMock).not.toHaveBeenCalled()
    expect(failMock).toHaveBeenCalledTimes(1)
    expect(completeMock).not.toHaveBeenCalled()
  })

  it("processing failure marks the claim failed and returns 5xx so a retry can reprocess", async () => {
    recordInteractionMock.mockResolvedValue({ ok: false, error: "insert exploded" })
    const res = await post(makeForm())
    expect(res.status).toBe(500)
    expect(failMock).toHaveBeenCalledWith(
      expect.anything(),
      "twilio",
      SID,
      expect.any(Error)
    )
    expect(completeMock).not.toHaveBeenCalled()
  })

  it("unexpected classifier crash (a throw, not a boundary hold): still meters once, fails the claim, 5xx so the provider retries", async () => {
    classifyMock.mockRejectedValue(new Error("anthropic down"))
    const res = await post(makeForm())
    expect(res.status).toBe(500)
    expect(recordUsageMock).toHaveBeenCalledTimes(1)
    expect(failMock).toHaveBeenCalledTimes(1)
    expect(completeMock).not.toHaveBeenCalled()
  })

  it("provider outage/timeout/malformed output is a truthful HOLD: metered, one content-free marker, no lead card, no draft, claim completes", async () => {
    classifyMock.mockResolvedValue(heldByProvider)
    const res = await post(makeForm())
    expect(res.status).toBe(200)
    expect(recordUsageMock).toHaveBeenCalledTimes(1)
    expect(completeMock).toHaveBeenCalledTimes(1)
    expect(failMock).not.toHaveBeenCalled()
    expect(draftMock).not.toHaveBeenCalled()
    expect(fakeDb.calls.filter((c) => c.table === "pending_actions")).toHaveLength(0)
    const inserts = fakeDb.calls.filter((c) => c.table === "interactions" && c.method === "insert")
    expect(inserts).toHaveLength(1)
    const row = inserts[0].args[0] as { role: string; content: string; metadata: Record<string, unknown> }
    expect(row.role).toBe("system")
    expect(row.metadata).toMatchObject({ source: "provider_boundary", kind: "hold", stage: "classify", reasons: ["provider_failure"] })
    expect(JSON.stringify(row)).not.toContain("ceramic")
  })

  it("a real metering write failure fails the claim BEFORE any staging — retryable 5xx, no card", async () => {
    classifyMock.mockResolvedValue(classified({ is_lead: true, summary: "would stage" }))
    recordUsageMock.mockResolvedValue("failed")
    const res = await post(makeForm())
    expect(res.status).toBe(500)
    expect(failMock).toHaveBeenCalledTimes(1)
    expect(completeMock).not.toHaveBeenCalled()
    // Nothing non-idempotent staged downstream of the lost ledger write.
    expect(
      fakeDb.calls.filter((c) => c.table === "pending_actions")
    ).toHaveLength(0)
  })

  it("a duplicate metering write is idempotent success — processing continues and completes", async () => {
    classifyMock.mockResolvedValue(classified({ is_lead: true, summary: "stages fine" }))
    recordUsageMock.mockResolvedValue("duplicate")
    const res = await post(makeForm())
    expect(res.status).toBe(200)
    expect(completeMock).toHaveBeenCalledTimes(1)
    expect(failMock).not.toHaveBeenCalled()
  })

  it("retry after failure (reclaimed_failed) reprocesses but never re-inserts the interaction", async () => {
    claimMock.mockResolvedValue(claimed("reclaimed_failed", 2))
    fakeDb.tables.interactions = { data: [{ id: "int-existing" }], error: null }
    const res = await post(makeForm())
    expect(res.status).toBe(200)
    expect(intakeMock).toHaveBeenCalledTimes(1)
    expect(intakeMock.mock.calls[0][1]).toMatchObject({
      shopId: SHOP.id,
      provider: "twilio",
      providerEventId: SID,
      threadKey: null,
    })
    expect(recordInteractionMock).not.toHaveBeenCalled() // deduped on reprocess
    expect(classifyMock).toHaveBeenCalledTimes(1) // pipeline still completes
    expect(completeMock).toHaveBeenCalledTimes(1)
  })

  it("retry after an early failure (nothing written yet) records the interaction exactly once", async () => {
    claimMock.mockResolvedValue(claimed("reclaimed_failed", 2))
    fakeDb.tables.interactions = { data: [], error: null }
    const res = await post(makeForm())
    expect(res.status).toBe(200)
    expect(recordInteractionMock).toHaveBeenCalledTimes(1)
  })

  it("a signed request without a MessageSid is acknowledged but never claimed or processed", async () => {
    const form = makeForm()
    form.delete("MessageSid")
    const res = await post(form)
    expect(res.status).toBe(200)
    expect(claimMock).not.toHaveBeenCalled()
    expect(intakeMock).not.toHaveBeenCalled()
    expect(recordInteractionMock).not.toHaveBeenCalled()
  })

  it("unknown To number (no tenant): acknowledged safely, no claim, no side effects", async () => {
    fakeDb.tables.shops = { data: null, error: null }
    const res = await post(makeForm())
    expect(res.status).toBe(200)
    expect(claimMock).not.toHaveBeenCalled()
    expect(intakeMock).not.toHaveBeenCalled()
    expect(recordInteractionMock).not.toHaveBeenCalled()
  })

  it("shop lookup outage fails closed with 5xx before any claim", async () => {
    fakeDb.tables.shops = { data: null, error: { message: "pg down" } }
    const res = await post(makeForm())
    expect(res.status).toBe(500)
    expect(claimMock).not.toHaveBeenCalled()
    expect(intakeMock).not.toHaveBeenCalled()
  })

  it("malformed payload (missing From/To) is acknowledged with zero side effects", async () => {
    const res = await post(new URLSearchParams({ MessageSid: SID }))
    expect(res.status).toBe(200)
    expect(claimMock).not.toHaveBeenCalled()
    expect(intakeMock).not.toHaveBeenCalled()
    expect(recordInteractionMock).not.toHaveBeenCalled()
  })

  it("non-lead message completes the claim without staging any card", async () => {
    classifyMock.mockResolvedValue(classified({ is_lead: false }))
    const res = await post(makeForm())
    expect(res.status).toBe(200)
    expect(completeMock).toHaveBeenCalledTimes(1)
  })

  it("STOP applies consent exactly once; a replayed STOP applies nothing", async () => {
    findOrCreateMock.mockResolvedValue({
      ok: true,
      customer: { id: "cust-1" },
      created: false,
    })
    const stopForm = makeForm({ Body: "STOP" })
    const first = await post(stopForm)
    expect(first.status).toBe(200)
    const consentWrites = fakeDb.calls.filter(
      (c) => c.table === "record_sms_keyword" && c.method === "rpc"
    )
    expect(consentWrites).toHaveLength(1)
    expect(consentWrites[0].args[0]).toMatchObject({p_customer:"cust-1",p_opted_in:false})
    expect(intakeMock).toHaveBeenCalledTimes(1)
    expect(intakeMock.mock.calls[0][1].payload).toEqual({
      phone: "+15035550133",
      message: "STOP",
    })
    expect(intakeMock.mock.calls[0][1].threadKey).toBeNull()

    // Replay of the SAME MessageSid: suppressed — no second consent write.
    fakeDb.calls = []
    claimMock.mockResolvedValue(claimed("duplicate_completed"))
    const replay = await post(stopForm)
    expect(replay.status).toBe(200)
    expect(
      fakeDb.calls.filter((c) => c.table === "record_sms_keyword" && c.method === "rpc")
    ).toHaveLength(0)
    expect(intakeMock).toHaveBeenCalledTimes(1)
  })

  describe("SMS keyword consent is explicit, whole-message, STOP-safe", () => {
    const consentCalls = () =>
      fakeDb.calls.filter((c) => c.table === "record_sms_keyword" && c.method === "rpc")
    beforeEach(() => {
      findOrCreateMock.mockResolvedValue({ ok: true, customer: { id: "cust-1" }, created: false })
    })

    it("exploit: prose containing 'start' after STOP writes no consent and cannot lift suppression", async () => {
      for (const body of [
        "when can you start on my car?",
        "Can we start Monday?",
        "please subscribe me to nothing",
        "I'd like to opt in to the detail package",
      ]) {
        fakeDb.calls = []
        claimMock.mockResolvedValue(claimed("claimed"))
        const res = await post(makeForm({ Body: body }))
        expect(res.status).toBe(200)
        expect(consentCalls(), body).toHaveLength(0)
      }
    })

    it("a valid explicit START is scoped to this shop/customer/sender and opts in", async () => {
      const res = await post(makeForm({ Body: " Start! " }))
      expect(res.status).toBe(200)
      expect(consentCalls()).toHaveLength(1)
      expect(consentCalls()[0].args[0]).toEqual({
        p_shop: "shop-1",
        p_customer: "cust-1",
        p_destination: "+15035550133",
        p_opted_in: true,
      })
    })

    it("opt-out wins: STOP-containing text never opts in, even alongside START", async () => {
      for (const body of ["stop start", "START STOP", "please stop, start later"]) {
        fakeDb.calls = []
        claimMock.mockResolvedValue(claimed("claimed"))
        await post(makeForm({ Body: body }))
        expect(consentCalls(), body).toHaveLength(1)
        expect(consentCalls()[0].args[0]).toMatchObject({ p_opted_in: false })
      }
    })

    it("replayed START applies nothing a second time", async () => {
      await post(makeForm({ Body: "START" }))
      expect(consentCalls()).toHaveLength(1)
      fakeDb.calls = []
      claimMock.mockResolvedValue(claimed("duplicate_completed"))
      await post(makeForm({ Body: "START" }))
      expect(consentCalls()).toHaveLength(0)
    })
  })

  it("a consent write failure fails the claim (compliance never fails silently)", async () => {
    findOrCreateMock.mockResolvedValue({
      ok: true,
      customer: { id: "cust-1" },
      created: false,
    })
    fakeDb.tables.record_sms_keyword = { data: null, error: { message: "rls denied" } }
    const res = await post(makeForm({ Body: "STOP" }))
    expect(res.status).toBe(500)
    expect(failMock).toHaveBeenCalledTimes(1)
  })

  describe("an inbound opt-out is never acknowledged without a recorded suppression", () => {
    const consentCalls = () =>
      fakeDb.calls.filter((c) => c.table === "record_sms_keyword" && c.method === "rpc")
    const alerts = () => vi.mocked(sendOpsAlert).mock.calls.map((c) => c[0])
    const resolved = { ok: true, customer: { id: "cust-1" }, created: false }

    it("exploit: identity resolution keeps failing on STOP — 5xx and a failed claim, never a 200 with the STOP dropped", async () => {
      findOrCreateMock.mockResolvedValue({ ok: false, error: "connection reset" })
      const res = await post(makeForm({ Body: "STOP" }))
      expect(res.status).toBe(500)
      expect(failMock).toHaveBeenCalledTimes(1)
      expect(completeMock).not.toHaveBeenCalled()
      // The evidence still lands so an operator can see what was asked.
      expect(intakeMock).toHaveBeenCalledTimes(1)
      expect(recordInteractionMock).toHaveBeenCalledTimes(1)
      expect(classifyMock).not.toHaveBeenCalled()
    })

    it("an unrecorded opt-out pages once with the shop and MessageSid, and no customer content", async () => {
      findOrCreateMock.mockResolvedValue({ ok: false, error: "connection reset +15035550133" })
      await post(makeForm({ Body: "STOP texting Dana" }))
      expect(alerts()).toHaveLength(1)
      expect(alerts()[0]).toMatchObject({
        severity: "SEV-1",
        source: "twilio/sms-opt-out",
        refs: { shop_id: "shop-1", message_sid: SID },
      })
      // Distinct per message: burst dedupe must not hide a second person's STOP.
      expect(alerts()[0].title).toContain(SID)
      const text = JSON.stringify(alerts())
      for (const leak of ["5035550133", "Dana", "connection reset"]) expect(text).not.toContain(leak)
    })

    it("a transient resolution failure is retried in-process and the suppression lands", async () => {
      findOrCreateMock
        .mockResolvedValueOnce({ ok: false, error: "connection reset" })
        .mockResolvedValue(resolved)
      const res = await post(makeForm({ Body: "STOP" }))
      expect(res.status).toBe(200)
      expect(consentCalls()).toHaveLength(1)
      expect(consentCalls()[0].args[0]).toEqual({
        p_shop: "shop-1",
        p_customer: "cust-1",
        p_destination: "+15035550133",
        p_opted_in: false,
      })
      expect(recordInteractionMock.mock.calls[0][1].customerId).toBe("cust-1")
      expect(alerts()).toHaveLength(0)
    })

    it("a thrown resolution error is treated like a failed one (bounded attempts)", async () => {
      findOrCreateMock.mockRejectedValue(new Error("fetch failed"))
      const res = await post(makeForm({ Body: "STOP" }))
      expect(res.status).toBe(500)
      expect(findOrCreateMock).toHaveBeenCalledTimes(3)
      expect(recordInteractionMock).toHaveBeenCalledTimes(1)
      expect(alerts()).toHaveLength(1)
    })

    it("a later failure cannot cost the opt-out: suppression is written before intake and the thread", async () => {
      findOrCreateMock.mockResolvedValue(resolved)
      intakeMock.mockRejectedValue(new Error("intake down"))
      const res = await post(makeForm({ Body: "STOP" }))
      expect(res.status).toBe(500)
      expect(consentCalls()).toHaveLength(1)
      expect(alerts()).toHaveLength(0) // recorded: nothing to page about
    })

    it("a suppression write failure keeps the thread linked to the resolved customer, and pages", async () => {
      findOrCreateMock.mockResolvedValue(resolved)
      fakeDb.tables.record_sms_keyword = { data: null, error: { message: "rls denied" } }
      const res = await post(makeForm({ Body: "STOP" }))
      expect(res.status).toBe(500)
      expect(recordInteractionMock.mock.calls[0][1].customerId).toBe("cust-1")
      expect(alerts()).toHaveLength(1)
    })

    it("an intake outage on top of an unrecorded opt-out still pages", async () => {
      findOrCreateMock.mockResolvedValue({ ok: false, error: "connection reset" })
      intakeMock.mockRejectedValue(new Error("intake down"))
      const res = await post(makeForm({ Body: "STOP" }))
      expect(res.status).toBe(500)
      expect(alerts()).toHaveLength(1)
    })

    it("a claim-storage outage on a signed STOP pages; a non-opt-out or an unsigned STOP does not", async () => {
      claimMock.mockRejectedValue(new Error("db unreachable"))
      expect((await post(makeForm({ Body: "STOP" }))).status).toBe(500)
      expect(alerts()).toHaveLength(1)
      vi.mocked(sendOpsAlert).mockClear()
      expect((await post(makeForm())).status).toBe(500)
      expect((await post(makeForm({ Body: "STOP" }), "forged")).status).toBe(401)
      expect(alerts()).toHaveLength(0)
    })

    it("a sender Gradia could never text (short code footer) is stored, not failed or paged", async () => {
      const res = await post(makeForm({ From: "72345", Body: "Sale today! Reply STOP to end" }))
      expect(res.status).toBe(200)
      expect(consentCalls()).toHaveLength(0)
      expect(recordInteractionMock).toHaveBeenCalledTimes(1)
      expect(alerts()).toHaveLength(0)
    })

    it("an unfinished duplicate of an opt-out is 503, never a 200, with zero side effects", async () => {
      for (const outcome of ["duplicate_processing", "duplicate_failed"] as const) {
        claimMock.mockResolvedValue(claimed(outcome))
        expect((await post(makeForm({ Body: "STOP" }))).status, outcome).toBe(503)
      }
      claimMock.mockResolvedValue(claimed("duplicate_completed"))
      expect((await post(makeForm({ Body: "STOP" }))).status).toBe(200)
      claimMock.mockResolvedValue(claimed("duplicate_processing"))
      expect((await post(makeForm({ Body: "START" }))).status).toBe(200)
      expect((await post(makeForm({ From: "72345", Body: "Reply STOP to end" }))).status).toBe(200)
      expect(findOrCreateMock).not.toHaveBeenCalled()
      expect(intakeMock).not.toHaveBeenCalled()
      expect(recordInteractionMock).not.toHaveBeenCalled()
      expect(consentCalls()).toHaveLength(0)
      expect(failMock).not.toHaveBeenCalled()
      expect(alerts()).toHaveLength(0)
    })

    it("Twilio's signed Advanced Opt-Out verdict suppresses; added to a request after signing it is refused", async () => {
      findOrCreateMock.mockResolvedValue(resolved)
      expect((await post(makeForm({ Body: "ALTO", OptOutType: "STOP" }))).status).toBe(200)
      expect(consentCalls()).toHaveLength(1)
      expect(consentCalls()[0].args[0]).toMatchObject({ p_shop: "shop-1", p_opted_in: false })

      fakeDb.calls = []
      claimMock.mockClear()
      const tampered = makeForm({ Body: "ALTO" })
      const signature = signRoute(ROUTE_URL, tampered)
      tampered.set("OptOutType", "STOP")
      expect((await post(tampered, signature)).status).toBe(401)
      expect(claimMock).not.toHaveBeenCalled()
      expect(consentCalls()).toHaveLength(0)

      // A START verdict is not an explicit keyword: it grants nothing.
      claimMock.mockResolvedValue(claimed("claimed"))
      expect((await post(makeForm({ Body: "INICIO", OptOutType: "START" }))).status).toBe(200)
      expect(consentCalls()).toHaveLength(0)
    })

    it("START with an unresolved sender stays inert: no consent, no page", async () => {
      findOrCreateMock.mockResolvedValue({ ok: false, error: "connection reset" })
      const res = await post(makeForm({ Body: "START" }))
      expect(res.status).toBe(200)
      expect(consentCalls()).toHaveLength(0)
      expect(alerts()).toHaveLength(0)
    })

    it("every standard carrier opt-out keyword suppresses", async () => {
      findOrCreateMock.mockResolvedValue(resolved)
      for (const body of ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPTOUT", "opt-out", " End. "]) {
        fakeDb.calls = []
        claimMock.mockResolvedValue(claimed("claimed"))
        expect((await post(makeForm({ Body: body }))).status, body).toBe(200)
        expect(consentCalls(), body).toHaveLength(1)
        expect(consentCalls()[0].args[0], body).toMatchObject({ p_opted_in: false })
      }
    })
  })

  it("complete-mark failure after successful processing still returns success (no duplicate-inducing retry)", async () => {
    completeMock.mockRejectedValue(new Error("pg blip"))
    const res = await post(makeForm())
    expect(res.status).toBe(200)
    expect(failMock).not.toHaveBeenCalled()
  })
})

describe("Vapi webhook route — claim after verify + end-of-call replay suppression (P0-007, ADR-001 C3/C5)", () => {
  const ROUTE_URL = "https://app.test/api/vapi/webhook"
  const CALL_ID = "call_p0007_test"
  const SHOP = {
    id: "shop-v1",
    name: "Test Shop",
    vapi_server_secret_enc: null,
    voice_addon: true,
    voice_minutes_budget: null,
  }

  type VapiOver = Record<string, unknown>
  const endOfCall = (over: VapiOver = {}, callOver: VapiOver = {}) => ({
    message: {
      type: "end-of-call-report",
      call: {
        id: CALL_ID,
        assistantId: "asst_1",
        customer: { number: "+15035550142", name: "Dana" },
        ...callOver,
      },
      messages: [
        { role: "user", message: "hi, do you do ceramic?" },
        { role: "assistant", message: "We do — want a quote?" },
      ],
      durationSeconds: 95,
      endedReason: "customer-ended-call",
      ...over,
    },
  })

  /** secret: undefined → correct secret; null → omit header; string → as-is. */
  const post = (body: unknown, secret?: string | null) => {
    const headers: Record<string, string> = { "content-type": "application/json" }
    if (secret !== null) headers["x-vapi-secret"] = secret ?? SECRETS.VAPI_WEBHOOK_SECRET
    return VAPI_POST(
      new Request(ROUTE_URL, { method: "POST", headers, body: JSON.stringify(body) })
    )
  }

  const claimed = (outcome = "claimed", attempts = 1) => ({
    outcome,
    id: "pe-v1",
    attempts,
    shouldProcess: ["claimed", "reclaimed_failed", "reclaimed_stale"].includes(outcome),
  })

  let VAPI_POST: (req: Request) => Promise<Response>
  let routeMaxDuration: number
  /* eslint-disable @typescript-eslint/no-explicit-any */
  let claimMock: any
  let completeMock: any
  let failMock: any
  let recordInteractionMock: any
  let recordUsageMock: any
  let findOrCreateMock: any
  let persistCallRecordMock: any
  let voiceBudgetMock: any
  /* eslint-enable @typescript-eslint/no-explicit-any */

  const savedEnv: Record<string, string | undefined> = {}
  beforeAll(async () => {
    for (const k of ["VAPI_DEFAULT_SHOP_ID", "VERCEL_ENV"]) {
      savedEnv[k] = process.env[k]
      delete process.env[k]
    }
    const route = await import("@/app/api/vapi/webhook/route")
    VAPI_POST = route.POST
    routeMaxDuration = route.maxDuration
    claimMock = vi.mocked((await import("@/lib/provider-events")).claimProviderEvent)
    completeMock = vi.mocked((await import("@/lib/provider-events")).completeProviderEvent)
    failMock = vi.mocked((await import("@/lib/provider-events")).failProviderEvent)
    recordInteractionMock = vi.mocked((await import("@/lib/memory")).recordInteraction)
    recordUsageMock = vi.mocked((await import("@/lib/credits")).recordUsage)
    findOrCreateMock = vi.mocked((await import("@/lib/customers")).findOrCreateCustomer)
    persistCallRecordMock = vi.mocked((await import("@/lib/call-records")).persistCallRecord)
    voiceBudgetMock = vi.mocked((await import("@/lib/voice-provider")).voiceBudgetState)
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    fakeDb.reset()
    fakeDb.tables.shops = { data: SHOP, error: null }
    fakeDb.tables.interactions = { data: null, error: null }
    claimMock.mockResolvedValue(claimed())
    completeMock.mockResolvedValue(true)
    failMock.mockResolvedValue(true)
    recordInteractionMock.mockResolvedValue({ ok: true, id: "int-1", embedded: false })
    recordUsageMock.mockResolvedValue("written")
    findOrCreateMock.mockResolvedValue({
      ok: true,
      customer: { id: "cust-v1" },
      created: false,
    })
    persistCallRecordMock.mockResolvedValue(undefined)
    voiceBudgetMock.mockResolvedValue({
      usedMinutes: 2,
      budget: 100,
      warn: false,
      over: false,
    })
  })

  it("rejects a missing x-vapi-secret BEFORE any claim — no provider_events reach, no side effects", async () => {
    const res = await post(endOfCall(), null)
    expect(res.status).toBe(401)
    expect(claimMock).not.toHaveBeenCalled()
    expect(recordInteractionMock).not.toHaveBeenCalled()
    expect(recordUsageMock).not.toHaveBeenCalled()
    expect(persistCallRecordMock).not.toHaveBeenCalled()
  })

  it("a forged secret cannot poison a call id — 401 with no claim; the legitimate delivery still processes", async () => {
    const forged = await post(endOfCall(), "not-the-secret")
    expect(forged.status).toBe(401)
    expect(claimMock).not.toHaveBeenCalled()

    const real = await post(endOfCall())
    expect(real.status).toBe(200)
    expect(claimMock).toHaveBeenCalledTimes(1)
    expect(claimMock.mock.calls[0][1]).toMatchObject({
      provider: "vapi",
      eventId: CALL_ID,
      shopId: SHOP.id,
    })
  })

  it("valid first delivery: claims before any write, ingests each turn once, meters once with vendor_ref = call id, completes", async () => {
    const res = await post(endOfCall())
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, turnsIngested: 2 })

    // Ordering: claim strictly before the first transcript write + metering.
    expect(claimMock).toHaveBeenCalledTimes(1)
    expect(claimMock.mock.invocationCallOrder[0]).toBeLessThan(
      recordInteractionMock.mock.invocationCallOrder[0]
    )
    expect(claimMock.mock.invocationCallOrder[0]).toBeLessThan(
      recordUsageMock.mock.invocationCallOrder[0]
    )
    expect(recordInteractionMock).toHaveBeenCalledTimes(2)
    expect(recordUsageMock).toHaveBeenCalledTimes(1)
    const [, usageShopId, usageKind, usageOpts] = recordUsageMock.mock.calls[0]
    expect(usageShopId).toBe(SHOP.id)
    expect(usageKind).toBe("voice_minute")
    expect(usageOpts).toMatchObject({ vendorRef: CALL_ID, quantity: 2, credits: 0 })
    expect(persistCallRecordMock).toHaveBeenCalledTimes(1)
    expect(completeMock).toHaveBeenCalledWith(expect.anything(), "vapi", CALL_ID)
    expect(failMock).not.toHaveBeenCalled()
  })

  it("C5 lock: the claim's staleAfterSeconds is strictly above the route maxDuration", async () => {
    await post(endOfCall())
    expect(claimMock).toHaveBeenCalledTimes(1)
    const staleAfterSeconds = claimMock.mock.calls[0][1].staleAfterSeconds
    expect(typeof routeMaxDuration).toBe("number")
    expect(typeof staleAfterSeconds).toBe("number")
    expect(routeMaxDuration).toBeLessThan(staleAfterSeconds)
  })

  it("duplicate after completion: 2xx with ZERO side effects — no transcript, metering, budget, or call-record writes", async () => {
    claimMock.mockResolvedValue(claimed("duplicate_completed"))
    const res = await post(endOfCall())
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, duplicate: true })
    expect(recordInteractionMock).not.toHaveBeenCalled()
    expect(recordUsageMock).not.toHaveBeenCalled()
    expect(voiceBudgetMock).not.toHaveBeenCalled()
    expect(persistCallRecordMock).not.toHaveBeenCalled()
    expect(completeMock).not.toHaveBeenCalled()
    expect(fakeDb.calls.filter((c) => c.table !== "shops")).toHaveLength(0)
  })

  it("duplicate while the winner is still processing: loser exits cleanly with 2xx and no writes", async () => {
    claimMock.mockResolvedValue(claimed("duplicate_processing"))
    const res = await post(endOfCall())
    expect(res.status).toBe(200)
    expect(recordInteractionMock).not.toHaveBeenCalled()
    expect(recordUsageMock).not.toHaveBeenCalled()
    expect(completeMock).not.toHaveBeenCalled()
    expect(failMock).not.toHaveBeenCalled()
  })

  it("end-of-call with no call id: 400 structured rejection — never claim or meter without a provider identifier", async () => {
    const res = await post(endOfCall({}, { id: undefined }))
    expect(res.status).toBe(400)
    expect(claimMock).not.toHaveBeenCalled()
    expect(recordInteractionMock).not.toHaveBeenCalled()
    expect(recordUsageMock).not.toHaveBeenCalled()
    expect(persistCallRecordMock).not.toHaveBeenCalled()
  })

  it("claim-storage outage fails closed: 5xx, nothing processed unguarded", async () => {
    claimMock.mockRejectedValue(new Error("pg down"))
    const res = await post(endOfCall())
    expect(res.status).toBe(500)
    expect(recordInteractionMock).not.toHaveBeenCalled()
    expect(recordUsageMock).not.toHaveBeenCalled()
  })

  it("a transcript insert failure fails the event (5xx) so the provider retry can resume — never a silent partial transcript", async () => {
    recordInteractionMock.mockResolvedValue({ ok: false, error: "rls denied" })
    const res = await post(endOfCall())
    expect(res.status).toBe(500)
    expect(failMock).toHaveBeenCalledTimes(1)
    expect(completeMock).not.toHaveBeenCalled()
    expect(recordUsageMock).not.toHaveBeenCalled()
  })

  it("a real metering write failure fails the event (5xx) — a known-lost usage row never completes as billed", async () => {
    recordUsageMock.mockResolvedValue("failed")
    const res = await post(endOfCall())
    expect(res.status).toBe(500)
    expect(failMock).toHaveBeenCalledTimes(1)
    expect(completeMock).not.toHaveBeenCalled()
    // Metering failed before the budget/capture stage ran.
    expect(persistCallRecordMock).not.toHaveBeenCalled()
  })

  it("a duplicate usage row (unique violation) is idempotent success — processing continues and completes", async () => {
    recordUsageMock.mockResolvedValue("duplicate")
    const res = await post(endOfCall())
    expect(res.status).toBe(200)
    expect(completeMock).toHaveBeenCalledTimes(1)
    expect(failMock).not.toHaveBeenCalled()
    expect(persistCallRecordMock).toHaveBeenCalledTimes(1)
  })

  it("complete-mark failure after successful processing still returns success (no duplicate-inducing retry)", async () => {
    completeMock.mockRejectedValue(new Error("pg blip"))
    const res = await post(endOfCall())
    expect(res.status).toBe(200)
    expect(failMock).not.toHaveBeenCalled()
  })

  it("retry after failure resumes the transcript at the already-written turn count (no duplicate turns)", async () => {
    claimMock.mockResolvedValue(claimed("reclaimed_failed", 2))
    fakeDb.tables.interactions = { data: null, error: null, count: 1 } as never
    const res = await post(endOfCall())
    expect(res.status).toBe(200)
    // 2 turns in the payload, 1 already durable → exactly 1 new write.
    expect(recordInteractionMock).toHaveBeenCalledTimes(1)
    expect(recordUsageMock).toHaveBeenCalledTimes(1)
    expect(completeMock).toHaveBeenCalledTimes(1)
  })

  it("prod guard: VAPI_DEFAULT_SHOP_ID fallback is refused in production mode — fail closed, zero writes", async () => {
    process.env.VAPI_DEFAULT_SHOP_ID = SHOP.id
    process.env.VERCEL_ENV = "production"
    try {
      // No assistant match: the shops lookup finds nothing.
      fakeDb.tables.shops = { data: null, error: null }
      const res = await post(endOfCall({}, { assistantId: "asst_unknown" }))
      expect(res.status).toBe(404)
      expect(claimMock).not.toHaveBeenCalled()
      expect(recordInteractionMock).not.toHaveBeenCalled()
      expect(recordUsageMock).not.toHaveBeenCalled()
      expect(persistCallRecordMock).not.toHaveBeenCalled()
    } finally {
      delete process.env.VAPI_DEFAULT_SHOP_ID
      delete process.env.VERCEL_ENV
    }
  })

  it("prod guard: the dev fallback still works outside production mode", async () => {
    process.env.VAPI_DEFAULT_SHOP_ID = SHOP.id
    try {
      // No assistantId at all → straight to the dev fallback lookup.
      const res = await post(endOfCall({}, { assistantId: undefined }))
      expect(res.status).toBe(200)
      expect(claimMock).toHaveBeenCalledTimes(1)
    } finally {
      delete process.env.VAPI_DEFAULT_SHOP_ID
    }
  })

  it("non-end-of-call events are acknowledged without any provider_events claim (out of P0-007 scope)", async () => {
    const toolCalls = await post({
      message: {
        type: "tool-calls",
        call: { id: CALL_ID, assistantId: "asst_1" },
        toolCallList: [
          { id: "tc-1", function: { name: "quote_service", arguments: { service: "ceramic" } } },
        ],
      },
    })
    expect(toolCalls.status).toBe(200)
    const statusUpdate = await post({
      message: { type: "status-update", call: { id: CALL_ID, assistantId: "asst_1" } },
    })
    expect(statusUpdate.status).toBe(200)
    expect(claimMock).not.toHaveBeenCalled()
    expect(recordUsageMock).not.toHaveBeenCalled()
  })
})

describe("Twilio SMS status callback route — subaccount credential repair (P0-008)", () => {
  const BASE_URL = "https://app.test/api/twilio/sms/status"
  const SID = "SM_p0008_test"
  const SUB_TOKEN = "sub-token-p0008"
  const BYO_TOKEN = "byo-token-p0008"

  const SUB_SHOP_ID = "shop-sub-1"
  const BYO_SHOP_ID = "shop-byo-1"
  const ENV_SHOP_ID = "shop-env-1"

  // Built in beforeAll — encryptSecret needs ENCRYPTION_KEY in env first.
  let subShop: Record<string, unknown>
  let byoShop: Record<string, unknown>
  const envShop = {
    id: ENV_SHOP_ID,
    twilio_account_sid_enc: null,
    twilio_auth_token_enc: null,
    twilio_subaccount_sid: null,
    twilio_subaccount_token_enc: null,
    twilio_phone_number: "+15035550111",
    gradia_number_e164: null,
  }

  const sign = (u: string, f: URLSearchParams, token: string) => {
    let s = u
    for (const k of [...f.keys()].sort()) s += k + (f.get(k) ?? "")
    return createHmac("sha1", token).update(s).digest("base64")
  }

  const makeForm = (over: Record<string, string> = {}) =>
    new URLSearchParams({
      MessageSid: SID,
      MessageStatus: "delivered",
      To: "+15035550133",
      From: "+16175550100",
      AccountSid: "ACsub",
      ...over,
    })

  /** sig: undefined → sign with `token`; null → omit header; string → as-is. */
  const post = (opts: {
    shop?: string | null
    form?: URLSearchParams
    token?: string
    sig?: string | null
    /** URL to actually POST to when it should differ from the signed one. */
    postUrl?: string
  } = {}) => {
    const url =
      opts.postUrl ??
      (opts.shop === null || opts.shop === undefined
        ? BASE_URL
        : `${BASE_URL}?shop=${opts.shop}`)
    const signedUrl =
      opts.shop === null || opts.shop === undefined
        ? BASE_URL
        : `${BASE_URL}?shop=${opts.shop}`
    const form = opts.form ?? makeForm()
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
    }
    if (opts.sig !== null) {
      headers["x-twilio-signature"] =
        opts.sig ?? sign(signedUrl, form, opts.token ?? SUB_TOKEN)
    }
    return STATUS_POST(
      new Request(url, { method: "POST", headers, body: form.toString() })
    )
  }

  const interactionRow = (shopId: string) => ({
    id: "int-out-1",
    shop_id: shopId,
    metadata: {
      direction: "outbound",
      twilio_message_sid: SID,
      twilio_status: "sent",
    },
  })

  const interactionCalls = () =>
    fakeDb.calls.filter((c) => c.table === "interactions")
  const updateCalls = () =>
    fakeDb.calls.filter(
      (c) => c.table === "interactions" && c.method === "update"
    )
  const updatedMetadata = (i = 0) =>
    (updateCalls()[i]?.args[0] as { metadata: Record<string, unknown> })
      .metadata

  let STATUS_POST: (req: Request) => Promise<Response>

  const savedEnv: Record<string, string | undefined> = {}
  beforeAll(async () => {
    for (const k of [
      "GRADIA_DASHBOARD_URL",
      "TWILIO_ACCOUNT_SID",
      "ENCRYPTION_KEY",
      "TWILIO_PILOT_SHOP_NUMBERS",
    ]) {
      savedEnv[k] = process.env[k]
    }
    // Pin the route's public-URL derivation to the raw request URL.
    delete process.env.GRADIA_DASHBOARD_URL
    process.env.TWILIO_ACCOUNT_SID = "ACtest"
    // envShop is an allowlisted pilot on the master account (I1).
    process.env.TWILIO_PILOT_SHOP_NUMBERS = `${ENV_SHOP_ID}=+15035550111`
    process.env.ENCRYPTION_KEY ??= "ab".repeat(32)

    // Gradia-provisioned shop: subaccount active (the fixture whose absence
    // shipped the bug) — BYO columns ALSO set to prove the subaccount wins.
    subShop = {
      twilio_subaccount_sid: "ACsub",
      twilio_subaccount_token_enc: encryptSecret(SUB_TOKEN),
      twilio_account_sid_enc: encryptSecret("ACbyo"),
      twilio_auth_token_enc: encryptSecret(BYO_TOKEN),
      twilio_phone_number: "+16175550100",
      gradia_number_e164: "+16175550100",
    }
    byoShop = {
      twilio_subaccount_sid: null,
      twilio_subaccount_token_enc: null,
      twilio_account_sid_enc: encryptSecret("ACbyo"),
      twilio_auth_token_enc: encryptSecret(BYO_TOKEN),
      twilio_phone_number: "+15035550177",
      gradia_number_e164: null,
    }

    ;({ POST: STATUS_POST } = await import("@/app/api/twilio/sms/status/route"))
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    fakeDb.reset()
    fakeDb.tables.shops = { data: subShop, error: null }
    fakeDb.tables.interactions = {
      data: interactionRow(SUB_SHOP_ID),
      error: null,
    }
    // The conditional status update matched one row.
    fakeDb.ops.interactions = { update: { data: [{ id: "int-out-1" }], error: null } }
  })

  it("subaccount shop: a callback signed with the SUBACCOUNT token verifies and records the status (the case that shipped broken)", async () => {
    const res = await post({ shop: SUB_SHOP_ID, token: SUB_TOKEN })
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("<Response></Response>")
    expect(updateCalls()).toHaveLength(1)
    expect(updatedMetadata()).toMatchObject({
      direction: "outbound",
      twilio_message_sid: SID,
      twilio_status: "delivered",
    })
    // Lookup and update are scoped to the verified shop.
    expect(
      fakeDb.calls.some(
        (c) =>
          c.table === "interactions" &&
          c.method === "eq" &&
          c.args[0] === "shop_id" &&
          c.args[1] === SUB_SHOP_ID
      )
    ).toBe(true)
  })

  it("subaccount shop: the same callback signed with the MASTER env token is rejected — verification uses the actual signer's class", async () => {
    const res = await post({ shop: SUB_SHOP_ID, token: SECRETS.TWILIO_AUTH_TOKEN })
    expect(res.status).toBe(401)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("subaccount shop: the BYO token no longer verifies when the subaccount signs (the pre-fix resolution order is dead)", async () => {
    const res = await post({ shop: SUB_SHOP_ID, token: BYO_TOKEN })
    expect(res.status).toBe(401)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("BYO shop: a callback signed with the BYO token still verifies and records the status", async () => {
    fakeDb.tables.shops = { data: byoShop, error: null }
    fakeDb.tables.interactions = {
      data: interactionRow(BYO_SHOP_ID),
      error: null,
    }
    const res = await post({ shop: BYO_SHOP_ID, token: BYO_TOKEN })
    expect(res.status).toBe(200)
    expect(updateCalls()).toHaveLength(1)
    expect(updatedMetadata().twilio_status).toBe("delivered")
  })

  it("env-master shop (?shop= present, no per-shop creds): the master token verifies", async () => {
    fakeDb.tables.shops = { data: envShop, error: null }
    fakeDb.tables.interactions = {
      data: interactionRow(ENV_SHOP_ID),
      error: null,
    }
    const res = await post({ shop: ENV_SHOP_ID, token: SECRETS.TWILIO_AUTH_TOKEN })
    expect(res.status).toBe(200)
    expect(updateCalls()).toHaveLength(1)
  })

  it("a shop with no credentials of its own that is NOT allowlisted is refused, even master-signed (I1)", async () => {
    fakeDb.tables.shops = { data: { ...envShop, id: "shop-not-pilot" }, error: null }
    const res = await post({ shop: "shop-not-pilot", token: SECRETS.TWILIO_AUTH_TOKEN })
    expect(res.status).toBe(401)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("an allowlisted pilot shop whose stored number isn't its allowlisted number is refused (I1)", async () => {
    fakeDb.tables.shops = { data: { ...envShop, twilio_phone_number: "+15035550999" }, error: null }
    const res = await post({ shop: ENV_SHOP_ID, token: SECRETS.TWILIO_AUTH_TOKEN })
    expect(res.status).toBe(401)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("legacy callback URL without ?shop=: env-master verification still works", async () => {
    fakeDb.tables.interactions = {
      data: interactionRow(ENV_SHOP_ID),
      error: null,
    }
    const res = await post({ token: SECRETS.TWILIO_AUTH_TOKEN })
    expect(res.status).toBe(200)
    expect(updateCalls()).toHaveLength(1)
    // No shop param → no shops lookup at all.
    expect(fakeDb.calls.filter((c) => c.table === "shops")).toHaveLength(0)
  })

  it("wrong token rejects with zero interaction reads or writes", async () => {
    const res = await post({ shop: SUB_SHOP_ID, token: "completely-wrong" })
    expect(res.status).toBe(401)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("a tampered body rejects", async () => {
    const form = makeForm()
    const sig = sign(`${BASE_URL}?shop=${SUB_SHOP_ID}`, form, SUB_TOKEN)
    const tampered = makeForm({ MessageStatus: "failed", ErrorCode: "30007" })
    const res = await post({ shop: SUB_SHOP_ID, form: tampered, sig })
    expect(res.status).toBe(401)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("a missing signature header rejects", async () => {
    const res = await post({ shop: SUB_SHOP_ID, sig: null })
    expect(res.status).toBe(401)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("a tampered ?shop= param breaks the signature — the query string is inside the signed URL", async () => {
    // Signed for shop A's URL with shop A's subaccount token, then replayed
    // against shop B's URL: verification runs against shop B's creds and
    // the signed-URL mismatch rejects. Nothing is read from interactions.
    fakeDb.tables.shops = { data: byoShop, error: null }
    const form = makeForm()
    const sig = sign(`${BASE_URL}?shop=${SUB_SHOP_ID}`, form, SUB_TOKEN)
    const res = await post({
      shop: BYO_SHOP_ID,
      form,
      sig,
      postUrl: `${BASE_URL}?shop=${BYO_SHOP_ID}`,
    })
    expect(res.status).toBe(401)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("unknown shop id rejects with NO credential fallback — even a correctly master-signed request cannot pick another class", async () => {
    fakeDb.tables.shops = { data: null, error: null }
    const res = await post({ shop: "shop-unknown", token: SECRETS.TWILIO_AUTH_TOKEN })
    expect(res.status).toBe(404)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("shop lookup outage fails closed with 5xx before verification", async () => {
    fakeDb.tables.shops = { data: null, error: { message: "pg down" } }
    const res = await post({ shop: SUB_SHOP_ID })
    expect(res.status).toBe(500)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("no resolvable credentials anywhere → reject, never skip verification", async () => {
    fakeDb.tables.shops = { data: envShop, error: null }
    const savedToken = process.env.TWILIO_AUTH_TOKEN
    const savedSid = process.env.TWILIO_ACCOUNT_SID
    delete process.env.TWILIO_AUTH_TOKEN
    delete process.env.TWILIO_ACCOUNT_SID
    try {
      const res = await post({ shop: ENV_SHOP_ID, token: "anything" })
      expect(res.status).toBe(401)
      expect(interactionCalls()).toHaveLength(0)
    } finally {
      process.env.TWILIO_AUTH_TOKEN = savedToken
      process.env.TWILIO_ACCOUNT_SID = savedSid
    }
  })

  it("a corrupt subaccount token blob fails closed: the subaccount-signed callback is rejected, not accepted unverified", async () => {
    fakeDb.tables.shops = {
      data: {
        ...subShop,
        twilio_subaccount_token_enc: "not-a-valid-encrypted-blob",
        // No BYO fallback either — decryption failure must not silently
        // succeed through another class for a subaccount-signed request.
        twilio_account_sid_enc: null,
        twilio_auth_token_enc: null,
      },
      error: null,
    }
    const res = await post({ shop: SUB_SHOP_ID, token: SUB_TOKEN })
    expect(res.status).toBe(401)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("a signed callback without a MessageSid is acknowledged with zero DB reads/writes on interactions", async () => {
    const form = makeForm()
    form.delete("MessageSid")
    const res = await post({ shop: SUB_SHOP_ID, form })
    expect(res.status).toBe(200)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("a signed callback without a MessageStatus is acknowledged with zero interaction access", async () => {
    const form = makeForm()
    form.delete("MessageStatus")
    const res = await post({ shop: SUB_SHOP_ID, form })
    expect(res.status).toBe(200)
    expect(interactionCalls()).toHaveLength(0)
  })

  it("unknown MessageSid: acknowledged, no write, no fabricated state", async () => {
    fakeDb.tables.interactions = { data: null, error: null }
    const res = await post({ shop: SUB_SHOP_ID })
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("<Response></Response>")
    expect(updateCalls()).toHaveLength(0)
  })

  const TWILIO_SID = "SM" + "a".repeat(32)
  const evidenceCalls = () => fakeDb.calls.filter((c) => c.table === "record_sms_status_evidence")

  it("a callback before the interaction exists is kept as shop-scoped evidence, never written to interactions", async () => {
    fakeDb.tables.interactions = { data: null, error: null }
    fakeDb.tables.record_sms_status_evidence = { data: "stored", error: null }
    const res = await post({ shop: SUB_SHOP_ID, form: makeForm({ MessageSid: TWILIO_SID, MessageStatus: "Delivered", ErrorCode: "" }) })
    expect(res.status).toBe(200)
    expect(evidenceCalls()).toHaveLength(1)
    expect(evidenceCalls()[0].args[0]).toEqual({ p_shop: SUB_SHOP_ID, p_sid: TWILIO_SID, p_status: "delivered", p_error: null })
    expect(updateCalls()).toHaveLength(0)
  })

  it("if storing that evidence fails, 5xx so Twilio retries — the only copy is never dropped", async () => {
    fakeDb.tables.interactions = { data: null, error: null }
    fakeDb.tables.record_sms_status_evidence = { data: null, error: { message: "pg down" } }
    const res = await post({ shop: SUB_SHOP_ID, form: makeForm({ MessageSid: TWILIO_SID }) })
    expect(res.status).toBe(500)
  })

  it("an interaction inserted meanwhile sends the route back to apply the status; if it never appears, 5xx", async () => {
    fakeDb.tables.interactions = { data: null, error: null }
    fakeDb.tables.record_sms_status_evidence = { data: "interaction_exists", error: null }
    const res = await post({ shop: SUB_SHOP_ID, form: makeForm({ MessageSid: TWILIO_SID }) })
    expect(res.status).toBe(500)
    expect(evidenceCalls()).toHaveLength(3)
  })

  it("no evidence for a legacy URL without ?shop= or a SID that isn't Twilio-shaped", async () => {
    fakeDb.tables.interactions = { data: null, error: null }
    expect((await post({ token: SECRETS.TWILIO_AUTH_TOKEN, form: makeForm({ MessageSid: TWILIO_SID }) })).status).toBe(200)
    expect((await post({ shop: SUB_SHOP_ID })).status).toBe(200) // SID "SM_p0008_test"
    expect(evidenceCalls()).toHaveLength(0)
  })

  it("interaction lookup failure returns 5xx so Twilio retries (replay-safe)", async () => {
    fakeDb.tables.interactions = { data: null, error: { message: "pg blip" } }
    const res = await post({ shop: SUB_SHOP_ID })
    expect(res.status).toBe(500)
    expect(updateCalls()).toHaveLength(0)
  })

  it("interaction update failure returns 5xx — a lost terminal status is never reported as success", async () => {
    fakeDb.ops.interactions = {
      update: { data: null, error: { message: "write refused" } },
    }
    const res = await post({ shop: SUB_SHOP_ID })
    expect(res.status).toBe(500)
    expect(updateCalls()).toHaveLength(1) // attempted, refused, surfaced
  })

  it("replaying the identical callback is harmless — the second is a no-op", async () => {
    const first = await post({ shop: SUB_SHOP_ID })
    expect(first.status).toBe(200)
    expect(updateCalls()).toHaveLength(1)
    fakeDb.tables.interactions = {
      data: { ...interactionRow(SUB_SHOP_ID), metadata: updatedMetadata(0) },
      error: null,
    }
    const second = await post({ shop: SUB_SHOP_ID })
    expect(second.status).toBe(200)
    expect(updateCalls()).toHaveLength(1)
  })

  it("a late 'sent' after 'delivered' never moves the status back (I5)", async () => {
    fakeDb.tables.interactions = {
      data: { ...interactionRow(SUB_SHOP_ID), metadata: { twilio_message_sid: SID, twilio_status: "delivered" } },
      error: null,
    }
    const res = await post({ shop: SUB_SHOP_ID, form: makeForm({ MessageStatus: "sent" }) })
    expect(res.status).toBe(200)
    expect(updateCalls()).toHaveLength(0)
  })

  it("a failure after 'delivered' keeps 'delivered' and records the conflicting outcome (I5)", async () => {
    fakeDb.tables.interactions = {
      data: { ...interactionRow(SUB_SHOP_ID), metadata: { twilio_message_sid: SID, twilio_status: "delivered" } },
      error: null,
    }
    const res = await post({ shop: SUB_SHOP_ID, form: makeForm({ MessageStatus: "failed", ErrorCode: "30008" }) })
    expect(res.status).toBe(200)
    expect(updateCalls()).toHaveLength(1)
    expect(updatedMetadata().twilio_status).toBe("delivered")
    expect(updatedMetadata().twilio_status_conflict).toMatchObject({ status: "failed", error_code: "30008" })
  })

  it("the update is a compare-and-swap on the status it read (I5)", async () => {
    const res = await post({ shop: SUB_SHOP_ID })
    expect(res.status).toBe(200)
    const update = fakeDb.calls.findIndex((c) => c.table === "interactions" && c.method === "update")
    expect(
      fakeDb.calls.slice(update).some(
        (c) => c.method === "eq" && c.args[0] === "metadata->>twilio_status" && c.args[1] === "sent"
      )
    ).toBe(true)
  })

  it("a status that keeps changing under the swap returns 5xx after three tries so Twilio retries (I5)", async () => {
    fakeDb.ops.interactions = { update: { data: [], error: null } }
    const res = await post({ shop: SUB_SHOP_ID })
    expect(res.status).toBe(500)
    expect(updateCalls()).toHaveLength(3)
  })

  it("terminal failure statuses record the ErrorCode", async () => {
    const form = makeForm({ MessageStatus: "undelivered", ErrorCode: "30003" })
    const res = await post({ shop: SUB_SHOP_ID, form })
    expect(res.status).toBe(200)
    expect(updatedMetadata()).toMatchObject({
      twilio_status: "undelivered",
      twilio_error_code: "30003",
    })
  })
})
