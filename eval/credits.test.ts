import { describe, it, expect } from "vitest"
import { paged } from "./_paged"

import type { SupabaseClient } from "@supabase/supabase-js"

import {
  CREDIT_COST,
  checkFeatureAccess,
  creditAllowanceThisPeriod,
  creditsFor,
  isOverCreditLimit,
  precheckCredits,
  remainingCredits,
} from "@/lib/credits"
import { PACKAGES } from "@/lib/packages"

/**
 * Tier 1 — pure, deterministic, no API. Locks the allowance-based credit
 * model (src/lib/packages.ts): each package includes its own credits; packs
 * extend it via credit_grants; the cap IS the allowance and the
 * runtime fails closed past it.
 */

/** Table-aware mock: usage_events spend rows + credit_grants rows. */
function mockSupabase(input: {
  spent?: { credits: number }[]
  grants?: { credits: number }[]
}): SupabaseClient {
  return {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          gte: () =>
            paged({
              data: table === "credit_grants" ? (input.grants ?? []) : (input.spent ?? []),
              error: null,
            }),
        }),
      }),
    }),
  } as unknown as SupabaseClient
}

const shop = {
  id: "shop-1",
  plan: "active" as const,
  tier: "core" as const,
  credit_period_start: "2026-06-01T00:00:00Z",
}

describe("legacy credit table — historical rows only", () => {
  it("keeps the legacy kinds interpretable and prices unknown kinds at 0", () => {
    expect(creditsFor("message")).toBe(CREDIT_COST.message)
    expect(creditsFor("voice_minute")).toBe(15)
    expect(creditsFor("bi_answer")).toBe(0) // new kinds price via pricing.ts
  })
})

describe("credit allowance — the package plus packs", () => {
  it("each package brings its own credits", async () => {
    const allowance = await creditAllowanceThisPeriod(mockSupabase({}), shop)
    expect(allowance).toBe(PACKAGES.core.credits)
    expect(await creditAllowanceThisPeriod(mockSupabase({}), { ...shop, tier: "growth" })).toBe(PACKAGES.growth.credits)
  })

  it("packs extend the allowance", async () => {
    const supabase = mockSupabase({
      grants: [{ credits: 950 }, { credits: 300 }],
    })
    expect(await creditAllowanceThisPeriod(supabase, shop)).toBe(PACKAGES.core.credits + 1_250)
  })

  it("a pre-subscription (free) shop has only its grants", async () => {
    const free = { ...shop, plan: "free" as const }
    expect(await creditAllowanceThisPeriod(mockSupabase({}), free)).toBe(0)
    expect(
      await creditAllowanceThisPeriod(
        mockSupabase({ grants: [{ credits: 950 }] }),
        free
      )
    ).toBe(950)
  })
})

describe("fail closed at the allowance", () => {
  it("under: not over, remainder = allowance - spend", async () => {
    const supabase = mockSupabase({ spent: [{ credits: 400 }, { credits: 100 }] })
    expect(await isOverCreditLimit(supabase, shop)).toBe(false)
    expect(await remainingCredits(supabase, shop)).toBe(PACKAGES.core.credits - 500)
  })

  it("at the allowance exactly: over (>= is the fail-closed edge)", async () => {
    const supabase = mockSupabase({ spent: [{ credits: PACKAGES.core.credits }] })
    expect(await isOverCreditLimit(supabase, shop)).toBe(true)
    expect(await remainingCredits(supabase, shop)).toBe(0)
  })

  it("voice_minute rows carry credits=0 — the meters never cross", async () => {
    // A month of heavy calling (rows with credits: 0) doesn't touch credits.
    const supabase = mockSupabase({
      spent: [{ credits: 0 }, { credits: 0 }, { credits: 0 }],
    })
    expect(await remainingCredits(supabase, shop)).toBe(PACKAGES.core.credits)
  })

  it("pre-check blocks before any vendor call, with the pack offer", async () => {
    const supabase = mockSupabase({ spent: [{ credits: PACKAGES.core.credits - 50 }] })
    const check = await precheckCredits(supabase, shop, 100)
    expect(check.ok).toBe(false)
    if (!check.ok) {
      expect(check.remaining).toBe(50)
      expect(check.reason).toContain("credit pack")
    }
  })

  it("a pack purchase un-blocks the same spend", async () => {
    const supabase = mockSupabase({
      spent: [{ credits: PACKAGES.core.credits - 50 }],
      grants: [{ credits: 950 }],
    })
    const check = await precheckCredits(supabase, shop, 100)
    expect(check).toEqual({ ok: true, remaining: 1000 })
  })
})

describe("checkFeatureAccess — feature shutoff for Gradia Agent + Whisper", () => {
  // The hard gate every owner-initiated metered surface calls before doing
  // work. Fail-closed on both an inactive plan and an exhausted allowance.
  it("an active shop with credits left has access", async () => {
    const supabase = mockSupabase({ spent: [{ credits: 200 }] })
    expect(await checkFeatureAccess(supabase, shop)).toEqual({ ok: true })
  })

  it("shuts off when the credit allowance is used up (buy-a-pack message)", async () => {
    const supabase = mockSupabase({ spent: [{ credits: PACKAGES.core.credits }] })
    const access = await checkFeatureAccess(supabase, shop)
    expect(access.ok).toBe(false)
    if (!access.ok) {
      expect(access.status).toBe(402)
      expect(access.reason).toContain("in Billing")
    }
  })

  it("shuts off a free (pre-subscription) shop before any spend", async () => {
    const free = { ...shop, plan: "free" as const }
    const access = await checkFeatureAccess(mockSupabase({}), free)
    expect(access.ok).toBe(false)
    if (!access.ok) expect(access.status).toBe(402)
  })

  it("shuts off a past_due shop (fail-closed, no grace)", async () => {
    const pastDue = { ...shop, plan: "past_due" as const }
    const access = await checkFeatureAccess(mockSupabase({}), pastDue)
    expect(access.ok).toBe(false)
  })
})
