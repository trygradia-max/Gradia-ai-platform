/**
 * Which Google calendars make up the shop: often one per bay or technician. Gradia reads all of them before it offers
 * or books a time, and puts its own bookings on one. Until the owner picks, that is the connected account's main one.
 */
import { listCalendarEvents, type AurinkoCalendar, type AurinkoCalendarEvent } from "@/lib/aurinko"
import type { ShopRow } from "@/lib/types/database"

/** The provider's own name for the connected account's main calendar. */
export const MAIN = "primary"
export const MAX_CALENDARS = 25
export type ChosenCalendar = { id: string; name: string }
export type ShopCalendars = { read: ChosenCalendar[]; /** Where Gradia adds its bookings. Always one it also reads. */ bookIn: string }

type Settings = ShopRow["settings"] | Record<string, unknown> | null | undefined
const isChosen = (c: Partial<ChosenCalendar> | null): c is ChosenCalendar => typeof c?.id === "string" && c.id.length > 0 && c.id.length <= 300

export function readCalendars(settings: Settings): ShopCalendars {
  const saved = ((settings ?? {}) as { calendar?: { google?: { read?: unknown; book_in?: unknown } } }).calendar?.google
  const read = Array.isArray(saved?.read) ? saved.read.filter(isChosen).slice(0, MAX_CALENDARS).map((c) => ({ id: c.id, name: String(c.name ?? "") })) : []
  if (read.length === 0) return { read: [{ id: MAIN, name: "" }], bookIn: MAIN }
  return { read, bookIn: read.find((c) => c.id === saved?.book_in)?.id ?? read[0].id }
}
export const pickedCalendars = (settings: Settings): boolean => Array.isArray(((settings ?? {}) as { calendar?: { google?: { read?: unknown } } }).calendar?.google?.read)

/** Just connected, with more than one calendar on the account, and the owner hasn't said which are the shop's. */
export const needsCalendarPick = (settings: Settings): boolean =>
  !pickedCalendars(settings) && ((settings ?? {}) as { calendar?: { google?: { choose?: unknown } } }).calendar?.google?.choose === true

/** Calendars Google adds by itself: public holidays, birthdays, week numbers. Never a shop's jobs. */
const BUILT_IN = /#(holiday|contacts|weather|weeknum)@|^addressbook#|holiday@group\.v\.calendar\.google\.com/i
export type CalendarOption = ChosenCalendar & { main: boolean; writable: boolean; picked: boolean }

/** What to show the owner: everything that could hold jobs, with their earlier choice or a sensible first one ticked. */
export function calendarOptions(calendars: readonly AurinkoCalendar[], settings: Settings): CalendarOption[] {
  const chosen = pickedCalendars(settings) ? new Set(readCalendars(settings).read.map((c) => c.id)) : null
  return calendars
    .filter((c) => c.primary || !BUILT_IN.test(c.id))
    .map((c) => {
      const id = c.primary ? MAIN : c.id
      return { id, name: c.name, main: c.primary, writable: c.writable, picked: chosen ? chosen.has(id) : c.primary || c.writable }
    })
    .sort((a, b) => Number(b.main) - Number(a.main) || a.name.localeCompare(b.name))
    .slice(0, 100)
}

const AT_ONCE = 6
/**
 * Everything on the shop's calendars in a window. One that can't be read fails the whole read: a missing bay would
 * look free. An entry that sits on several of them, like a job a technician was invited to, is counted once.
 */
export async function listShopEvents(accessToken: string, settings: Settings, range: { timeMin: string; timeMax: string }, options?: { signal?: AbortSignal }): Promise<AurinkoCalendarEvent[]> {
  const { read, bookIn } = readCalendars(settings)
  const main = read.some((c) => c.id === MAIN) ? MAIN : bookIn
  const out = new Map<string, AurinkoCalendarEvent>()
  for (let i = 0; i < read.length; i += AT_ONCE) {
    const lists = await Promise.all(read.slice(i, i + AT_ONCE).map((c) => listCalendarEvents(accessToken, c.id, range, options)))
    lists.forEach((events, n) => {
      const id = read[i + n].id
      events.forEach((event, k) => {
        const key = event.id ? `${event.id}|${event.start ?? event.allDay?.from ?? ""}` : `${id}|${k}`
        const side = id !== main
        const seen = out.get(key)
        if (!seen) out.set(key, side ? { ...event, side } : event)
        // Free for one person and busy for another is busy, and the main calendar's copy is the one that counts.
        else out.set(key, { ...seen, ...(seen.side && side ? {} : { side: false }), free: seen.free === true && event.free === true })
      })
    })
  }
  return [...out.values()]
}
