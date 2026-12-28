/**
 * The Shop Playbook: the few facts Gradia works from, and whether the owner has said they're right. Pure. The same
 * rules are in the database (`playbook_missing`), which is what stops Gradia from being started too early.
 */
import { connectionStatus } from "@/lib/data/connections"
import { needsCalendarPick } from "@/lib/shop-calendars"
import { addDaysToKey, weekdayOfKey, type DateKey } from "@/lib/shop-day"
import type { ServiceRow, ShopRow } from "@/lib/types/database"

type Settings = ShopRow["settings"] | Record<string, unknown> | null | undefined
const group = (settings: Settings, name: string): Record<string, unknown> => (((settings ?? {}) as Record<string, unknown>)[name] ?? {}) as Record<string, unknown>

// ---------- Days the shop is closed ----------

export type DayOff = { from: DateKey; to: DateKey; label: string }
export const MAX_DAYS_OFF = 40
const KEY = /^\d{4}-\d{2}-\d{2}$/

export function readDaysOff(settings: Settings): DayOff[] {
  const raw = group(settings, "calendar").days_off
  if (!Array.isArray(raw)) return []
  return raw.flatMap((d: Partial<DayOff>) =>
    typeof d?.from === "string" && typeof d.to === "string" && KEY.test(d.from) && KEY.test(d.to) && d.to >= d.from ? [{ from: d.from, to: d.to, label: String(d.label ?? "").slice(0, 60) }] : []
  ).slice(0, MAX_DAYS_OFF)
}

/** Closed on the big holidays unless the owner says otherwise. Offering Christmas morning is the worse mistake. */
export const opensOnHolidays = (settings: Settings): boolean => group(settings, "calendar").open_holidays === true

function nthWeekday(year: number, month: number, weekday: number, nth: number): DateKey {
  const first = `${year}-${String(month).padStart(2, "0")}-01`
  return addDaysToKey(first, ((weekday - weekdayOfKey(first) + 7) % 7) + (nth - 1) * 7)
}
export function holidays(year: number): { key: DateKey; label: string }[] {
  // Counted back from June 1, so it is the last Monday in May however many there are.
  const june = `${year}-06-01`
  return [
    { key: `${year}-01-01`, label: "New Year's Day" },
    { key: addDaysToKey(june, -(((weekdayOfKey(june) - 1 + 6) % 7) + 1)), label: "Memorial Day" },
    { key: `${year}-07-04`, label: "Independence Day" },
    { key: nthWeekday(year, 9, 1, 1), label: "Labor Day" },
    { key: nthWeekday(year, 11, 4, 4), label: "Thanksgiving" },
    { key: `${year}-12-25`, label: "Christmas Day" },
  ]
}

/** Why the shop is closed on a day its weekly hours say it's open, or null. */
export function closedReason(settings: Settings, key: DateKey): string | null {
  const off = readDaysOff(settings).find((d) => key >= d.from && key <= d.to)
  if (off) return off.label || "Day off"
  return opensOnHolidays(settings) ? null : (holidays(Number(key.slice(0, 4))).find((h) => h.key === key)?.label ?? null)
}

// ---------- How many cars at once ----------

export const MAX_BAYS = 20
/** Cars the shop can work on at the same time. One until the owner says more. */
export function readBays(settings: Settings): number {
  const n = group(settings, "calendar").bays
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_BAYS ? n : 1
}

type Span = { startMs: number; endMs: number; /** Closes the whole shop, not one bay. */ whole?: boolean }
/** Is there no room for a job in this window? Counts the most jobs open at any one moment. */
export function isFull(busy: readonly Span[], startMs: number, endMs: number, bays: number): boolean {
  const inside = busy.filter((b) => b.startMs < endMs && startMs < b.endMs)
  if (inside.some((b) => b.whole)) return true
  if (inside.length < bays) return false
  return inside.some((a) => {
    const at = Math.max(a.startMs, startMs)
    return inside.filter((b) => b.startMs <= at && at < b.endMs).length >= bays
  })
}

// ---------- Is it ready? ----------

export type Basic = "hours" | "calendar" | "menu"
export const usesOnlyGradia = (settings: Settings): boolean => group(settings, "calendar").only_gradia === true
const confirmed = (settings: Settings, name: string): boolean => Boolean(group(settings, "playbook")[name])
export const hoursConfirmed = (settings: Settings): boolean => confirmed(settings, "hours_confirmed_at")
export const menuConfirmed = (settings: Settings): boolean => confirmed(settings, "menu_confirmed_at")

/** Gradia can see everything that fills this shop's day. */
export const calendarKnown = (shop: Parameters<typeof connectionStatus>[0] & Partial<Pick<ShopRow, "settings" | "is_demo">>): boolean =>
  shop?.is_demo === true || (connectionStatus(shop).calendar.connected ? !needsCalendarPick(shop?.settings) : usesOnlyGradia(shop?.settings))

type MenuFacts = Pick<ServiceRow, "price_cents" | "duration_minutes" | "active"> & Partial<Pick<ServiceRow, "base_price_by_size">>
export const priceable = (s: MenuFacts): boolean => s.active !== false && Number(s.duration_minutes) > 0 && (s.price_cents > 0 || Object.values(s.base_price_by_size ?? {}).some((c) => Number(c) > 0))

export function missingBasics(shop: Parameters<typeof calendarKnown>[0], services: readonly MenuFacts[]): Basic[] {
  const out: Basic[] = []
  if (!calendarKnown(shop)) out.push("calendar")
  if (!menuConfirmed(shop?.settings) || !services.some(priceable)) out.push("menu")
  if (!hoursConfirmed(shop?.settings)) out.push("hours")
  return out
}
