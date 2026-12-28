"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import { getAccessTokenForShop, listCalendars } from "@/lib/aurinko"
import { recordUsage } from "@/lib/credits"
import { FEATURES } from "@/lib/features"
import { MAX_ROWS, type MenuRow } from "@/lib/menu-text"
import { readMenu } from "@/lib/provider-boundary/menu-reader"
import { MAX_BAYS, MAX_DAYS_OFF, readDaysOff } from "@/lib/playbook"
import { learnShop, LEARN_COLUMNS, type LearnResult, type LearnShop } from "@/lib/playbook-learn"
import { platformStopped } from "@/lib/platform-limits"
import { checkRateLimit } from "@/lib/rate-limit"
import { buildServicePatches } from "@/lib/service-menu"
import { requireShop, requireUser } from "@/lib/shop"
import { calendarOptions, MAIN, MAX_CALENDARS, needsCalendarPick, readCalendars, type CalendarOption } from "@/lib/shop-calendars"
import { inGroup, updateShopSettings } from "@/lib/shop-settings"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import { createServiceClient } from "@/lib/supabase/service"
import type { ServiceRow } from "@/lib/types/database"
import { markVoiceStale } from "@/lib/voice-provider"
import { websiteOrigin } from "@/lib/website-origin"
import { parseTimeMinutes, readWorkingHours, WEEKDAYS, type WorkingHours } from "@/lib/working-hours"

const T = STRINGS.playbook
export type Done = { ok: true } | { ok: false; error: string }
const failed = (error: string = T.failed): { ok: false; error: string } => ({ ok: false, error })

/** The signed-in owner's active shop. Nothing in this file takes a shop from the page. */
async function mine() {
  await requireUser()
  const shop = await requireShop()
  return { shopId: shop.id, db: await createClient() }
}
function refresh() {
  for (const path of ["/playbook", "/settings", "/dashboard", "/calendar", "/onboarding", "/setup"]) revalidatePath(path)
}
/** The owner just set these by hand, so there is nothing left to ask about them. */
const settled = (shopId: string, kinds: string[]) => createServiceClient().from("shop_suggestions").delete().eq("shop_id", shopId).eq("status", "open").in("kind", kinds)
const stamp = () => new Date().toISOString()

// ---------- Services and prices ----------

const dollars = z.number().positive().max(100_000)
const rowSchema = z.object({
  name: z.string().trim().min(2).max(80),
  priceDollars: dollars,
  bySize: z.object({ sedan: dollars, coupe: dollars, truck_suv: dollars, xl_van: dollars }).partial(),
  minutes: z.number().int().min(10).max(2_880),
})
export type ReadyRow = z.infer<typeof rowSchema>

/** Saves the rows the owner just checked, and marks the menu as theirs. A service already on the menu is updated. */
export async function saveMenu(input: ReadyRow[]): Promise<Done> {
  const rows = z.array(rowSchema).min(1).max(MAX_ROWS).safeParse(input)
  if (!rows.success) return failed(T.menu.incomplete)
  const { shopId, db } = await mine()
  const { data, error } = await db.from("services").select("id, name").eq("shop_id", shopId)
  if (error) return failed()
  const have = new Map(((data as Pick<ServiceRow, "id" | "name">[] | null) ?? []).map((s) => [s.name.trim().toLowerCase(), s.id]))
  for (const row of rows.data) {
    const { core, extended } = buildServicePatches({ name: row.name, priceDollars: row.priceDollars, durationMinutes: row.minutes, priceBySizeDollars: row.bySize })
    const id = have.get(row.name.toLowerCase())
    // Only what was on the screen: a description or a size-by-size time set earlier is kept.
    const fields = { name: core.name, price_cents: core.price_cents, duration_minutes: core.duration_minutes, base_price_by_size: extended.base_price_by_size, active: true }
    const saved = id ? await db.from("services").update(fields).eq("id", id).eq("shop_id", shopId) : await db.from("services").insert({ shop_id: shopId, ...fields })
    if (saved.error) return failed()
  }
  if (!(await updateShopSettings(db, shopId, inGroup("playbook", { menu_confirmed_at: stamp() })))) return failed()
  await markVoiceStale(db, shopId)
  refresh()
  return { ok: true }
}

