import "server-only"

import type { SupabaseClient } from "@supabase/supabase-js"

import type { CalendarFacts } from "@/components/gradia/playbook/calendar-panel"
import type { ShopHours } from "@/components/gradia/playbook/hours-form"
import type { NoticedItem } from "@/components/gradia/playbook/noticed"
import type { OfferLine } from "@/components/gradia/playbook/offers-panel"
import type { SuggestionKind } from "@/lib/calendar-learning"
import { connectionStatus, integrationAvailability } from "@/lib/data/connections"
import { LESSON_PREFIX } from "@/lib/lessons"
import { OFFER_COLUMNS, offerWorth, type ShopOffer } from "@/lib/offers"
import { menuConfirmed, missingBasics, opensOnHolidays, priceable, readBays, readDaysOff, usesOnlyGradia, type Basic } from "@/lib/playbook"
import { describePrice, durationSpread } from "@/lib/service-pricing"
import { formatDateKey, formatShortDate, shopDate, type DateKey } from "@/lib/shop-day"
import { readShopTimeZone } from "@/lib/shop-time-zone"
import { needsCalendarPick, pickedCalendars, readCalendars } from "@/lib/shop-calendars"
import { requireShop } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import type { QuoteLineItem, ServiceRow, ShopRow } from "@/lib/types/database"
import { formatWorkingHours, hasCustomWorkingHours, readWorkingHours, type WorkingHours } from "@/lib/working-hours"

const T = STRINGS.playbook
const WINNING_DAYS = 180
const MIN_ANSWERED = 5
export const PLAYBOOK_SHOP_COLUMNS = "id, name, timezone, settings, run_mode, is_demo, aurinko_account_id, aurinko_access_token_enc"
type PlaybookShop = Pick<ShopRow, "id" | "name" | "timezone" | "settings" | "run_mode" | "is_demo" | "aurinko_account_id" | "aurinko_access_token_enc">
type SuggestionRow = { id: string; kind: SuggestionKind; key: string; value: Record<string, unknown>; source: "calendar" | "leads"; seen: number }

export type Winning = { service: string; won: number; of: number }[]
export type PlaybookView = {
  missing: Basic[]
  noticed: NoticedItem[]
  calendar: CalendarFacts
  hours: ShopHours
  services: { id: string; name: string; price: string; time: string; ready: boolean }[]
  menuConfirmed: boolean
  offers: OfferLine[]
  winning: Winning | null
  rules: string[]
  weekly: boolean
  today: DateKey
}

const hoursText = (minutes: number): string => (minutes < 60 ? `${minutes} minutes` : `${Math.round((minutes / 60) * 4) / 4} ${minutes === 60 ? "hour" : "hours"}`)
/** Never set means a guess to check. Weekdays only: opening a closed day is the worse mistake. */
const toCheck = (settings: ShopRow["settings"]): WorkingHours => (hasCustomWorkingHours(settings) ? readWorkingHours(settings) : { ...readWorkingHours(settings), sat: null, sun: null })
const spanText = (s: ServiceRow): string => {
  const spread = durationSpread(s)
  return spread && spread.low !== spread.high ? `${hoursText(spread.low)} to ${hoursText(spread.high)}` : hoursText(spread?.low ?? s.duration_minutes)
}
const dates = (from: string, to: string): string => {
  const short = (k: string) => formatDateKey(k, { month: "short", day: "numeric" })
  return from === to ? `on ${short(from)}` : `${short(from)} to ${short(to)}`
}

/** A suggestion as one plain question. Null for one this version can't word, so it is never shown half-made. */
export function askAs(row: Pick<SuggestionRow, "kind" | "value" | "source">): string | null {
  const { value: v, kind } = row
  const name = typeof v.name === "string" ? v.name : ""
  switch (kind) {
    case "hours": return v.hours ? T.noticed.hours(formatWorkingHours(readWorkingHours({ calendar: { working_hours: v.hours } } as never))) : null
    case "bays": return Number(v.bays) > 1 ? T.noticed.bays(Number(v.bays)) : null
    case "days_off": return typeof v.from === "string" && typeof v.to === "string" ? T.noticed.daysOff(dates(v.from, v.to)) : null
    case "service_length": return name ? T.noticed.length(name, hoursText(Number(v.minutes)), hoursText(Number(v.was))) : null
    case "service_price": return name ? T.noticed.price(name) : null
    case "new_service": return name ? (row.source === "leads" ? T.noticed.asked(name) : T.noticed.newWork(name.toLowerCase())) : null
    default: return null
  }
}

