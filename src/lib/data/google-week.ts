import { getAccessTokenForShop } from "@/lib/aurinko"
import { listShopEvents } from "@/lib/shop-calendars"
import { connectionStatus } from "@/lib/data/connections"
import { toGoogleWeek, type GoogleWeek } from "@/lib/google-week"
import { requireShop } from "@/lib/shop"
import { resolveTimeZone } from "@/lib/shop-day"
import { createClient } from "@/lib/supabase/server"
import type { ShopRow } from "@/lib/types/database"

const TIMEOUT_MS = 6_000

type ShopFields = Pick<
  ShopRow,
  "id" | "timezone" | "settings" | "aurinko_account_id" | "aurinko_access_token_enc" | "aurinko_token_expires_at"
>

/**
 * The signed-in owner's Google events for a range. Reads only: nothing is
 * stored in Gradia and nothing changes in Google. Never throws, and a failed
 * read is "unavailable", never an empty week.
 */
export async function loadGoogleWeek(range: { startIso: string; endIso: string }): Promise<GoogleWeek> {
  const shop = await requireShop()
  try {
    const db = await createClient()
    const { data, error } = await db
      .from("shops")
      .select("id, timezone, settings, aurinko_account_id, aurinko_access_token_enc, aurinko_token_expires_at")
      .eq("id", shop.id)
      .maybeSingle()
    if (error || !data) return { state: "unavailable" }
    const fields = data as unknown as ShopFields
    if (!connectionStatus(fields).calendar.connected) return { state: "not_connected" }

    const token = await getAccessTokenForShop(db, fields)
    if (!token) return { state: "unavailable" }
    const [events, mirrored] = await Promise.all([
      listShopEvents(token, fields.settings, { timeMin: range.startIso, timeMax: range.endIso }, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
      // Gradia's own bookings are already on the page as jobs.
      db
        .from("appointments")
        .select("aurinko_event_id")
        .eq("shop_id", shop.id)
        .gte("scheduled_at", new Date(Date.parse(range.startIso) - 7 * 86_400_000).toISOString())
        .lt("scheduled_at", range.endIso)
        .not("aurinko_event_id", "is", null)
        .limit(1_000),
    ])
    if (mirrored.error) return { state: "unavailable" }
    const ids = new Set(((mirrored.data as { aurinko_event_id: string }[] | null) ?? []).map((r) => r.aurinko_event_id))
    return toGoogleWeek(events, ids, resolveTimeZone(fields.timezone).zone)
  } catch (err) {
    // The provider's message can echo account details: log the kind only.
    console.warn(`[data/google-week] read failed (${err instanceof Error ? err.name : "unknown"})`)
    return { state: "unavailable" }
  }
}
