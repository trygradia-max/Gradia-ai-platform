/**
 * The Monday note: what Gradia did last week, to the owner's own sign-in email. Used where the shop can't be texted
 * yet. Counts only, no customer details. Goes out once per shop per week, through the operational sender, never the
 * shop's customer mailbox, and only when that sender is set up.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

import { formatReceiptDollars, type RoiReceipt } from "@/lib/data/roi-receipt"
import { managerNotificationConfig, sendManagerNotification } from "@/lib/notification-email-provider"
import { STRINGS } from "@/lib/strings"
import type { ShopRow } from "@/lib/types/database"

const T = STRINGS.playbook.weekly
export type WeeklyExtras = { quotesSent: number; quotesWon: number; waiting: number }
export const wantsWeekly = (settings: ShopRow["settings"] | null): boolean =>
  ((settings ?? {}) as { playbook?: { weekly_note_off?: unknown } }).playbook?.weekly_note_off !== true

export function weeklyMessage(shopName: string | null, receipt: RoiReceipt, extras: WeeklyExtras | null, baseUrl: string | null): { subject: string; body: string } {
  // One line, no header injection from a shop name.
  const shop = (shopName ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 80) || "your shop"
  return {
    subject: T.subject(shop, receipt.bookingsMade),
    body: [
      T.intro(shop),
      "",
      T.leads(receipt.leadsCaught),
      extras ? T.quotes(extras.quotesSent, extras.quotesWon) : null,
      T.bookings(receipt.bookingsMade, receipt.moneyInPlayCents > 0 ? formatReceiptDollars(receipt.moneyInPlayCents) : null),
      T.messages(receipt.messagesSent),
      extras && extras.waiting > 0 ? T.waiting(extras.waiting) : null,
      "",
      baseUrl ? `${baseUrl}/dashboard` : null,
      T.footer,
    ].filter((line): line is string => line !== null).join("\n"),
  }
}

async function readExtras(db: SupabaseClient, shopId: string, receipt: RoiReceipt): Promise<WeeklyExtras | null> {
  const quotes = () => db.from("quotes").select("id", { count: "exact", head: true }).eq("shop_id", shopId)
  const [sent, won, waiting] = await Promise.all([
    quotes().gte("sent_at", receipt.periodStart).lt("sent_at", receipt.periodEnd),
    quotes().in("status", ["accepted", "booked"]).gte("responded_at", receipt.periodStart).lt("responded_at", receipt.periodEnd),
    db.from("pending_actions").select("id", { count: "exact", head: true }).eq("shop_id", shopId).eq("status", "pending"),
  ])
  return sent.error || won.error || waiting.error ? null : { quotesSent: sent.count ?? 0, quotesWon: won.count ?? 0, waiting: waiting.count ?? 0 }
}

function dashboardOrigin(): string | null {
  try { return new URL(process.env.GRADIA_DASHBOARD_URL?.trim() ?? "").origin } catch { return null }
}

export type WeeklyOutcome = "sent" | "off" | "already" | "failed"

/** `db` is the service client, for a shop the cron itself loaded. */
export async function sendWeeklyNote(db: SupabaseClient, shop: Pick<ShopRow, "id" | "name" | "owner_id">, receipt: RoiReceipt): Promise<WeeklyOutcome> {
  const config = managerNotificationConfig()
  if (!config) return "off"
  const week = receipt.periodEnd.slice(0, 10)
  await db.from("shop_learning").upsert({ shop_id: shop.id }, { onConflict: "shop_id", ignoreDuplicates: true })
  // Claimed before sending: a second run of the same week finds nothing to claim.
  const { data: claimed, error } = await db.from("shop_learning").update({ weekly_sent_for: week }).eq("shop_id", shop.id).or(`weekly_sent_for.is.null,weekly_sent_for.lt.${week}`).select("shop_id")
  if (error) return "failed"
  if (!claimed?.length) return "already"
  const { data: owner } = await db.auth.admin.getUserById(shop.owner_id)
  const to = owner?.user?.email
  if (!to) return "failed"
  const message = weeklyMessage(shop.name, receipt, await readExtras(db, shop.id, receipt), dashboardOrigin())
  const { state } = await sendManagerNotification({ id: `weekly/${shop.id}/${week}`, sender_email: config.from, recipient_email: to, ...message })
  return state === "accepted" ? "sent" : "failed"
}
