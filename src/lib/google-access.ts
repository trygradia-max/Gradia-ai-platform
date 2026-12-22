/**
 * What the shop's one Google connection was asked for.
 *
 * Calendar and Gmail share one stored credential. A shop may connect only its
 * calendar, so holding a credential no longer proves Gradia can read or send
 * mail. The calendar-only connect records that here; a shop with no record
 * connected before the two were separate and granted both.
 */

import type { ShopRow } from "@/lib/types/database"

export type GoogleAccess = "calendar" | "calendar_and_mail"

/** Key on `shops.settings`. Written only with the credential it describes. */
export const GOOGLE_ACCESS_KEY = "google_access"

export const GOOGLE_SCOPES: Record<GoogleAccess, string> = {
  calendar: "Calendar.ReadWrite",
  calendar_and_mail: "Mail.Read Mail.ReadWrite Mail.Send Calendar.ReadWrite",
}

type Settings = Record<string, unknown> | null | undefined

/** Only the exact value asks for less; anything else is the full connection. */
export function parseGoogleAccess(value: string | null | undefined): GoogleAccess {
  return value === "calendar" ? "calendar" : "calendar_and_mail"
}

export function readGoogleAccess(settings: Settings): GoogleAccess {
  const value = settings?.[GOOGLE_ACCESS_KEY]
  return parseGoogleAccess(typeof value === "string" ? value : null)
}

export function withGoogleAccess(settings: Settings, access: GoogleAccess): Record<string, unknown> {
  return { ...(settings ?? {}), [GOOGLE_ACCESS_KEY]: access }
}

/** Is a Google credential on file that was granted mail access? */
export function hasMailCredential(
  shop: Partial<Pick<ShopRow, "aurinko_access_token_enc" | "settings">> | null | undefined
): boolean {
  return Boolean(shop?.aurinko_access_token_enc?.trim()) && readGoogleAccess(shop?.settings) !== "calendar"
}
