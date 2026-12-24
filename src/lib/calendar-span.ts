import type { AurinkoCalendarEvent } from "@/lib/aurinko"
import { dayOfKey } from "@/lib/shop-day"

/** Written on a day the shop isn't working. */
const CLOSED = /\b(closed|vacation|holidays?|day off|off work|out of (?:town|office)|ooo|not working|no work|family trip)\b/i
/** All-day notes that don't fill a day. */
const NOTE = /\b(birthday|bday|anniversary|pay ?day|payroll|rent|bills?|due|reminder|remind|order|deliver(?:y|ies)|renew(?:al)?|tax(?:es)?|insurance)\b/i

export const readsClosed = (title: string | null | undefined): boolean => CLOSED.test(title ?? "")

export type EventSpan = { startMs: number; endMs: number; allDay: boolean; /** Closes the whole shop. */ whole: boolean }

/**
 * When a calendar entry fills the shop, or "nothing" for a note that doesn't, or null when its time can't be read.
 * An all-day entry has no time zone of its own, so it runs from midnight to midnight where the shop is.
 */
export function eventSpan(event: AurinkoCalendarEvent, zone: string): EventSpan | "nothing" | null {
  if (event.free) return "nothing"
  // "Closed" on one person's or one bay's calendar takes that one out. Only the main calendar closes the shop.
  const whole = readsClosed(event.subject) && event.side !== true
  if (event.allDay) {
    if (!readsClosed(event.subject) && NOTE.test(event.subject ?? "")) return "nothing"
    return { startMs: dayOfKey(event.allDay.from, zone).start.getTime(), endMs: dayOfKey(event.allDay.to, zone).end.getTime(), allDay: true, whole }
  }
  const startMs = Date.parse(event.start ?? "")
  const endMs = Date.parse(event.end ?? "")
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return null
  return endMs === startMs ? "nothing" : { startMs, endMs, allDay: false, whole }
}