/** Quotes customers answered, by service. Counted from the quotes themselves; too few to mean anything shows nothing. */
export function winningFrom(quotes: { status: string; line_items: QuoteLineItem[] | null }[]): Winning {
  const by = new Map<string, { won: number; of: number }>()
  const answered = quotes.filter((q) => ["accepted", "booked", "declined"].includes(q.status))
  if (answered.length < MIN_ANSWERED) return []
  for (const q of answered) {
    const name = q.line_items?.[0]?.name
    if (!name) continue
    const row = by.get(name) ?? { won: 0, of: 0 }
    by.set(name, { won: row.won + (q.status === "declined" ? 0 : 1), of: row.of + 1 })
  }
  return [...by].map(([service, r]) => ({ service, ...r })).sort((a, b) => b.won / b.of - a.won / a.of || b.of - a.of).slice(0, 6)
}

export async function loadPlaybookShop(): Promise<PlaybookShop | null> {
  const shop = await requireShop()
  const db = await createClient()
  const { data, error } = await db.from("shops").select(PLAYBOOK_SHOP_COLUMNS).eq("id", shop.id).maybeSingle()
  return error ? null : (data as unknown as PlaybookShop | null)
}

/** Which basics are still open, for the pill in the header. Null when it can't be read: then nothing is claimed. */
export async function loadMissingBasics(shopId: string): Promise<Basic[] | null> {
  const db = await createClient()
  const [shop, services] = await Promise.all([
    db.from("shops").select(PLAYBOOK_SHOP_COLUMNS).eq("id", shopId).maybeSingle(),
    db.from("services").select("price_cents, duration_minutes, base_price_by_size, active").eq("shop_id", shopId).eq("active", true).limit(200),
  ])
  return shop.error || services.error || !shop.data ? null : missingBasics(shop.data as unknown as PlaybookShop, (services.data as ServiceRow[] | null) ?? [])
}

/** Setup's hours step: what is saved, with whatever the calendar showed filled in on top. Nothing is saved until they say so. */
export async function loadLearnedHours(db: SupabaseClient, shop: Pick<ShopRow, "id" | "settings">, zone: string): Promise<{ hours: ShopHours; hoursLearned: number; lastRead: string | null }> {
  const [ideas, learning] = await Promise.all([
    db.from("shop_suggestions").select("kind, value, seen").eq("shop_id", shop.id).eq("source", "calendar").eq("status", "open").in("kind", ["hours", "bays", "days_off"]),
    db.from("shop_learning").select("learned_at").eq("shop_id", shop.id).maybeSingle(),
  ])
  const hours: ShopHours = { hours: toCheck(shop.settings), openHolidays: opensOnHolidays(shop.settings), bays: readBays(shop.settings), daysOff: readDaysOff(shop.settings) }
  let hoursLearned = 0
  for (const { kind, value: v, seen } of (ideas.data as Pick<SuggestionRow, "kind" | "value" | "seen">[] | null) ?? []) {
    const read = { calendar: { working_hours: v.hours, bays: v.bays, days_off: [v] } } as unknown as ShopRow["settings"]
    if (kind === "hours" && v.hours) hours.hours = readWorkingHours(read)
    else if (kind === "bays") hours.bays = readBays(read)
    else if (kind === "days_off") hours.daysOff = [...hours.daysOff, ...readDaysOff(read)]
    // One day off isn't a pattern, so it doesn't count as having learned their hours.
    if (kind !== "days_off") hoursLearned = Math.max(hoursLearned, seen)
  }
  const at = (learning.data as { learned_at: string | null } | null)?.learned_at
  return { hours, hoursLearned, lastRead: at ? formatShortDate(at, zone) : null }
}

