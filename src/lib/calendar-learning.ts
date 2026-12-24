/**
 * What a shop's own calendar says about how it works: hours, how long jobs take, how many cars at once, days off.
 * Pure counting, no model. Titles are read and thrown away; only the sums below are ever kept.
 */
import { readsClosed } from "@/lib/calendar-span"
import { isFull, readBays, readDaysOff, type DayOff } from "@/lib/playbook"
import { minutesIntoDay, shopDate, weekdayOfKey } from "@/lib/shop-day"
import type { ServiceRow, ShopRow } from "@/lib/types/database"
import { hasCustomWorkingHours, readWorkingHours, WEEKDAYS, type WorkingHours } from "@/lib/working-hours"

const MIN = 60_000
const DAY = 86_400_000
export const HOURS_WINDOW_DAYS = 182
export const LENGTH_WINDOW_DAYS = 365
/** Below this a pattern is a coincidence. */
const MIN_ENTRIES = 20
const MIN_WEEKS = 4
const MIN_JOBS = 5

export type CalendarEntry = { startMs: number; endMs: number; title: string; allDay: { from: string; to: string } | null; /** On one bay's or person's calendar, not the shop's main one. */ side?: boolean }
type LearnService = Pick<ServiceRow, "id" | "name" | "duration_minutes"> & Partial<Pick<ServiceRow, "duration_by_size">>

export type Learned = {
  entries: number
  hours: WorkingHours | null
  bays: number | null
  lengths: { serviceId: string; name: string; minutes: number; jobs: number }[]
  newWork: { name: string; minutes: number; jobs: number }[]
  daysOff: DayOff[]
}

