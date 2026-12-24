/**
 * Day and week windows in the SHOP's time zone, as UTC instants. The server runs
 * in UTC, so "today" by server clock is the wrong day for a west-coast shop
 * every evening. Pure, no I/O.
 */


/** A usable IANA zone, or UTC with `fallback: true` so the UI can say so. */
export function resolveTimeZone(value: string | null | undefined): { zone: string; fallback: boolean } {
  const zone = value?.trim()
  if (!zone) return { zone: "UTC", fallback: true }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format()
    return { zone, fallback: false }
  } catch {
    return { zone: "UTC", fallback: true }
  }
}

/**
 * The clock a booking is told on: its own zone, else the shop's. Bookings from an accepted
 * quote or the assistant carry none, and that means the shop's clock, never the server's.
 */
export function bookingZone(own: string | null | undefined, shop: string | null | undefined): string {
  const first = resolveTimeZone(own)
  return first.fallback ? resolveTimeZone(shop).zone : first.zone
}

function parts(at: Date, zone: string) {
  const out: Record<string, number> = {}
  for (const p of new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at)) {
    if (p.type !== "literal") out[p.type] = Number(p.value)
  }
  return out as { year: number; month: number; day: number; hour: number; minute: number; second: number }
}

function offsetMs(at: Date, zone: string): number {
  const p = parts(at, zone)
  const whole = Math.floor(at.getTime() / 1000) * 1000
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - whole
}

/** Local midnight of a calendar date as a UTC instant (day may overflow). */
function zonedMidnight(year: number, month: number, day: number, zone: string): Date {
  const wall = Date.UTC(year, month - 1, day)
  const first = new Date(wall - offsetMs(new Date(wall), zone))
  // Second pass settles dates where the offset changes near midnight.
  return new Date(wall - offsetMs(first, zone))
}

export type Window = { start: Date; end: Date }

/** Half-open [local midnight, next local midnight). 23 or 25 hours on DST days. */
export function shopDay(now: Date, zone: string): Window {
  const p = parts(now, zone)
  return {
    start: zonedMidnight(p.year, p.month, p.day, zone),
    end: zonedMidnight(p.year, p.month, p.day + 1, zone),
  }
}

/** Half-open Monday-to-Monday week, matching the Calendar page. */
export function shopWeek(now: Date, zone: string): Window {
  const p = parts(now, zone)
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
  const back = weekday === 0 ? 6 : weekday - 1
  return {
    start: zonedMidnight(p.year, p.month, p.day - back, zone),
    end: zonedMidnight(p.year, p.month, p.day - back + 7, zone),
  }
}

/** The shop's calendar date as YYYY-MM-DD, for comparing with date columns. */
export function shopDate(now: Date, zone: string): string {
  const p = parts(now, zone)
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).toISOString().slice(0, 10)
}

export function inWindow(iso: string, w: Window): boolean {
  const t = Date.parse(iso)
  return Number.isFinite(t) && t >= w.start.getTime() && t < w.end.getTime()
}

export function formatDay(now: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long", month: "long", day: "numeric" }).format(now)
}

export function formatTime(iso: string | Date, zone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(new Date(iso))
}

export function formatShortDate(iso: string | Date, zone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric" }).format(new Date(iso))
}

/** "8:30–11:00 AM", or the start alone when the duration was never recorded. */
export function formatTimeRange(startIso: string, minutes: number | null, zone: string): string {
  const start = formatTime(startIso, zone)
  if (!minutes || minutes <= 0) return start
  const end = formatTime(new Date(Date.parse(startIso) + minutes * 60_000), zone)
  const suffix = / ([AP]M)$/
  return start.match(suffix)?.[1] === end.match(suffix)?.[1] ? `${start.replace(suffix, "")}–${end}` : `${start}–${end}`
}


// --- Wall-clock times and calendar dates in the shop's zone -----------------
// Calendar, block time and drag-to-move read and write in the SHOP's zone so a
// viewer on another device clock (or the UTC server) sees the same day and hour.
// A stored instant never changes because the display zone does.

const DAY_MS = 86_400_000

/**
 * The UTC instant for a wall-clock time (minutes after local midnight) on a
 * calendar date in `zone`. A time skipped by a spring-forward gap moves forward
 * by the gap (2:30 AM becomes 3:30 AM); an hour repeated in the fall resolves to
 * its first occurrence. Day and minutes may overflow.
 */
export function zonedTimeToInstant(year: number, month: number, day: number, minutes: number, zone: string): Date {
  const wall = Date.UTC(year, month - 1, day, 0, minutes)
  const before = offsetMs(new Date(wall - DAY_MS), zone)
  const after = offsetMs(new Date(wall + DAY_MS), zone)
  const valid = [wall - before, wall - after].filter((t) => t + offsetMs(new Date(t), zone) === wall)
  if (valid.length > 0) return new Date(Math.min(...valid))
  return new Date(wall - before)
}

