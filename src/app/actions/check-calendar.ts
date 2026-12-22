"use server"

import { connectionStatus } from "@/lib/data/connections"
import { tryDecryptSecret } from "@/lib/crypto"
import { getOptionalShop, requireUser } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"
import {
  CALENDAR_READ_TIMEOUT_MS,
  probePrimaryCalendarRead,
  type CalendarReadCheckResult,
  type CalendarReadState,
} from "@/lib/calendar-read-check"

/**
 * Owner-initiated read check of the active shop's connected calendar.
 *
 * Read-only end to end: selects the stored token for the caller's active
 * shop (RLS + ownership via `getOptionalShop`), makes one bounded read of
 * the primary calendar, and returns a state. It never refreshes or saves
 * tokens, writes to the database or provider, or returns event data.
 *
 * `expectedShopId` is the shop that rendered the card. When the active shop
 * has changed since (e.g. switched in another tab), nothing is checked and
 * `shop_changed` is returned so the UI can refresh instead of attributing
 * a result to the wrong shop.
 */
export async function checkCalendarRead(
  expectedShopId: string
): Promise<CalendarReadCheckResult> {
  const owner = await requireUser()
  const checkedAt = new Date().toISOString()
  const result = (
    state: CalendarReadState,
    shop: { id: string; name: string } | null
  ): CalendarReadCheckResult => ({
    state,
    shopId: shop?.id ?? null,
    shopName: shop?.name ?? null,
    checkedAt,
  })

  const shop = await getOptionalShop()
  if (!shop) return result("no_shop", null)

  if (expectedShopId !== shop.id) return result("shop_changed", shop)

  const supabase = await createClient()
  const { data, error } = await supabase
    .from("shops")
    .select("aurinko_account_id, aurinko_access_token_enc, aurinko_token_expires_at")
    .eq("owner_id", owner.id)
    .eq("id", shop.id)
    .maybeSingle()
  if (error) {
    console.warn("[check-calendar] shop credential read failed")
    return result("check_failed", shop)
  }
  const row = data as
    | { aurinko_account_id: number | null; aurinko_access_token_enc: string | null; aurinko_token_expires_at: string | null }
    | null
  if (!row?.aurinko_access_token_enc || !connectionStatus(row).calendar.connected) return result("not_connected", shop)

  // Do not refresh here: a check must not mint or persist credentials.
  if (row.aurinko_token_expires_at) {
    const expiresAtMs = Date.parse(row.aurinko_token_expires_at)
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now() + CALENDAR_READ_TIMEOUT_MS) {
      return result("token_expired", shop)
    }
  }

  const accessToken = tryDecryptSecret(row.aurinko_access_token_enc)
  if (!accessToken) return result("not_connected", shop)

  const probe = await probePrimaryCalendarRead(accessToken)
  if (probe.state !== "readable") {
    // State and status only — never the response body or event data.
    console.warn(
      `[check-calendar] read check ${probe.state}${probe.httpStatus ? ` (HTTP ${probe.httpStatus})` : ""}`
    )
  }
  return result(probe.state, shop)
}
