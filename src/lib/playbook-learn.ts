/**
 * Reads a shop's own calendar and leaves the owner short yes-or-no suggestions. Nothing here changes the shop, and
 * no entry's title, guest or place is stored: only the counts `calendar-learning.ts` makes from them.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

import { getAccessTokenForShop, type AurinkoCalendarEvent } from "@/lib/aurinko"
import { learnFromCalendar, suggestionsFrom, type CalendarEntry } from "@/lib/calendar-learning"
import { eventSpan } from "@/lib/calendar-span"
import { connectionStatus } from "@/lib/data/connections"
import { listShopEvents, needsCalendarPick } from "@/lib/shop-calendars"
import { resolveTimeZone } from "@/lib/shop-day"
import type { ServiceRow, ShopRow } from "@/lib/types/database"

const DAY = 86_400_000
const MONTHS_BACK = 12
const TIMEOUT_MS = 12_000
export const LEARN_COLUMNS = "id, timezone, settings, plan, aurinko_account_id, aurinko_access_token_enc, aurinko_token_expires_at"
export type LearnShop = Pick<ShopRow, "id" | "timezone" | "settings" | "plan" | "aurinko_account_id" | "aurinko_access_token_enc" | "aurinko_token_expires_at">

export type LearnResult = { state: "ok"; entries: number; suggestions: number } | { state: "not_connected" | "unreadable" | "choose" }

/** `db` is the service client: the caller has already decided this shop may be read. Never throws. */
export async function learnShop(db: SupabaseClient, shop: LearnShop, now: Date = new Date()): Promise<LearnResult> {
  try {
    if (!connectionStatus(shop).calendar.connected) return { state: "not_connected" }
    if (needsCalendarPick(shop.settings)) return { state: "choose" }
    const token = await getAccessTokenForShop(db, shop)
    if (!token) return { state: "unreadable" }
    const zone = resolveTimeZone(shop.timezone).zone
    const months = Array.from({ length: MONTHS_BACK + 3 }, (_, i) => now.getTime() + (i - MONTHS_BACK) * 30 * DAY)
    const seen = new Map<string, AurinkoCalendarEvent>()
    // Three at a time: a year is thirteen short reads, and the provider limits how fast they can come.
    for (let i = 0; i < months.length; i += 3) {
      const parts = await Promise.all(months.slice(i, i + 3).map((from) =>
        listShopEvents(token, shop.settings, { timeMin: new Date(from).toISOString(), timeMax: new Date(from + 30 * DAY).toISOString() }, { signal: AbortSignal.timeout(TIMEOUT_MS) })))
      for (const [n, event] of parts.flat().entries()) seen.set(event.id || `${i}-${n}`, event)
    }
    const entries: CalendarEntry[] = [...seen.values()].flatMap((event) => {
      const span = eventSpan(event, zone)
      return span === null || span === "nothing" ? [] : [{ startMs: span.startMs, endMs: span.endMs, title: event.subject ?? "", allDay: event.allDay ?? null, side: event.side === true }]
    })
    const { data, error } = await db.from("services").select("id, name, duration_minutes, duration_by_size").eq("shop_id", shop.id).eq("active", true)
    if (error) return { state: "unreadable" }
    const services = (data as Pick<ServiceRow, "id" | "name" | "duration_minutes" | "duration_by_size">[] | null) ?? []
    const learned = learnFromCalendar(entries, { zone, now, services })
    const ideas = suggestionsFrom(learned, shop, services)

    for (const idea of ideas) {
      const { error: failed } = await db.rpc("put_shop_suggestion", { p_shop: shop.id, p_kind: idea.kind, p_key: idea.key, p_value: idea.value, p_source: "calendar", p_seen: idea.seen })
      if (failed) return { state: "unreadable" }
    }
    // An idea the calendar no longer supports shouldn't keep asking.
    const { data: open } = await db.from("shop_suggestions").select("id, kind, key").eq("shop_id", shop.id).eq("source", "calendar").eq("status", "open")
    const stale = ((open as { id: string; kind: string; key: string }[] | null) ?? []).filter((o) => !ideas.some((i) => i.kind === o.kind && i.key === o.key)).map((o) => o.id)
    if (stale.length > 0) await db.from("shop_suggestions").delete().eq("shop_id", shop.id).in("id", stale)
    await db.from("shop_learning").upsert({ shop_id: shop.id, learned_at: now.toISOString(), entries: learned.entries }, { onConflict: "shop_id" })
    return { state: "ok", entries: learned.entries, suggestions: ideas.length }
  } catch (err) {
    // The provider's message can echo account details: log the kind only.
    console.warn(`[playbook-learn] read failed (${err instanceof Error ? err.name : "unknown"})`)
    return { state: "unreadable" }
  }
}

const WEEK = 7 * DAY
/** Once a week for each connected shop, a few per run so no run is long. */
export async function learnDueShops(db: SupabaseClient, now: Date = new Date(), limit = 4): Promise<number> {
  const { data: recent, error } = await db.from("shop_learning").select("shop_id").gte("learned_at", new Date(now.getTime() - WEEK).toISOString()).limit(1_000)
  if (error) return 0
  const done = new Set(((recent as { shop_id: string }[] | null) ?? []).map((r) => r.shop_id))
  const { data } = await db.from("shops").select(LEARN_COLUMNS).eq("plan", "active").not("aurinko_access_token_enc", "is", null).order("id").limit(1_000)
  const due = ((data as unknown as LearnShop[] | null) ?? []).filter((s) => !done.has(s.id)).slice(0, limit)
  let learned = 0
  for (const shop of due) {
    const result = await learnShop(db, shop, now)
    if (result.state === "ok") learned += 1
    // Try again tomorrow, not every five minutes.
    else await db.from("shop_learning").upsert({ shop_id: shop.id, learned_at: new Date(now.getTime() - WEEK + DAY).toISOString() }, { onConflict: "shop_id" })
  }
  return learned
}
