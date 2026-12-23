"use server"

import { randomUUID } from "node:crypto"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import { cheapestWith, PACKAGES, packageHas } from "@/lib/packages"
import { renderTemplate } from "@/lib/automations"
import { loadQuietCustomers, loadWinBackShop } from "@/lib/data/win-back"
import { greetingName } from "@/lib/lead-answer"
import { requireShop, requireUser } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import { WIN_BACK_LIMIT } from "@/lib/win-back"

const T = STRINGS.pages.winBack
const schema = z.object({ customerIds: z.array(z.string().uuid()).min(1).max(WIN_BACK_LIMIT), message: z.string().trim().min(1).max(600) }).strict()

export type PrepareWinBackResult = { ok: true; prepared: number; skipped: number } | { ok: false; error: string }

/**
 * Puts one waiting message per chosen person in Approvals. Sends nothing. Who may be invited is
 * worked out again here, so a list that was open for an hour can't reach someone who stopped.
 */
export async function prepareWinBack(input: z.input<typeof schema>): Promise<PrepareWinBackResult> {
  const user = await requireUser()
  const shopCtx = await requireShop()
  const parsed = schema.safeParse(input)
  if (!parsed.success) return { ok: false, error: T.empty }
  const db = await createClient()
  const shop = await loadWinBackShop(db, shopCtx.id)
  const people = shop && await loadQuietCustomers(db, shop, parsed.data.customerIds)
  if (!shop || !people) return { ok: false, error: T.failed }
  if (!packageHas(shop, "campaigns")) return { ok: false, error: STRINGS.packages.upgradeTitle(PACKAGES[cheapestWith("campaigns")].name, STRINGS.packages.features.campaigns.name) }

  const campaignId = randomUUID()
  const cards = people.filter((p) => p.route).map((p) => ({
    shop_id: shop.id,
    action_type: p.route!.channel === "sms" ? "send_sms" : "send_email",
    payload: {
      category: "marketing",
      campaign_id: campaignId,
      ...(p.route!.channel === "sms" ? { to_phone: p.route!.destination } : { to_email: p.route!.destination, subject: T.emailSubject(shop.name) }),
      body: renderTemplate(parsed.data.message, { customer_name: greetingName(p.name) ?? "there", shop_name: shop.name, last_service: p.lastService ?? "last visit" }),
      customer_id: p.id,
      customer_name: p.name,
      reason: T.reason,
      source: "win_back",
      drafted_at: new Date().toISOString(),
    },
    requested_by: user.id,
  }))
  if (cards.length > 0) {
    const { error } = await db.from("pending_actions").insert(cards)
    if (error) return { ok: false, error: T.failed }
  }
  revalidatePath("/approvals")
  revalidatePath("/customers/win-back")
  return { ok: true, prepared: cards.length, skipped: parsed.data.customerIds.length - cards.length }
}