/** Things on a calendar that aren't jobs. */
const PERSONAL = /\b(dentist|doctor|dr\.?|appointment with|lunch|dinner|breakfast|gym|birthday|bday|church|school|soccer|practice|game|haircut|flight|hotel|meeting|call with|zoom|interview|pick ?up kids|wedding|party)\b/i
/** Work this trade sells, and the words people write for it. First match wins, so the most specific comes first. */
const TRADE: readonly [string, RegExp][] = [
  ["Paint protection film", /\b(ppf|paint protection|clear bra|xpel)\b/i],
  ["Window tint", /\btint(ing|s)?\b/i],
  ["Ceramic coating", /\b(ceramic|coating|coat)\b/i],
  ["Paint correction", /\b(correction|polish(ing)?|buff(ing)?)\b/i],
  ["Vinyl wrap", /\bwraps?\b/i],
  ["Headlight restoration", /\bheadlights?\b/i],
  ["Interior detail", /\binterior\b/i],
  ["Full detail", /\b(full detail|detail(ing)?)\b/i],
  ["Wash", /\bwash\b/i],
]

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const percentile = (xs: number[], p: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]
const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`
const words = (s: string): string[] => (s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !["the", "and", "for", "year", "package", "service", "with"].includes(w))

/** The one menu service a title names, or null when none or two fit equally well. */
export function serviceInTitle(services: readonly LearnService[], title: string): LearnService | null {
  const said = new Set(words(title))
  const scored = services
    .map((service) => {
      const name = [...new Set(words(service.name))]
      const hits = name.filter((w) => said.has(w)).length
      return { service, hits, share: name.length ? hits / name.length : 0 }
    })
    .filter((s) => s.share >= 0.5)
    .sort((a, b) => b.hits - a.hits || b.share - a.share)
  if (scored.length === 0 || (scored[1] && scored[1].hits === scored[0].hits && scored[1].share === scored[0].share)) return null
  return scored[0].service
}

export function learnFromCalendar(entries: readonly CalendarEntry[], input: { zone: string; now: Date; services: readonly LearnService[] }): Learned {
  const { zone, now, services } = input
  const nowMs = now.getTime()
  const jobs = entries.filter((e) => !e.allDay && e.startMs <= nowMs && e.startMs > nowMs - LENGTH_WINDOW_DAYS * DAY && e.endMs - e.startMs >= 15 * MIN && e.endMs - e.startMs <= 14 * 60 * MIN && !PERSONAL.test(e.title) && !readsClosed(e.title))
  const recent = jobs.filter((e) => e.startMs > nowMs - HOURS_WINDOW_DAYS * DAY)

  // By day: when the first job started, when the last one ended, and the most at once.
  const days = new Map<string, CalendarEntry[]>()
  for (const job of recent) {
    const key = shopDate(new Date(job.startMs), zone)
    days.set(key, [...(days.get(key) ?? []), job])
  }
  const weeks = new Set([...days.keys()].map((key) => Math.floor(Date.parse(`${key}T00:00:00Z`) / (7 * DAY))))
  const enough = recent.length >= MIN_ENTRIES && weeks.size >= MIN_WEEKS

  let hours: WorkingHours | null = null
  let bays: number | null = null
  if (enough) {
    hours = {} as WorkingHours
    for (const [i, day] of WEEKDAYS.entries()) {
      const worked = [...days].filter(([key]) => weekdayOfKey(key) === (i + 1) % 7).map(([, list]) => list)
      if (worked.length < Math.max(2, weeks.size * 0.2)) {
        hours[day] = null
        continue
      }
      const opens = percentile(worked.map((list) => Math.min(...list.map((e) => minutesIntoDay(new Date(e.startMs), zone)))), 0.1)
      const closes = percentile(worked.map((list) => Math.max(...list.map((e) => Math.min(1439, minutesIntoDay(new Date(e.startMs), zone) + (e.endMs - e.startMs) / MIN)))), 0.9)
      const open = Math.max(5 * 60, Math.floor(opens / 30) * 30)
      const close = Math.min(22 * 60, Math.max(open + 60, Math.ceil(closes / 30) * 30))
      hours[day] = { open: clock(open), close: clock(close) }
    }
    if (WEEKDAYS.every((d) => hours![d] === null)) hours = null

    // Two bays means it happens regularly, not that one job once ran late.
    for (let n = 2; n <= 10; n += 1) {
      const busy = [...days.values()].filter((list) => list.some((e) => isFull(list, e.startMs, e.endMs, n)))
      if (busy.length < Math.max(3, days.size * 0.2)) break
      bays = n
    }
  }

  const byService = new Map<string, { service: LearnService; minutes: number[] }>()
  const byTrade = new Map<string, number[]>()
  for (const job of jobs) {
    const minutes = (job.endMs - job.startMs) / MIN
    const service = serviceInTitle(services, job.title)
    if (service) {
      const seen = byService.get(service.id) ?? { service, minutes: [] }
      seen.minutes.push(minutes)
      byService.set(service.id, seen)
      continue
    }
    const trade = TRADE.find(([, said]) => said.test(job.title))
    // On the menu under another name already: leave it alone.
    if (trade && !services.some((s) => trade[1].test(s.name))) byTrade.set(trade[0], [...(byTrade.get(trade[0]) ?? []), minutes])
  }
  const quarter = (m: number) => Math.max(15, Math.round(m / 15) * 15)

  return {
    entries: jobs.length,
    hours,
    bays,
    lengths: [...byService.values()].filter((s) => s.minutes.length >= MIN_JOBS).map((s) => ({ serviceId: s.service.id, name: s.service.name, minutes: quarter(median(s.minutes)), jobs: s.minutes.length })),
    newWork: [...byTrade].filter(([, m]) => m.length >= MIN_JOBS).map(([name, m]) => ({ name, minutes: quarter(median(m)), jobs: m.length })),
    daysOff: entries
      .filter((e) => e.allDay && !e.side && readsClosed(e.title) && e.allDay.to >= shopDate(now, zone))
      .map((e) => ({ from: e.allDay!.from, to: e.allDay!.to, label: "Closed" }))
      .slice(0, 10),
  }
}

// ---------- What is worth asking the owner about ----------

export type SuggestionKind = "hours" | "bays" | "days_off" | "service_length" | "service_price" | "new_service"
export type Suggestion = { kind: SuggestionKind; key: string; value: Record<string, unknown>; seen: number }

const sameHours = (a: WorkingHours, b: WorkingHours): boolean =>
  WEEKDAYS.every((d) => (a[d] === null) === (b[d] === null) && (a[d] === null || (["open", "close"] as const).every((k) => Math.abs(Number(a[d]![k].slice(0, 2)) * 60 + Number(a[d]![k].slice(3)) - Number(b[d]![k].slice(0, 2)) * 60 - Number(b[d]![k].slice(3))) <= 30)))

/** Only what differs from the Playbook, and by enough to matter. */
export function suggestionsFrom(learned: Learned, shop: { settings: ShopRow["settings"] | null }, services: readonly LearnService[]): Suggestion[] {
  const out: Suggestion[] = []
  const { settings } = shop
  if (learned.hours && (!hasCustomWorkingHours(settings) || !sameHours(learned.hours, readWorkingHours(settings)))) out.push({ kind: "hours", key: "week", value: { hours: learned.hours }, seen: learned.entries })
  if (learned.bays && learned.bays > readBays(settings)) out.push({ kind: "bays", key: "bays", value: { bays: learned.bays }, seen: learned.entries })
  const off = readDaysOff(settings)
  for (const d of learned.daysOff) if (!off.some((o) => o.from <= d.from && o.to >= d.to)) out.push({ kind: "days_off", key: `${d.from}_${d.to}`, value: d, seen: 1 })
  for (const l of learned.lengths) {
    const service = services.find((s) => s.id === l.serviceId)
    // Timed by vehicle size already: one number from the calendar would be less true, not more.
    if (Object.keys(service?.duration_by_size ?? {}).length > 0) continue
    const now = service?.duration_minutes == null ? 0 : service.duration_minutes
    if (Math.abs(l.minutes - now) >= Math.max(30, now * 0.2)) out.push({ kind: "service_length", key: l.serviceId, value: { name: l.name, minutes: l.minutes, was: now }, seen: l.jobs })
  }
  for (const n of learned.newWork) out.push({ kind: "new_service", key: n.name.toLowerCase(), value: { name: n.name, minutes: n.minutes }, seen: n.jobs })
  return out
}
