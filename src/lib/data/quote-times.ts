import type { SupabaseClient } from "@supabase/supabase-js"

import { getAccessTokenForShop, listCalendarEvents } from "@/lib/aurinko"
import { appointmentBusyRange, isBusyStatus } from "@/lib/availability"
import { connectionStatus } from "@/lib/data/connections"
import { quotedDurationMinutes } from "@/lib/data/quote-duration"
import { openTimes, openTimesWindow, type BusyRange, type OpenDay } from "@/lib/open-times"
import { isQuoteExpired } from "@/lib/quotes"
import { resolveTimeZone, zoneDisplayName } from "@/lib/shop-day"
import { createServiceClient } from "@/lib/supabase/service"
import type { QuoteRow, ShopRow } from "@/lib/types/database"
import { readWorkingHours } from "@/lib/working-hours"

const GOOGLE_TIMEOUT_MS = 4_000
const LOOKBACK_MS = 7 * 86_400_000
const ROW_LIMIT = 1_000

/** Only start times and the zone reach the public page: never what fills the rest. */
export type QuoteOpenTimes = { zone: string; zoneName: string; days: OpenDay[] }

export type ShopForTimes = Pick<
  ShopRow,
  "id" | "timezone" | "settings" | "aurinko_account_id" | "aurinko_access_token_enc" | "aurinko_token_expires_at"
>
type QuoteForTimes = Pick<QuoteRow, "shop_id" | "status" | "valid_until" | "line_items" | "vehicle_id"> & {
  shops: (ShopForTimes & Pick<ShopRow, "voice_config">) | null
}

/**
 * Times to offer on a public quote page, or null when Gradia can't answer
 * honestly. Null falls back to asking for a preferred time. An unread calendar
 * is unknown, never free. Never throws.
 */
export async function loadQuoteOpenTimes(token: string, now: Date = new Date()): Promise<QuoteOpenTimes | null> {
  if (!token || token.length < 16) return null
  try {
    const db = createServiceClient()
    const { data, error } = await db
      .from("quotes")
      .select(
        "shop_id, status, valid_until, line_items, vehicle_id, shops(id, timezone, settings, voice_config, aurinko_account_id, aurinko_access_token_enc, aurinko_token_expires_at)"
      )
      .eq("public_token", token)
      .maybeSingle()
    const quote = data as unknown as QuoteForTimes | null
    const shop = quote?.shops
    if (error || !quote || !shop) return null
    if (!["sent", "viewed"].includes(quote.status) || isQuoteExpired(quote.valid_until)) return null
    if (shop.voice_config?.booking_mode === "calendar_link") return null
    if (shop.id !== quote.shop_id) return null
    const { minutes } = await quotedDurationMinutes(db, quote)
    return await loadShopOpenTimes(db, shop, minutes, now)
  } catch (err) {
    console.warn(`[data/quote-times] unavailable (${err instanceof Error ? err.name : "unknown"})`)
    return null
  }
}

/** The same answer for one shop and job length. The caller has authorized the shop. Never throws. */
export async function loadShopOpenTimes(
  db: SupabaseClient,
  shop: ShopForTimes,
  minutes: number,
  now: Date = new Date()
): Promise<QuoteOpenTimes | null> {
  try {
    const { zone, fallback } = resolveTimeZone(shop.timezone)
    if (fallback) return null
    const range = openTimesWindow(now, zone, minutes)
    const [appointments, google] = await Promise.all([
      db
        .from("appointments")
        .select("scheduled_at, duration_minutes, ends_at, status")
        .eq("shop_id", shop.id)
        .gte("scheduled_at", new Date(range.start.getTime() - LOOKBACK_MS).toISOString())
        .lt("scheduled_at", range.end.toISOString())
        .limit(ROW_LIMIT),
      readGoogleBusy(db, shop, range),
    ])
    if (appointments.error || (appointments.data?.length ?? 0) === ROW_LIMIT || google === null) return null

    const busy: BusyRange[] = [...google]
    for (const row of appointments.data ?? []) {
      if (!isBusyStatus(row.status ?? null)) continue
      const taken = appointmentBusyRange(row)
      if (!taken) return null
      busy.push(taken)
    }
    const days = openTimes({ now, zone, hours: readWorkingHours(shop.settings), durationMinutes: minutes, busy })
    return days.length > 0 ? { zone, zoneName: zoneDisplayName(zone, now), days } : null
  } catch (err) {
    console.warn(`[data/quote-times] unavailable (${err instanceof Error ? err.name : "unknown"})`)
    return null
  }
}

/** Busy time from Google; [] when no calendar is connected; null when one is but can't be read in full. */
async function readGoogleBusy(
  db: SupabaseClient,
  shop: ShopForTimes,
  range: { start: Date; end: Date }
): Promise<BusyRange[] | null> {
  if (!connectionStatus(shop).calendar.connected) return []
  const token = await getAccessTokenForShop(db, shop)
  if (!token) return null
  const events = await listCalendarEvents(
    token,
    "primary",
    { timeMin: range.start.toISOString(), timeMax: range.end.toISOString() },
    { signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS) }
  )
  const out: BusyRange[] = []
  for (const event of events) {
    const startMs = Date.parse(event.start ?? "")
    const endMs = Date.parse(event.end ?? "")
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null
    if (endMs > startMs) out.push({ startMs, endMs })
  }
  return out
}
