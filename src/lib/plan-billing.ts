import type { SupabaseClient } from "@supabase/supabase-js"

import { sendOpsAlert } from "@/lib/alerts"
import { PACKAGES, tierForLookupKey } from "@/lib/packages"
import { getPackageSubscription, type PackageSubscription } from "@/lib/stripe"
import type { ShopPlan, ShopRow } from "@/lib/types/database"

const planFor = (status: string): ShopPlan =>
  status === "active" || status === "trialing" ? "active" : status === "past_due" || status === "unpaid" ? "past_due" : "free"

export type SyncResult = "synced" | "not_a_package" | "no_shop" | "other_subscription" | "failed"

/**
 * Sets a shop's package from what Stripe says right now. Safe to run any number of times and in any order: nothing
 * is worked out from the event itself, and the credit month only moves forward.
 */
export async function syncPackageSubscription(db: SupabaseClient, subscriptionId: string, read: (id: string) => Promise<PackageSubscription> = getPackageSubscription): Promise<SyncResult> {
  const sub = await read(subscriptionId)
  const tier = (sub.items?.data ?? []).map((i) => tierForLookupKey(i.price?.lookup_key)).find((t) => t !== null) ?? null
  if (!tier) return "not_a_package"
  const shopId = sub.metadata?.shop_id
  if (!shopId) return "no_shop"
  const { data, error } = await db.from("shops").select("id, plan, tier, voice_addon, voice_live, stripe_subscription_id, credit_period_start").eq("id", shopId).maybeSingle()
  if (error) return "failed"
  const shop = data as Pick<ShopRow, "id" | "plan" | "tier" | "voice_addon" | "voice_live" | "stripe_subscription_id" | "credit_period_start"> | null
  if (!shop) return "no_shop"

  const plan = planFor(sub.status)
  if (shop.stripe_subscription_id && shop.stripe_subscription_id !== sub.id && (plan === "free" || shop.plan === "active")) {
    // An old one ending changes nothing. A second live one means a shop is paying twice.
    if (plan === "active") {
      await sendOpsAlert({ severity: "SEV-1", source: "billing", title: "A shop has two live subscriptions", detail: "Cancel one in Stripe and refund it.", refs: { shop_id: shop.id, kept: shop.stripe_subscription_id, extra: sub.id } })
    }
    return "other_subscription"
  }

  const calls = plan === "active" && PACKAGES[tier].voiceMinutes > 0
  const period = sub.current_period_start ? new Date(sub.current_period_start * 1000).toISOString() : null
  const { error: saveError } = await db
    .from("shops")
    .update({
      plan,
      tier: plan === "free" ? "core" : tier,
      voice_addon: calls,
      stripe_subscription_id: sub.id,
      stripe_customer_id: sub.customer,
      vapi_stale: true,
      ...(calls ? { voice_addon_ended_at: null } : shop.voice_addon ? { voice_addon_ended_at: new Date().toISOString(), voice_live: false } : {}),
      ...(plan === "active" && period && Date.parse(period) > Date.parse(shop.credit_period_start) ? { credit_period_start: period } : {}),
    })
    .eq("id", shop.id)
  if (saveError) {
    console.error("[billing] package could not be saved:", saveError)
    return "failed"
  }
  return "synced"
}
