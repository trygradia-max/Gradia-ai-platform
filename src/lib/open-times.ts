/**
 * Start times a shop could offer for one job. Pure: hours, busy time and "now"
 * go in, instants come out. A listed time is a suggestion the shop still
 * confirms, never a held slot.
 */

import { addDaysToKey, dayOfKey, shopDate, weekdayOfKey, zonedTimeToInstant, parseDateKey } from "@/lib/shop-day"
import { isFull } from "@/lib/playbook"
import { parseTimeMinutes, type WorkingHours } from "@/lib/working-hours"

export type BusyRange = { startMs: number; endMs: number; /** Closes the whole shop, not one bay. */ whole?: boolean }
export type OpenDay = { key: string; times: string[] }

export const OPEN_TIMES_DAYS_AHEAD = 21
const MAX_DAYS = 6
const MAX_TIMES_PER_DAY = 6
const STEP_MINUTES = 60
const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const

export function openTimes(input: {
  now: Date
  zone: string
  hours: WorkingHours
  durationMinutes: number
  busy: readonly BusyRange[]
  /** Cars the shop works on at once. */
  bays?: number
  /** Holidays and days off, on top of the weekly hours. */
  closed?: (key: string) => boolean
}): OpenDay[] {
  const { zone, hours, durationMinutes, busy } = input
  const today = shopDate(input.now, zone)
  const out: OpenDay[] = []
  // From tomorrow: same-day work is a phone call, not a web pick.
  for (let ahead = 1; ahead <= OPEN_TIMES_DAYS_AHEAD && out.length < MAX_DAYS; ahead += 1) {
    const key = addDaysToKey(today, ahead)
    if (input.closed?.(key)) continue
    const day = hours[WEEKDAY_KEYS[weekdayOfKey(key)]]
    const date = parseDateKey(key)
    const open = day ? parseTimeMinutes(day.open) : null
    const close = day ? parseTimeMinutes(day.close) : null
    if (!date || open === null || close === null || close <= open) continue

    // Work longer than the day (coatings, PPF) is a drop-off at opening time.
    const longJob = durationMinutes > close - open
    const last = longJob ? open : close - durationMinutes
    const times: string[] = []
    for (let minute = open; minute <= last && times.length < MAX_TIMES_PER_DAY; minute += STEP_MINUTES) {
      const start = zonedTimeToInstant(date.year, date.month, date.day, minute, zone)
      const startMs = start.getTime()
      const endMs = startMs + durationMinutes * 60_000
      if (isFull(busy, startMs, endMs, input.bays ?? 1)) continue
      times.push(start.toISOString())
    }
    if (times.length > 0) out.push({ key, times })
  }
  return out
}

/** The range that must be read to answer for every offered day. */
export function openTimesWindow(now: Date, zone: string, durationMinutes: number): { start: Date; end: Date } {
  const lastDay = dayOfKey(addDaysToKey(shopDate(now, zone), OPEN_TIMES_DAYS_AHEAD), zone)
  return { start: now, end: new Date(lastDay.end.getTime() + durationMinutes * 60_000) }
}
