/**
 * The shop's own Google events, shaped for Gradia's week view.
 * Pure: no provider call, no database, no logging of event contents.
 */

import type { AurinkoCalendarEvent } from "@/lib/aurinko"
import { dayOfKey } from "@/lib/shop-day"

export type GoogleEvent = {
  id: string
  title: string | null
  location: string | null
  startIso: string
  endIso: string
}

export type GoogleWeek =
  | { state: "ok"; events: GoogleEvent[]; /** Events whose times couldn't be read. */ unplaced: number }
  | { state: "not_connected" }
  | { state: "unavailable" }

/** One event's share of one shop-local day. */
export type GoogleEventOnDay = {
  event: GoogleEvent
  allDay: boolean
  /** Minutes after local midnight, clamped to the day. */
  startMinutes: number
  endMinutes: number
}

const DAY_MINUTES = 24 * 60

/** Drops the copies of Gradia's own bookings, and counts events that can't be placed. */
export function toGoogleWeek(
  events: AurinkoCalendarEvent[],
  gradiaEventIds: ReadonlySet<string>,
  /** Where the shop is, so an all-day entry lands on its own day. */
  zone = "UTC"
): Extract<GoogleWeek, { state: "ok" }> {
  const out: GoogleEvent[] = []
  let unplaced = 0
  events.forEach((event, index) => {
    if (event.id && gradiaEventIds.has(event.id)) return
    const start = event.allDay ? dayOfKey(event.allDay.from, zone).start.getTime() : event.start ? Date.parse(event.start) : Number.NaN
    const end = event.allDay ? dayOfKey(event.allDay.to, zone).end.getTime() : event.end ? Date.parse(event.end) : Number.NaN
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) {
      unplaced += 1
      return
    }
    out.push({
      id: event.id || `event-${index}`,
      title: event.subject?.trim() || null,
      location: event.location?.trim() || null,
      startIso: new Date(start).toISOString(),
      endIso: new Date(end).toISOString(),
    })
  })
  out.sort((a, b) => a.startIso.localeCompare(b.startIso))
  return { state: "ok", events: out, unplaced }
}

/** Events that touch a day, clamped to it. Covering the whole day reads as all-day. */
export function googleEventsOnDay(
  events: readonly GoogleEvent[],
  day: { startIso: string; endIso: string }
): GoogleEventOnDay[] {
  const dayStart = Date.parse(day.startIso)
  const dayEnd = Date.parse(day.endIso)
  return events.flatMap((event) => {
    const start = Math.max(Date.parse(event.startIso), dayStart)
    const end = Math.min(Date.parse(event.endIso), dayEnd)
    if (end <= start) return []
    return [{
      event,
      allDay: start === dayStart && end === dayEnd,
      startMinutes: Math.round((start - dayStart) / 60_000),
      endMinutes: Math.min(DAY_MINUTES, Math.round((end - dayStart) / 60_000)),
    }]
  })
}
