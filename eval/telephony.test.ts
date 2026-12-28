import { createHmac } from "node:crypto"

import { afterAll, afterEach, beforeAll, describe, it, expect, vi } from "vitest"
import { paged } from "./_paged"

import type { SupabaseClient } from "@supabase/supabase-js"

import { encryptSecret } from "@/lib/crypto"
import { PACKAGES } from "@/lib/packages"
import { NUMBERS_NOT_READY, purchaseNumber, smsGateForShop } from "@/lib/telephony-provider"
import { pilotEnvNumberFor, resolveTwilioCredentials, verifyTwilioSignature } from "@/lib/twilio"
import { advancesDeliveryStatus, conflictingTerminalOutcome } from "@/lib/twilio-delivery-status"

/**
 * Tier 1 — pure, deterministic, no API. Locks the telephony seam's two
 * code-enforced invariants (twilio-isv-telephony skill): the A2P SMS gate
 * and the credit pre-check running BEFORE any vendor call.
 */

/** Routes table reads: pricing_config + usage_events spend + grants. */
function mockSupabase(spentRows: { credits: number }[]): SupabaseClient {
  return {
    from: (table: string) => {
      if (table === "pricing_config") {
        return { select: () => Promise.resolve({ data: [], error: null }) }
      }
      return {
        select: () => ({
          eq: () => ({
            gte: () =>
              paged({
                data: table === "credit_grants" ? [] : spentRows,
                error: null,
              }),
            // shops: the stored number, re-read before any spend (R8).
            single: () =>
              Promise.resolve({
                data: { gradia_number_e164: null, gradia_number_sid: null },
                error: null,
              }),
          }),
        }),
        update: () => ({ eq: () => Promise.resolve({ error: null }) }),
        insert: () => Promise.resolve({ error: null }),
      }
    },
  } as unknown as SupabaseClient
}

const shop = {
  id: "shop-1",
  name: "Pristine Detailing",
  twilio_subaccount_sid: null,
  twilio_subaccount_token_enc: null,
  gradia_number_e164: null,
  gradia_number_sid: null,
  a2p_status: "unregistered" as const,
  plan: "active" as const,
  tier: "core" as const,
  credit_period_start: "2026-06-01T00:00:00Z",
}

afterEach(() => vi.unstubAllGlobals())

describe("A2P SMS gate — blocked in code until carriers approve", () => {
  const withNumber = { gradia_number_e164: "+16175550142", a2p_verified_at: new Date().toISOString(), byo_sms_verified: false }

  it("blocks outbound SMS on a Gradia number before approval", () => {
    for (const a2p_status of ["unregistered", "pending"] as const) {
      const gate = smsGateForShop({ ...withNumber, a2p_status }, "+16175550142")
      expect(gate.allowed, `status=${a2p_status}`).toBe(false)
      if (!gate.allowed) expect(gate.reason).toContain("verified by carriers")
    }
  })

  it("rejection gets an actionable owner-facing reason, not a generic block", () => {
    const gate = smsGateForShop(
      { ...withNumber, a2p_status: "rejected" },
      "+16175550142"
    )
    expect(gate.allowed).toBe(false)
    if (!gate.allowed) expect(gate.reason).toContain("Business Number")
  })

  it("unlocks on approval", () => {
    expect(
      smsGateForShop({ ...withNumber, a2p_status: "approved" }, "+16175550142")
        .allowed
    ).toBe(true)
  })

  it("gates BYO numbers until the owner attests A2P registration (B2 — bypass closed)", () => {
    // Gradia can't see a shop's own number's carrier standing, so it can't
    // text unconditionally — the owner must confirm registration first.
    const byo = { gradia_number_e164: null, a2p_status: "unregistered" as const, a2p_verified_at: null }
    expect(
      smsGateForShop({ ...byo, byo_sms_verified: false }, "+19998887777").allowed
    ).toBe(false)
    expect(
      smsGateForShop({ ...byo, byo_sms_verified: true }, "+19998887777").allowed
    ).toBe(true)
    // Sending from a number other than the Gradia one is also BYO → gated.
    expect(
      smsGateForShop(
        { ...withNumber, a2p_status: "unregistered" },
        "+19998887777"
      ).allowed
    ).toBe(false)
  })
})

