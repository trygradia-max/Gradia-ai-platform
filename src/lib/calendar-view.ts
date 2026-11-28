/**
 * Calendar view math — pure and client-safe (no server imports).
 *
 * The URL carries local calendar days ("YYYY-MM-DD"), never instants, so the
 * server never has to know the viewer's timezone. The server reads a UTC
 * window wide enough to contain those days in every UTC offset (−12h … +14h)
 * and the browser files each job under its own local day. Before this, the
 * week window was cut in the server's zone (UTC on hosted servers) while the
 * grid was drawn in the browser's, so US owners saw a Sunday-first week and
 * Sunday-morning jobs fell between two weeks.
 *
 * Rendering stays browser-local, as it was. `shops.timezone` defaults to
 * America/New_York and owners cannot set it yet, so it is not a safe display
 * zone for the calendar.
 */

export type CalendarView = "week" | "day"

/** A local calendar day, "YYYY-MM-DD". */
export type DayKey = string

const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DAY_MS = 86_400_000
/** Furthest UTC offsets in use: UTC+14 (Line Islands) and UTC−12. */
const MAX_AHEAD_MS = 14 * 3_600_000
const MAX_BEHIND_MS = 12 * 3_600_000

const pad2 = (n: number) => String(n).padStart(2, "0")

function toUtcMs(key: DayKey): number {
  const [y, m, d] = key.split("-").map(Number)
  return Date.UTC(y, m - 1, d)
}

function fromUtcMs(ms: number): DayKey {
  return new Date(ms).toISOString().slice(0, 10)
}

/** A real calendar day between 2000 and 2100, or null. */
export function parseDayKey(value: unknown): DayKey | null {
  if (typeof value !== "string") return null
  const m = DAY_KEY_RE.exec(value)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (y < 2000 || y > 2100) return null
  const back = new Date(Date.UTC(y, mo - 1, d))
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null
  return value
}

/** Calendar-day arithmetic (UTC math, so no daylight-saving drift). */
export function addDays(key: DayKey, days: number): DayKey {
  return fromUtcMs(toUtcMs(key) + days * DAY_MS)
}

/** 0 = Monday … 6 = Sunday. Weeks start on Monday, as before. */
export function weekdayIndex(key: DayKey): number {
  return (new Date(toUtcMs(key)).getUTCDay() + 6) % 7
}

export function startOfWeekKey(key: DayKey): DayKey {
  return addDays(key, -weekdayIndex(key))
}

/** The local days a view shows: Monday–Sunday, or the one day. */
export function rangeDays(view: CalendarView, anchor: DayKey): DayKey[] {
  if (view === "day") return [anchor]
  const monday = startOfWeekKey(anchor)
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i))
}

/** Previous/next keeps the weekday: a week moves 7 days, a day moves 1. */
export function shiftAnchor(
  view: CalendarView,
  anchor: DayKey,
  direction: -1 | 1
): DayKey {
  return addDays(anchor, (view === "day" ? 1 : 7) * direction)
}

export function calendarHref(view: CalendarView, anchor: DayKey): string {
  return `/calendar?view=${view}&date=${anchor}`
}

export type CalendarSearchParams = {
  view?: string | string[]
  date?: string | string[]
  /** Legacy `?week=YYYY-MM-DD` links keep working. */
  week?: string | string[]
}

export type ResolvedCalendarParams = {
  view: CalendarView
  anchor: DayKey
  /** False when the URL named no valid day and `fallbackToday` was used —
   *  the browser may then correct it to its own local today. */
  explicit: boolean
}

export function resolveCalendarParams(
  params: CalendarSearchParams,
  fallbackToday: DayKey
): ResolvedCalendarParams {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
  const view: CalendarView = first(params.view) === "day" ? "day" : "week"
  const requested = parseDayKey(first(params.date)) ?? parseDayKey(first(params.week))
  return {
    view,
    anchor: requested ?? fallbackToday,
    explicit: requested !== null,
  }
}

/**
 * UTC window [from, to) holding every instant of these local days in any
 * zone: a day's local midnight is at most 14h before its UTC midnight
 * (UTC+14) and at most 12h after it (UTC−12).
 */
