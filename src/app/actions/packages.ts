"use server"

import { z } from "zod"

import { configuredAppOrigin } from "@/lib/app-origin"
import { FEATURES } from "@/lib/features"
import { PACKAGES, PACKS, SOLD_TIERS } from "@/lib/packages"
import { requireShop, requireUser } from "@/lib/shop"
import { createPackageCheckout, createPortalSession, getPackageSubscription, priceIdFor } from "@/lib/stripe"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import type { ShopRow } from "@/lib/types/database"

const T = STRINGS.packages
export type BillingLink = { ok: true; url: string } | { ok: false; error: string }
type BillingShop = Pick<ShopRow, "id" | "plan" | "tier" | "stripe_customer_id" | "stripe_subscription_id">

/** The owner's own shop, read under their own access. Nothing here takes a shop, a price or an amount from the page. */
async function ownerBilling(): Promise<{ email: string | null; shop: BillingShop; origin: string } | null> {
  const origin = configuredAppOrigin()
  const user = await requireUser()
  const active = await requireShop()
  const db = await createClient()
  const { data } = await db.from("shops").select("id, plan, tier, stripe_customer_id, stripe_subscription_id").eq("id", active.id).eq("owner_id", user.id).maybeSingle()
  return data && origin ? { email: user.email ?? null, shop: data as BillingShop, origin } : null
}
const link = async (make: () => Promise<{ url: string | null }>): Promise<BillingLink> => {
  try {
    const { url } = await make()
    return url ? { ok: true, url } : { ok: false, error: T.failed }
  } catch (err) {
    console.error("[billing] link failed:", err)
    return { ok: false, error: T.failed }
  }
}

/** Starts a package, or opens Stripe's page to change one. Stripe shows the amount before anything is charged. */
export async function choosePackage(input: string): Promise<BillingLink> {
  const tier = z.enum(SOLD_TIERS).safeParse(input)
  if (!tier.success) return { ok: false, error: T.failed }
  if (!FEATURES.checkout) return { ok: false, error: T.notOpen }
  const me = await ownerBilling()
  if (!me) return { ok: false, error: T.failed }
  const p = PACKAGES[tier.data]
  const back = `${me.origin}/billing`
  return link(async () => {
    const priceId = await priceIdFor({ lookupKey: p.lookupKey, priceCents: p.priceCents, monthly: true })
    if (me.shop.stripe_subscription_id && me.shop.stripe_customer_id && me.shop.plan !== "free") {
      const item = (await getPackageSubscription(me.shop.stripe_subscription_id)).items?.data?.[0]
      if (!item) throw new Error("subscription has no item")
      return createPortalSession({ customerId: me.shop.stripe_customer_id, returnUrl: back, change: { subscriptionId: me.shop.stripe_subscription_id, itemId: item.id, priceId } })
    }
    return createPackageCheckout({ shopId: me.shop.id, priceId, customerId: me.shop.stripe_customer_id, customerEmail: me.email, successUrl: `${back}?checkout=done`, cancelUrl: back })
  })
}

export async function buyPack(input: string): Promise<BillingLink> {
  const kind = z.enum(["credit", "minute"]).safeParse(input)
  if (!kind.success) return { ok: false, error: T.failed }
  if (!FEATURES.checkout) return { ok: false, error: T.notOpen }
  const me = await ownerBilling()
  if (!me) return { ok: false, error: T.failed }
  if (me.shop.plan !== "active" || (kind.data === "minute" && PACKAGES[me.shop.tier].voiceMinutes === 0)) return { ok: false, error: T.packNeedsPackage }
  const pack = PACKS[kind.data]
  const back = `${me.origin}/billing`
  return link(async () => createPackageCheckout({
    shopId: me.shop.id, pack: kind.data, customerId: me.shop.stripe_customer_id, customerEmail: me.email, successUrl: `${back}?checkout=done`, cancelUrl: back,
    priceId: await priceIdFor({ lookupKey: pack.lookupKey, priceCents: pack.priceCents, monthly: false }),
  }))
}

/** Card, invoices and cancelling, on Stripe's own page. Works even when new checkouts are closed. */
export async function openBillingPortal(): Promise<BillingLink> {
  const me = await ownerBilling()
  const customerId = me?.shop.stripe_customer_id
  if (!me || !customerId) return { ok: false, error: T.failed }
  return link(() => createPortalSession({ customerId, returnUrl: `${me.origin}/billing` }))
}
