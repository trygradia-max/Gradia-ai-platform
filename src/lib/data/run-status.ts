import { cache } from "react"

import { askWhy, MAX_TRIES } from "@/lib/runs"
import { GRADIA_QUOTE_SOURCE } from "@/lib/quote-send"
import { shopDay } from "@/lib/shop-day"
import { readShopTimeZone } from "@/lib/shop-time-zone"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import type { PendingActionRow, ShopRow } from "@/lib/types/database"

const T = STRINGS.runs
export type RunnableCard = Pick<PendingActionRow, "status" | "action_type" | "payload" | "run_attempts" | "run_note">

/** Gradia finishes this one by itself, so it isn't on the owner's list. Only true while Gradia is running. */
export const goesOutAlone = (card: RunnableCard): boolean =>
  card.status === "pending" && (card.run_attempts ?? 0) < MAX_TRIES && askWhy(card.action_type, card.payload as Record<string, unknown>) === null

/** One plain line on each card: why it needs the owner, or when it goes out. */
export function runLine(card: RunnableCard): string | null {
  if (goesOutAlone(card)) return card.run_note ?? T.waiting
  const why = askWhy(card.action_type, card.payload as Record<string, unknown>)
  return why ? T.why[why] : (card.run_note ?? null)
}

export type RunState = Pick<ShopRow, "run_mode" | "is_demo" | "timezone" | "settings" | "plan">

/** The switch, for the signed-in person's shop. Null when it can't be read; `run_mode` null means not released. */
export const getRunState = cache(async (shopId: string): Promise<RunState | null> => {
  const db = await createClient()
  const { data, error } = await db.from("shops").select("run_mode, is_demo, timezone, settings, plan").eq("id", shopId).maybeSingle()
  return error ? null : (data as RunState | null)
})

export type RunToday = { leads: number; messages: number; quotes: number; bookings: number }

/** What Gradia finished by itself since midnight at the shop. Counted from the cards, never estimated. */
export async function loadRunToday(shopId: string, shop: RunState, now: Date = new Date()): Promise<RunToday | null> {
  const db = await createClient()
  const start = shopDay(now, readShopTimeZone(shop).zone).start.toISOString()
  const done = () => db.from("pending_actions").select("id", { count: "exact", head: true }).eq("shop_id", shopId).eq("status", "approved").eq("resolution", "auto").gte("decided_at", start)
  const [messages, quotes, bookings, leads] = await Promise.all([
    done().in("action_type", ["send_sms", "send_email"]).neq("payload->>source", GRADIA_QUOTE_SOURCE),
    done().in("action_type", ["send_sms", "send_email"]).eq("payload->>source", GRADIA_QUOTE_SOURCE),
    done().eq("action_type", "book_appointment"),
    db.from("automation_runs").select("id", { count: "exact", head: true }).eq("shop_id", shopId).eq("result->>by", "gradia").gte("created_at", start),
  ])
  if (messages.error || quotes.error || bookings.error || leads.error) return null
  return { messages: messages.count ?? 0, quotes: quotes.count ?? 0, bookings: bookings.count ?? 0, leads: leads.count ?? 0 }
}
