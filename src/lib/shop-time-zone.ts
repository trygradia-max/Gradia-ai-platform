/**
 * The shop's canonical time zone: `shops.timezone` (IANA, NOT NULL, column
 * default America/New_York). This module adds no second copy of the zone. The
 * only extra state is a confirmation marker in `shops.settings` that records
 * WHICH zone the owner confirmed and when, so the default a shop was born with
 * is never presented as the owner's choice. Pure; safe on server and client.
 */

import { resolveTimeZone, zoneDisplayName } from "@/lib/shop-day"

/** settings key: `{ zone, at }`. Confirmed only while `zone` equals shops.timezone. */
export const TIME_ZONE_CONFIRMED_KEY = "timezone_confirmed"

/** The column default every shop gets until its owner chooses. */
export const DEFAULT_SHOP_TIME_ZONE = "America/New_York"

export type CommonTimeZone = { zone: string; label: string; places: string }

/**
 * The short list owners pick from. Anything else is reachable through
 * "Another time zone", which still has to pass the same server validation.
 */
export const COMMON_TIME_ZONES: readonly CommonTimeZone[] = [
  { zone: "America/New_York", label: "Eastern Time", places: "New York, Atlanta, Miami" },
  { zone: "America/Chicago", label: "Central Time", places: "Chicago, Dallas, Houston" },
  { zone: "America/Denver", label: "Mountain Time", places: "Denver, Salt Lake City" },
  { zone: "America/Phoenix", label: "Arizona Time", places: "Phoenix, no daylight saving" },
  { zone: "America/Los_Angeles", label: "Pacific Time", places: "Los Angeles, Seattle, Las Vegas" },
  { zone: "America/Anchorage", label: "Alaska Time", places: "Anchorage" },
  { zone: "Pacific/Honolulu", label: "Hawaii Time", places: "Honolulu" },
  { zone: "America/Puerto_Rico", label: "Atlantic Time", places: "Puerto Rico, no daylight saving" },
  { zone: "America/Halifax", label: "Atlantic Time (Canada)", places: "Halifax" },
  { zone: "America/St_Johns", label: "Newfoundland Time", places: "St. John's" },
]

const ZONE_SHAPE = /^[A-Z][A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2}$/

/**
 * Server-side gate for any write of shops.timezone. Accepts a named IANA zone
 * the runtime can use (or UTC). Rejects offsets, abbreviations ("EST"), the
 * sign-inverted Etc/GMT zones, and anything oversized.
 */
export function isAcceptedTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false
  if (value !== "UTC" && (!ZONE_SHAPE.test(value) || value.startsWith("Etc/"))) return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format()
    return true
  } catch {
    return false
  }
}

/** "Pacific Time (Los Angeles)" for the short list, else the runtime's name and the zone id. */
export function timeZoneLabel(zone: string, at: Date = new Date()): string {
  const common = COMMON_TIME_ZONES.find((z) => z.zone === zone)
  if (common) return common.label
  if (zone === "UTC") return "UTC"
  const name = zoneDisplayName(zone, at)
  return name === zone.replace(/_/g, " ") ? name : `${name} (${zone})`
}

export type ConfirmationMarker = { zone: string; at: string }

export function confirmationMarker(zone: string, at: Date): ConfirmationMarker {
  return { zone, at: at.toISOString() }
}

function readMarker(settings: unknown): ConfirmationMarker | null {
  if (!settings || typeof settings !== "object") return null
  const raw = (settings as Record<string, unknown>)[TIME_ZONE_CONFIRMED_KEY]
  if (!raw || typeof raw !== "object") return null
  const { zone, at } = raw as Record<string, unknown>
  return typeof zone === "string" && typeof at === "string" ? { zone, at } : null
}

export type ShopTimeZone = {
  /** The zone every display and day/week calculation uses. */
  zone: string
  /** What is stored, verbatim (may be blank or unusable on a damaged row). */
  stored: string | null
  label: string
  /** The stored value is missing or unusable, so UTC is shown and said. */
  fallback: boolean
  /** The owner confirmed exactly this stored zone. */
  confirmed: boolean
  confirmedAt: string | null
}

/**
 * The truthful reading of a shop row. A legacy shop that never chose keeps its
 * stored zone (the column default) but reads as unconfirmed. A blank or
 * unusable value reads as UTC with `fallback`, never as a guessed local zone.
 */
export function readShopTimeZone(row: { timezone?: string | null; settings?: unknown } | null | undefined): ShopTimeZone {
  const stored = row?.timezone ?? null
  const { zone, fallback } = resolveTimeZone(stored)
  const marker = readMarker(row?.settings)
  const confirmed = !fallback && marker !== null && marker.zone === stored
  return {
    zone,
    stored,
    label: timeZoneLabel(zone),
    fallback,
    confirmed,
    confirmedAt: confirmed ? marker.at : null,
  }
}

/** The device zone, when it is one the server would accept. Client only. */
export function deviceTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return isAcceptedTimeZone(zone) ? zone : null
  } catch {
    return null
  }
}
