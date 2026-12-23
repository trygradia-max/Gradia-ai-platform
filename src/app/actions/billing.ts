"use server"


import {
  creditAllowanceThisPeriod,
  creditsSpentThisPeriod,
} from "@/lib/credits"
import type { Tier } from "@/lib/packages"
import { humanUnits, PLAN } from "@/lib/pricing"
import { requireShop } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"
import { voiceBudgetState } from "@/lib/voice-provider"
import type { ShopRow } from "@/lib/types/database"

export type UsageState = {
  plan: string
  tier: Tier
  /** There is a Stripe customer, so the card and invoices page can open. */
  managed: boolean
  voiceAddon: boolean
  credits: {
    used: number
    allowance: number
    remaining: number
    warn: boolean
    over: boolean
  }
  minutes: {
    used: number
    allowance: number
    remaining: number
    warn: boolean
    over: boolean
  }
  /** Human-units framing (copy rule: never bare credits as headline). */
  human: { texts: number; emails: number; calls: number | null }
}

/** The two meters (they never cross), with 80% warn flags + human units. */
export async function getUsageState(): Promise<UsageState> {
  const shopCtx = await requireShop()
  const supabase = await createClient()
  const { data } = await supabase
    .from("shops")
    .select("*")
    .eq("id", shopCtx.id)
    .single()
  const shop = (data as ShopRow | null) ?? null
  if (!shop) {
    return {
      plan: "free",
      tier: "core",
      managed: false,
      voiceAddon: false,
      credits: { used: 0, allowance: 0, remaining: 0, warn: false, over: false },
      minutes: { used: 0, allowance: 0, remaining: 0, warn: false, over: false },
      human: { texts: 0, emails: 0, calls: null },
    }
  }

  const [allowance, spent, voice] = await Promise.all([
    creditAllowanceThisPeriod(supabase, shop),
    creditsSpentThisPeriod(supabase, shop),
    voiceBudgetState(supabase, shop),
  ])
  const creditsRemaining = Math.max(0, allowance - spent)
  const minutesAllowance = voice.budget ?? 0
  const minutesRemaining = Math.max(0, minutesAllowance - voice.usedMinutes)

  return {
    plan: shop.plan,
    tier: shop.tier,
    managed: Boolean(shop.stripe_customer_id),
    voiceAddon: shop.voice_addon,
    credits: {
      used: spent,
      allowance,
      remaining: creditsRemaining,
      warn: allowance > 0 && spent >= allowance * PLAN.WARN_FRACTION,
      over: allowance > 0 && spent >= allowance,
    },
    minutes: {
      used: voice.usedMinutes,
      allowance: minutesAllowance,
      remaining: minutesRemaining,
      warn: voice.warn,
      over: voice.over,
    },
    human: humanUnits({
      creditsRemaining,
      minutesRemaining: shop.voice_addon ? minutesRemaining : null,
    }),
  }
}