describe("purchase — Gradia's own provider account is required before anything else", () => {
  const saved: Record<string, string | undefined> = {}
  beforeAll(() => {
    for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"]) saved[k] = process.env[k]
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  const untouchable = () =>
    ({
      from: () => {
        throw new Error("the database was read before the provider account was checked")
      },
      rpc: () => {
        throw new Error("a purchase claim was taken before the provider account was checked")
      },
    }) as unknown as SupabaseClient

  for (const missing of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"] as const) {
    it(`refuses with the owner-safe sentence when ${missing} is not configured: no pricing read, no claim, no network`, async () => {
      process.env.TWILIO_ACCOUNT_SID = "ACmaster"
      process.env.TWILIO_AUTH_TOKEN = "master-token"
      delete process.env[missing]
      const fetchSpy = vi.fn(() => {
        throw new Error("vendor call attempted without a provider account")
      })
      vi.stubGlobal("fetch", fetchSpy)

      const result = await purchaseNumber({
        supabase: untouchable(),
        shop,
        e164: "+16175550142",
        origin: "https://app.gradia.test",
      })

      expect(result).toEqual({ ok: false, error: NUMBERS_NOT_READY })
      // Same wording as number search, and no credential or vendor name for the owner to see.
      expect(NUMBERS_NOT_READY).toBe("We're finishing texting setup on our side — check back soon.")
      expect(NUMBERS_NOT_READY).not.toMatch(/twilio|credential|token|env/i)
      expect(fetchSpy).not.toHaveBeenCalled()
    })
  }
})

describe("purchase — credit pre-check runs before any vendor call", () => {
  const saved: Record<string, string | undefined> = {}
  beforeAll(() => {
    for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"]) saved[k] = process.env[k]
    // Provider account present: this block isolates the credit gate that follows it.
    process.env.TWILIO_ACCOUNT_SID = "ACmaster"
    process.env.TWILIO_AUTH_TOKEN = "master-token"
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  it("over-cap purchase fails closed with the credit reason and never touches the network", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("vendor call attempted before credit pre-check")
    })
    vi.stubGlobal("fetch", fetchSpy)

    const supabase = mockSupabase([{ credits: PACKAGES.core.credits }]) // allowance fully spent
    const result = await purchaseNumber({
      supabase,
      shop,
      e164: "+16175550142",
      origin: "https://app.gradia.test",
    })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("credit pack")
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("one number per shop — a second purchase is refused before any spend", async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)

    const result = await purchaseNumber({
      supabase: mockSupabase([]),
      shop: { ...shop, gradia_number_e164: "+16175550100" },
      e164: "+16175550142",
      origin: "https://app.gradia.test",
    })

    expect(result.ok).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe("credential resolution — subaccount wins for the Gradia number", () => {
  // Lazy key load means tests can provide one; doesn't leak past the suite
  // because each encryptSecret call re-reads env.
  beforeAll(() => {
    process.env.ENCRYPTION_KEY ??= "ab".repeat(32)
  })

  const gradiaShop = () => ({
    twilio_subaccount_sid: "ACsub",
    twilio_subaccount_token_enc: encryptSecret("sub-token"),
    twilio_account_sid_enc: encryptSecret("ACbyo"),
    twilio_auth_token_enc: encryptSecret("byo-token"),
    gradia_number_e164: "+16175550142",
    twilio_phone_number: "+16175550142",
  })

  it("uses the subaccount when the active number is the Gradia one — it only exists there", () => {
    expect(resolveTwilioCredentials(gradiaShop())).toEqual({
      accountSid: "ACsub",
      authToken: "sub-token",
      source: "subaccount",
    })
  })

  it("falls back to BYO creds when the active number is not the Gradia number", () => {
    expect(
      resolveTwilioCredentials({ ...gradiaShop(), twilio_phone_number: "+19998887777" })
    ).toEqual({ accountSid: "ACbyo", authToken: "byo-token", source: "byo" })
  })

  it("ignores a stored subaccount when no Gradia number was ever purchased", () => {
    expect(
      resolveTwilioCredentials({
        ...gradiaShop(),
        gradia_number_e164: null,
        twilio_phone_number: "+19998887777",
      })
    ).toEqual({ accountSid: "ACbyo", authToken: "byo-token", source: "byo" })
  })
})

describe("pilot env fallback is scoped to an explicit allowlist (I1)", () => {
  const saved: Record<string, string | undefined> = {}
  beforeAll(() => {
    for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_PILOT_SHOP_NUMBERS"]) saved[k] = process.env[k]
    process.env.TWILIO_ACCOUNT_SID = "ACmaster"
    process.env.TWILIO_AUTH_TOKEN = "master-token"
  })
  afterEach(() => {
    process.env.TWILIO_PILOT_SHOP_NUMBERS = ""
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  const bare = (id: string, number: string | null) => ({ id, twilio_phone_number: number })
  const env = { accountSid: "ACmaster", authToken: "master-token", source: "env" }

  it("a shop without its own credentials gets no credentials unless allowlisted", () => {
    process.env.TWILIO_PILOT_SHOP_NUMBERS = ""
    expect(resolveTwilioCredentials(bare("shop-a", "+15035550100"))).toBeNull()
  })

  it("an allowlisted shop gets the env account only for its allowlisted number", () => {
    process.env.TWILIO_PILOT_SHOP_NUMBERS = "shop-b=+15035550101, shop-a=+15035550100"
    expect(resolveTwilioCredentials(bare("shop-a", "+15035550100"))).toEqual(env)
    expect(resolveTwilioCredentials(bare("shop-a", "+15035550199"))).toBeNull()
    expect(resolveTwilioCredentials(bare("shop-a", null))).toBeNull()
    expect(resolveTwilioCredentials(bare("shop-c", "+15035550100"))).toBeNull()
    expect(resolveTwilioCredentials({ twilio_phone_number: "+15035550100" })).toBeNull()
  })

  it("malformed allowlist entries are ignored (fail closed)", () => {
    process.env.TWILIO_PILOT_SHOP_NUMBERS = "shop-a,shop-a=5035550100,shop-a=+15035550100=x,=+15035550100"
    expect(pilotEnvNumberFor("shop-a")).toBeNull()
    expect(resolveTwilioCredentials(bare("shop-a", "+15035550100"))).toBeNull()
  })

  it("master-only callers (no shop) still get the env account", () => {
    expect(resolveTwilioCredentials(null)).toEqual(env)
  })

  it("explicit null credentials never verify with the env token", () => {
    const url = "https://app.test/api/twilio/sms"
    const form = new URLSearchParams({ MessageSid: "SM1", To: "+15035550100" })
    let signed = url
    for (const k of [...form.keys()].sort()) signed += k + (form.get(k) ?? "")
    const signature = createHmac("sha1", "master-token").update(signed).digest("base64")
    expect(verifyTwilioSignature({ url, form, signature })).toBe(true)
    expect(verifyTwilioSignature({ url, form, signature, creds: null })).toBe(false)
  })
})

describe("delivery status only moves forward (I5)", () => {
  it("ranks queued < sent < delivered/undelivered/failed and never moves back", () => {
    expect(advancesDeliveryStatus(null, "queued")).toBe(true)
    expect(advancesDeliveryStatus("queued", "sent")).toBe(true)
    expect(advancesDeliveryStatus("sent", "delivered")).toBe(true)
    expect(advancesDeliveryStatus("sent", "undelivered")).toBe(true)
    expect(advancesDeliveryStatus("delivered", "read")).toBe(true)
    expect(advancesDeliveryStatus("delivered", "sent")).toBe(false)
    expect(advancesDeliveryStatus("delivered", "queued")).toBe(false)
    expect(advancesDeliveryStatus("failed", "sent")).toBe(false)
    expect(advancesDeliveryStatus("delivered", "delivered")).toBe(false)
    // The first terminal outcome sticks.
    expect(advancesDeliveryStatus("delivered", "failed")).toBe(false)
    expect(advancesDeliveryStatus("undelivered", "delivered")).toBe(false)
  })

  it("read follows delivered only, and disagreeing terminal outcomes are flagged as a conflict", () => {
    expect(advancesDeliveryStatus("failed", "read")).toBe(false)
    expect(advancesDeliveryStatus("undelivered", "read")).toBe(false)
    for (const [a, b] of [["delivered", "undelivered"], ["undelivered", "delivered"], ["failed", "delivered"], ["read", "failed"]]) {
      expect(conflictingTerminalOutcome(a, b), `${a} then ${b}`).toBe(true)
    }
    for (const [a, b] of [["undelivered", "failed"], ["delivered", "read"], ["sent", "failed"], ["delivered", "sent"], [null, "failed"]] as const) {
      expect(conflictingTerminalOutcome(a, b), `${a} then ${b}`).toBe(false)
    }
  })

  it("an unknown status never replaces a known one, and a known one replaces an unknown one", () => {
    expect(advancesDeliveryStatus("delivered", "mystery")).toBe(false)
    expect(advancesDeliveryStatus(null, "mystery")).toBe(true)
    expect(advancesDeliveryStatus("mystery", "sent")).toBe(true)
  })
})