/** Minutes after local midnight in `zone` (0–1439). */
export function minutesIntoDay(iso: string | Date, zone: string): number {
  const p = parts(new Date(iso), zone)
  return p.hour * 60 + p.minute
}

export type DateKey = string

/** A strict YYYY-MM-DD calendar date, or null when it is not a real date. */
export function parseDateKey(key: string | null | undefined): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key?.trim() ?? "")
  if (!m) return null
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const d = new Date(Date.UTC(year, month - 1, day))
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null
  return { year, month, day }
}

export function addDaysToKey(key: DateKey, days: number): DateKey {
  const p = parseDateKey(key)
  if (!p) throw new Error(`Not a calendar date: ${key}`)
  return new Date(Date.UTC(p.year, p.month - 1, p.day + days)).toISOString().slice(0, 10)
}

/** 0 = Sunday … 6 = Saturday, for a calendar date (no zone involved). */
export function weekdayOfKey(key: DateKey): number {
  const p = parseDateKey(key)
  if (!p) throw new Error(`Not a calendar date: ${key}`)
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
}

export type ShopCalendarDay = { key: DateKey; start: Date; end: Date }

/** The shop-local day for a calendar date: [local midnight, next local midnight). */
export function dayOfKey(key: DateKey, zone: string): ShopCalendarDay {
  const p = parseDateKey(key)
  if (!p) throw new Error(`Not a calendar date: ${key}`)
  return {
    key,
    start: zonedMidnight(p.year, p.month, p.day, zone),
    end: zonedMidnight(p.year, p.month, p.day + 1, zone),
  }
}

/** Monday-to-Monday week containing `key`, as seven shop-local days. */
export function weekOfKey(key: DateKey, zone: string): ShopCalendarDay[] {
  const weekday = weekdayOfKey(key)
  const monday = addDaysToKey(key, weekday === 0 ? -6 : 1 - weekday)
  return Array.from({ length: 7 }, (_, i) => dayOfKey(addDaysToKey(monday, i), zone))
}

/** Formats a calendar date without letting any zone shift it. */
export function formatDateKey(key: DateKey, options: Intl.DateTimeFormatOptions): string {
  const p = parseDateKey(key)
  if (!p) return key
  return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(Date.UTC(p.year, p.month - 1, p.day, 12)))
}

/** "YYYY-MM-DDTHH:mm" for an <input type="datetime-local">, in the shop's zone. */
export function toZonedInputValue(iso: string | Date, zone: string): string {
  const p = parts(new Date(iso), zone)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`
}

/** Reads a datetime-local value as wall time in the shop's zone; null when malformed. */
export function fromZonedInputValue(value: string, zone: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value.trim())
  if (!m) return null
  const date = parseDateKey(m[1])
  const hour = Number(m[2])
  const minute = Number(m[3])
  if (!date || hour > 23 || minute > 59) return null
  return zonedTimeToInstant(date.year, date.month, date.day, hour * 60 + minute, zone)
}

/** A date and time someone gave: with its own offset it is exact, without one it is the shop's
 *  wall clock. Never the server's. */
export function parseShopTime(value: string, zone: string): Date | null {
  const text = value.trim()
  const wall = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(text)
  if (wall) return fromZonedInputValue(`${wall[1]}T${wall[2]}`, zone)
  // A date alone, or words, is not a time anyone can book.
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text)) return null
  const at = new Date(text)
  return Number.isNaN(at.getTime()) ? null : at
}

/** "Mon, Dec 2, 6:00 PM" in the shop's zone; `withZone` adds "PST" for text that leaves the app. */
export function formatDateTime(iso: string | Date, zone: string, options: { withZone?: boolean } = {}): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: options.withZone ? "short" : undefined,
  }).format(new Date(iso))
}

/** "Pacific Time" (or the zone id when the runtime has no name for it). */
export function zoneDisplayName(zone: string, at: Date = new Date()): string {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longGeneric" })
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName")?.value
    if (name && !/^GMT[+-]/.test(name)) return name
  } catch {
    // fall through
  }
  return zone.replace(/_/g, " ")
}

/** "Jan 4" or "Jan 4 to Jan 6". */
export function dayOffLabel(d: { from: DateKey; to: DateKey }): string {
  const short = (key: DateKey) => formatDateKey(key, { month: "short", day: "numeric" })
  return d.from === d.to ? short(d.from) : `${short(d.from)} to ${short(d.to)}`
}