export async function loadPlaybook(now: Date = new Date()): Promise<PlaybookView | null> {
  const shop = await loadPlaybookShop()
  if (!shop) return null
  const db = await createClient()
  const zone = readShopTimeZone(shop).zone
  const today = shopDate(now, zone)
  const [services, ideas, learning, offers, quotes, rules] = await Promise.all([
    db.from("services").select("*").eq("shop_id", shop.id).eq("active", true).order("name").limit(200),
    db.from("shop_suggestions").select("id, kind, key, value, source, seen").eq("shop_id", shop.id).eq("status", "open").order("created_at").limit(20),
    db.from("shop_learning").select("learned_at").eq("shop_id", shop.id).maybeSingle(),
    db.from("shop_offers").select(OFFER_COLUMNS).eq("shop_id", shop.id).gte("ends_on", today).order("ends_on").limit(50),
    db.from("quotes").select("status, line_items").eq("shop_id", shop.id).in("status", ["accepted", "booked", "declined"]).gte("created_at", new Date(now.getTime() - WINNING_DAYS * 86_400_000).toISOString()).order("created_at", { ascending: false }).limit(500),
    db.from("published_shop_knowledge").select("source_name, content").eq("shop_id", shop.id).like("source_name", `${LESSON_PREFIX}%`).limit(20),
  ])
  if (services.error) return null
  const menu = (services.data as ServiceRow[] | null) ?? []
  const names = new Map(menu.map((s) => [s.id, s.name]))
  const learnedAt = (learning.data as { learned_at: string | null } | null)?.learned_at ?? null
  return {
    missing: missingBasics(shop, menu),
    noticed: ((ideas.data as SuggestionRow[] | null) ?? []).flatMap((row) => {
      // A price asked for a service that has since gone, or been given one, answers itself.
      const service = row.kind.startsWith("service_") ? menu.find((s) => s.id === row.key) : null
      if (service === undefined || (row.kind === "service_price" && service && priceable({ ...service, duration_minutes: 60 }))) return []
      const question = askAs(row)
      return question ? [{ id: row.id, kind: row.kind, question, from: row.source === "calendar" ? T.from.calendar(row.seen) : T.from.leads(row.seen), minutes: row.kind === "new_service" && Number(row.value.minutes) > 0 ? Number(row.value.minutes) : null }] : []
    }),
    calendar: { connected: connectionStatus(shop).calendar.connected, available: integrationAvailability().calendar, onlyGradia: usesOnlyGradia(shop.settings), demo: shop.is_demo === true, choose: needsCalendarPick(shop.settings), names: pickedCalendars(shop.settings) ? readCalendars(shop.settings).read.map((c) => c.name) : [], lastRead: learnedAt ? formatShortDate(learnedAt, zone) : null },
    hours: { hours: toCheck(shop.settings), openHolidays: opensOnHolidays(shop.settings), bays: readBays(shop.settings), daysOff: readDaysOff(shop.settings).filter((d) => d.to >= today) },
    services: menu.map((s) => ({ id: s.id, name: s.name, price: describePrice(s), time: spanText(s), ready: priceable(s) })),
    menuConfirmed: menuConfirmed(shop.settings),
    offers: ((offers.data as ShopOffer[] | null) ?? []).map((o) => ({
      id: o.id, title: o.title,
      detail: [T.offers.through(offerWorth(o), o.service_id ? (names.get(o.service_id) ?? "one service") : "everything", formatDateKey(o.ends_on, { month: "short", day: "numeric" })), o.starts_on > today ? T.offers.upcoming(formatDateKey(o.starts_on, { month: "short", day: "numeric" })) : null].filter(Boolean).join(". "),
    })),
    winning: quotes.error ? null : winningFrom((quotes.data as { status: string; line_items: QuoteLineItem[] | null }[] | null) ?? []),
    rules: ((rules.data as { source_name: string; content: string }[] | null) ?? []).map((r) => r.content),
    weekly: (((shop.settings ?? {}) as Record<string, Record<string, unknown>>).playbook ?? {}).weekly_note_off !== true,
    today,
  }
}