/** The menu that is already there is right. */
export async function confirmMenu(): Promise<Done> {
  const { shopId, db } = await mine()
  if (!(await updateShopSettings(db, shopId, inGroup("playbook", { menu_confirmed_at: stamp() })))) return failed()
  refresh()
  return { ok: true }
}

const photoSchema = z.object({ kind: z.literal("photo"), mediaType: z.enum(["image/jpeg", "image/png", "image/webp"]), data: z.string().min(100).max(950_000).regex(/^[A-Za-z0-9+/=]+$/) })
const sourceSchema = z.union([photoSchema, z.object({ kind: z.literal("website"), url: z.string().max(300) })])

/** A draft from the shop's website or a photo. Setup is on Gradia: it uses no credits, but only a few tries a day. */
export async function readMenuFrom(input: unknown): Promise<{ ok: true; rows: MenuRow[] } | { ok: false; error: string }> {
  if (!FEATURES.menuReader) return failed(T.menu.readerOff)
  const parsed = sourceSchema.safeParse(input)
  if (!parsed.success) return failed(T.menu.unreadable)
  const url = parsed.data.kind === "website" ? websiteOrigin(parsed.data.url) : null
  if (parsed.data.kind === "website" && !url) return failed(STRINGS.pages.onboarding.leads.badAddress)
  const { shopId } = await mine()
  if (!(await checkRateLimit(shopId, "menu_reader")).allowed || (await platformStopped())) return failed(T.menu.tooMany)
  try {
    const { rows, costCents } = await readMenu(parsed.data.kind === "website" ? { kind: "website", url: url! } : parsed.data)
    await recordUsage(createServiceClient(), shopId, "agentic_plan", { quantity: 1, credits: 0, wholesaleCost: costCents, retailCost: 0 })
    return rows.length > 0 ? { ok: true, rows } : failed(T.menu.unreadable)
  } catch (err) {
    console.error("[playbook] menu read failed:", err instanceof Error ? err.name : "unknown")
    return failed(T.menu.unreadable)
  }
}

// ---------- Hours, days off, bays, calendar ----------

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const hoursSchema = z.object({
  hours: z.record(z.enum(WEEKDAYS), z.object({ open: z.string(), close: z.string() }).nullable()),
  openHolidays: z.boolean(),
  bays: z.number().int().min(1).max(MAX_BAYS),
  daysOff: z.array(z.object({ from: day, to: day, label: z.string().trim().max(60) }).refine((d) => d.to >= d.from)).max(MAX_DAYS_OFF),
})

/** When the shop is open and how many cars it takes at once. Saving it is the owner saying it's right. */
export async function saveShopHours(input: z.input<typeof hoursSchema>): Promise<Done> {
  const parsed = hoursSchema.safeParse(input)
  if (!parsed.success) return failed(T.hours.invalid)
  const hours = parsed.data.hours as WorkingHours
  for (const d of WEEKDAYS) {
    const h = hours[d]
    if (h && !((parseTimeMinutes(h.close) ?? -1) > (parseTimeMinutes(h.open) ?? 9_999))) return failed(T.hours.invalid)
  }
  if (WEEKDAYS.every((d) => !hours[d])) return failed(T.hours.neverOpen)
  const { shopId, db } = await mine()
  const { openHolidays, bays, daysOff } = parsed.data
  const saved = await updateShopSettings(db, shopId, (s) => inGroup("playbook", { hours_confirmed_at: stamp() })(inGroup("calendar", { working_hours: hours, open_holidays: openHolidays, bays, days_off: daysOff })(s)))
  if (!saved) return failed()
  await settled(shopId, ["hours", "bays", "days_off"])
  await markVoiceStale(db, shopId)
  refresh()
  return { ok: true }
}

/** "I don't use another calendar": then Gradia's is the whole picture. */
export async function setOnlyGradia(only: boolean): Promise<Done> {
  const { shopId, db } = await mine()
  if (!(await updateShopSettings(db, shopId, inGroup("calendar", { only_gradia: only === true })))) return failed()
  refresh()
  return { ok: true }
}