export function queryWindowFor(days: DayKey[]): { fromIso: string; toIso: string } {
  const first = toUtcMs(days[0])
  const end = toUtcMs(days[days.length - 1]) + DAY_MS
  return {
    fromIso: new Date(first - MAX_AHEAD_MS).toISOString(),
    toIso: new Date(end + MAX_BEHIND_MS).toISOString(),
  }
}

// ---------------------------------------------------------------------------
// Browser-local helpers (the zone the grid is drawn in)
// ---------------------------------------------------------------------------

export function localDayKey(date: Date): DayKey {
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** Local midnight of the day (for weekday/label formatting). */
export function localDateFromKey(key: DayKey): Date {
  const [y, m, d] = key.split("-").map(Number)
  return new Date(y, m - 1, d)
}

export function localMinutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes()
}

/** The instant of a local wall time on a local day. */
export function localInstant(key: DayKey, minutesOfDay: number): Date {
  const [y, m, d] = key.split("-").map(Number)
  return new Date(y, m - 1, d, Math.floor(minutesOfDay / 60), minutesOfDay % 60, 0, 0)
}

/** "HH:MM" for a time input, from minutes since midnight. */
export function timeInputValue(minutesOfDay: number): string {
  return `${pad2(Math.floor(minutesOfDay / 60))}:${pad2(minutesOfDay % 60)}`
}

/** Minutes since midnight from a time input's "HH:MM", or null. */
export function parseTimeInput(value: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

// ---------------------------------------------------------------------------
// Grid layout
// ---------------------------------------------------------------------------

export type Span = { id: string; start: number; end: number }
export type LanePlacement = { lane: number; lanes: number }

/**
 * Side-by-side lanes for overlapping items. Items that overlap, directly or
 * through a chain, form one cluster; each item takes the first free lane and
 * every item in the cluster shares the cluster's lane count. Touching edges
 * (one ends as the next starts) do not overlap.
 */
export function layoutLanes(items: Span[]): Map<string, LanePlacement> {
  const sorted = [...items].sort(
    (a, b) => a.start - b.start || b.end - a.end || a.id.localeCompare(b.id)
  )
  const out = new Map<string, LanePlacement>()
  let cluster: { id: string; lane: number }[] = []
  let laneEnds: number[] = []
  let clusterEnd = Number.NEGATIVE_INFINITY

  const flush = () => {
    for (const c of cluster) out.set(c.id, { lane: c.lane, lanes: laneEnds.length })
    cluster = []
    laneEnds = []
    clusterEnd = Number.NEGATIVE_INFINITY
  }

  for (const item of sorted) {
    const end = Math.max(item.end, item.start + 1)
    if (cluster.length > 0 && item.start >= clusterEnd) flush()
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= item.start)
    if (lane === -1) {
      lane = laneEnds.length
      laneEnds.push(end)
    } else {
      laneEnds[lane] = end
    }
    cluster.push({ id: item.id, lane })
    clusterEnd = Math.max(clusterEnd, end)
  }
  if (cluster.length > 0) flush()
  return out
}

/**
 * The hours the time grid draws: 7 AM – 7 PM by default, widened to every
 * open day's working hours and every job, so nothing is drawn at a false
 * time or hangs off the grid. Minutes are local minutes since midnight;
 * a job running past midnight extends the grid to 24:00.
 */
export function gridHourRange(
  spans: { start: number; end: number }[],
  openHours: { open: number; close: number }[],
  defaults: { startHour: number; endHour: number } = { startHour: 7, endHour: 19 }
): { startHour: number; endHour: number } {
  let startMin = defaults.startHour * 60
  let endMin = defaults.endHour * 60
  for (const o of openHours) {
    startMin = Math.min(startMin, o.open)
    endMin = Math.max(endMin, o.close)
  }
  for (const s of spans) {
    startMin = Math.min(startMin, s.start)
    endMin = Math.max(endMin, s.end)
  }
  const startHour = Math.min(Math.max(Math.floor(startMin / 60), 0), 23)
  const endHour = Math.min(Math.max(Math.ceil(endMin / 60), startHour + 1), 24)
  return { startHour, endHour }
}