/** Every calendar on the connected account that could hold jobs, or null when it can't be read. */
async function myOptions(db: Awaited<ReturnType<typeof createClient>>, shop: LearnShop): Promise<CalendarOption[] | null> {
  try {
    const token = await getAccessTokenForShop(db, shop)
    return token ? calendarOptions(await listCalendars(token, { signal: AbortSignal.timeout(12_000) }), shop.settings) : null
  } catch (err) {
    // The provider's message can echo account details: log the kind only.
    console.warn(`[playbook] calendar list failed (${err instanceof Error ? err.name : "unknown"})`)
    return null
  }
}

export type MyCalendars = { ok: true; options: CalendarOption[]; bookIn: string } | { ok: false; error: string }
export async function loadMyCalendars(): Promise<MyCalendars> {
  const { shopId, db } = await mine()
  const { data } = await db.from("shops").select(LEARN_COLUMNS).eq("id", shopId).maybeSingle()
  const shop = data as unknown as LearnShop | null
  const options = shop ? await myOptions(db, shop) : null
  return shop && options ? { ok: true, options, bookIn: readCalendars(shop.settings).bookIn } : failed(T.calendar.listUnreadable)
}

const pickSchema = z.object({ ids: z.array(z.string().min(1).max(300)).min(1).max(MAX_CALENDARS), bookIn: z.string().min(1).max(300) }).refine((p) => p.ids.includes(p.bookIn))

/** Which calendars are the shop's, and which one Gradia books on. Checked against the account, not taken from the page. */
export async function pickMyCalendars(input: z.input<typeof pickSchema>): Promise<Done> {
  const parsed = pickSchema.safeParse(input)
  if (!parsed.success) return failed(T.calendar.pickOne)
  const mineNow = await loadMyCalendars()
  if (!mineNow.ok) return mineNow
  const read = mineNow.options.filter((o) => parsed.data.ids.includes(o.id))
  if (read.length !== new Set(parsed.data.ids).size || !read.some((o) => o.id === parsed.data.bookIn && o.writable)) return failed(T.calendar.pickOne)
  const { shopId, db } = await mine()
  if (!(await updateShopSettings(db, shopId, inGroup("calendar", { google: { read: read.map(({ id, name }) => ({ id, name })), book_in: parsed.data.bookIn } })))) return failed()
  refresh()
  return { ok: true }
}

/** Reads the connected calendar now. Used right after connecting, and by "Read it again". */
export async function learnFromMyCalendar(): Promise<LearnResult> {
  const { shopId, db } = await mine()
  if (!(await checkRateLimit(shopId, "calendar_learn")).allowed) return { state: "unreadable" }
  const { data } = await db.from("shops").select(LEARN_COLUMNS).eq("id", shopId).maybeSingle()
  if (!data) return { state: "unreadable" }
  const shop = data as unknown as LearnShop
  if (needsCalendarPick(shop.settings)) {
    // With only one calendar there is nothing to ask. With more, the owner says which are the shop's first.
    const options = await myOptions(db, shop)
    if (!options) return { state: "unreadable" }
    if (options.length > 1) return { state: "choose" }
    if (!(await updateShopSettings(db, shopId, inGroup("calendar", { google: { read: [{ id: MAIN, name: options[0]?.name ?? "" }], book_in: MAIN } })))) return { state: "unreadable" }
    const { data: again } = await db.from("shops").select(LEARN_COLUMNS).eq("id", shopId).maybeSingle()
    if (!again) return { state: "unreadable" }
    shop.settings = (again as unknown as LearnShop).settings
  }
  const result = await learnShop(createServiceClient(), shop)
  if (result.state === "ok") refresh()
  return result
}

// ---------- What Gradia noticed ----------

const decideSchema = z.object({ id: z.uuid(), accept: z.boolean(), priceDollars: dollars.optional(), minutes: z.number().int().min(10).max(2_880).optional() })

/** One tap on a suggestion. The change is made under the owner's own access; a no is remembered. */
export async function decideSuggestion(input: z.input<typeof decideSchema>): Promise<Done> {
  const parsed = decideSchema.safeParse(input)
  if (!parsed.success) return failed()
  const { shopId, db } = await mine()
  const { id, accept, priceDollars, minutes } = parsed.data
  const { data: open } = await db.from("shop_suggestions").select("kind").eq("id", id).eq("shop_id", shopId).eq("status", "open").maybeSingle()
  const kind = (open as { kind: string } | null)?.kind
  if (!kind) return failed(T.noticed.gone)
  if (accept && ((kind === "service_price" && !priceDollars) || (kind === "new_service" && !(priceDollars && minutes)))) return failed(T.menu.incomplete)
  const { data, error } = await db.rpc("decide_shop_suggestion", { p_id: id, p_accept: accept })
  const idea = data as { kind: string; key: string; value: Record<string, unknown> } | null
  if (error || !idea) return failed(T.noticed.gone)
  if (accept && !(await apply(db, shopId, idea, priceDollars, minutes))) return failed(T.noticed.notSaved)
  refresh()
  return { ok: true }
}

async function apply(db: Awaited<ReturnType<typeof createClient>>, shopId: string, idea: { kind: string; key: string; value: Record<string, unknown> }, priceDollars?: number, minutes?: number): Promise<boolean> {
  const service = (patch: Record<string, unknown>) => db.from("services").update(patch).eq("id", idea.key).eq("shop_id", shopId).select("id").then((r) => !r.error && (r.data?.length ?? 0) > 0)
  const { value } = idea
  switch (idea.kind) {
    case "hours":
      // Their yes to the week is a yes to the hours. Days off and bays are kept as they were.
      return updateShopSettings(db, shopId, (s) => inGroup("playbook", { hours_confirmed_at: stamp() })(inGroup("calendar", { working_hours: readWorkingHours({ calendar: { working_hours: value.hours } } as never) })(s)))
    case "bays":
      return updateShopSettings(db, shopId, inGroup("calendar", { bays: Math.min(MAX_BAYS, Math.max(1, Math.trunc(Number(value.bays)) || 1)) }))
    case "days_off":
      return updateShopSettings(db, shopId, (s) => inGroup("calendar", { days_off: [...readDaysOff(s), { from: String(value.from), to: String(value.to), label: String(value.label ?? "") }].slice(-MAX_DAYS_OFF) })(s))
    case "service_length":
      return service({ duration_minutes: Math.trunc(Number(value.minutes)) })
    case "service_price":
      return service({ price_cents: Math.round(priceDollars! * 100) })
    case "new_service":
      return db.from("services").insert({ shop_id: shopId, name: String(value.name).slice(0, 80), price_cents: Math.round(priceDollars! * 100), duration_minutes: minutes! }).then((r) => !r.error)
    default:
      return false
  }
}

// ---------- Offers and the weekly note ----------

const offerSchema = z.object({
  title: z.string().trim().min(2).max(80), serviceId: z.uuid().nullable(), startsOn: day, endsOn: day,
  off: z.union([z.object({ dollars: z.number().min(1).max(100_000) }), z.object({ percent: z.number().int().min(1).max(75) })]),
}).refine((o) => o.endsOn >= o.startsOn)

export async function addOffer(input: z.input<typeof offerSchema>): Promise<Done> {
  const parsed = offerSchema.safeParse(input)
  if (!parsed.success) return failed(T.offers.invalid)
  const { shopId, db } = await mine()
  const o = parsed.data
  const { error } = await db.from("shop_offers").insert({
    shop_id: shopId, title: o.title, service_id: o.serviceId, starts_on: o.startsOn, ends_on: o.endsOn,
    amount_cents: "dollars" in o.off ? Math.round(o.off.dollars * 100) : null, percent: "percent" in o.off ? o.off.percent : null,
  })
  if (error) return failed(T.offers.invalid)
  refresh()
  return { ok: true }
}

export async function removeOffer(id: string): Promise<Done> {
  if (!z.uuid().safeParse(id).success) return failed()
  const { shopId, db } = await mine()
  const { error } = await db.from("shop_offers").delete().eq("id", id).eq("shop_id", shopId)
  if (error) return failed()
  refresh()
  return { ok: true }
}

export async function setWeeklyNote(on: boolean): Promise<Done> {
  const { shopId, db } = await mine()
  if (!(await updateShopSettings(db, shopId, inGroup("playbook", { weekly_note_off: on !== true })))) return failed()
  refresh()
  return { ok: true }
}
