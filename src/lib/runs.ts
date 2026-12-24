/**
 * Gradia does the work (founder, 2026-12-24). Every part of Gradia still prepares a card exactly as before. This is
 * the one place that picks a card up and either finishes it or leaves it for the owner.
 *
 * The rule is a short list, not a setting: routine work is done, anything on the ask list waits. A card this file
 * doesn't recognise always waits. The database checks the switch, the kind of work and the moment Gradia was started
 * again when the card is claimed (`control_claim`), and every send and booking check still runs after that.
 */
import { after } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"

import { configuredAppOrigin } from "@/lib/app-origin"
import { executeApproval } from "@/lib/approvals"
import { stagingAvailability } from "@/lib/availability"
import { creditStop } from "@/lib/credits"
import { canEmail, canText, ROUTE_SHOP_COLUMNS, type RouteShop } from "@/lib/follow-up-route"
import { pricedSizes } from "@/lib/lead-answer"
import { calendarKnown, hoursConfirmed, menuConfirmed } from "@/lib/playbook"
import { GRADIA_QUOTE_SOURCE, sendQuoteMessage } from "@/lib/quote-send"
import type { QuotableService } from "@/lib/quotes"
import { isQuietHours } from "@/lib/send-policy"
import { STRINGS } from "@/lib/strings"
import { recordApprovalResolution } from "@/lib/trust"
import type { PendingActionType, QuoteLineItem, ShopRow, VehicleSizeClass } from "@/lib/types/database"
import { parseVehicle } from "@/lib/vehicle"
import { knownSize } from "@/lib/vehicle-size"

const T = STRINGS.runs
export type RunShop = RouteShop &
  Pick<ShopRow, "id" | "owner_id" | "name" | "plan" | "tier" | "voice_addon" | "credit_period_start" | "timezone" | "quiet_hours_start" | "quiet_hours_end" | "run_since" | "aurinko_account_id" | "aurinko_token_expires_at">
export const RUN_SHOP_COLUMNS = `id, owner_id, name, plan, tier, voice_addon, credit_period_start, timezone, quiet_hours_start, quiet_hours_end, run_since, aurinko_account_id, aurinko_token_expires_at, ${ROUTE_SHOP_COLUMNS}`

/** Gradia is on for this shop right now: released, not paused, and paid. */
export const isRunning = (shop: Partial<Pick<ShopRow, "run_mode" | "run_since" | "plan">>): boolean =>
  shop.run_mode === "run" && Boolean(shop.run_since) && shop.plan === "active"

const MESSAGES = new Set(["sms_auto_draft", "email_auto_draft", "booking_confirmation", "appointment_reminder", "appointment_confirm", GRADIA_QUOTE_SOURCE])
const REPLIES = new Set(["sms_auto_draft", "email_auto_draft"])
const LEADS = new Set(["sms", "email", "voice"])
const BOOKINGS = new Set(["conversation_agent", "quote_page", "voice"])

export type AskWhy = keyof typeof T.why
/** Why a person decides this one, or null when it is routine. No setting changes the answer. */
export function askWhy(type: PendingActionType, payload: Record<string, unknown>): AskWhy | null {
  const source = String(payload.source ?? "")
  if (payload.purpose_review) return "edited"
  if (payload.needs_owner) return "needsYou"
  switch (type) {
    case "send_sms":
    case "send_email":
      return MESSAGES.has(source) || source.startsWith("automation:") ? null : source === "win_back" ? "campaign" : "notRoutine"
    case "create_lead":
      return LEADS.has(source) ? null : "notRoutine"
    case "create_quote":
      return source === "voice" ? null : "notRoutine"
    case "book_appointment":
      if (!BOOKINGS.has(source)) return "notRoutine"
      return Number(payload.duration_minutes) > 0 && payload.duration_source !== "default" ? null : "noLength"
    case "reschedule_appointment":
    case "cancel_appointment":
      return "calendarChange"
    default:
      return "record"
  }
}

export const MAX_TRIES = 3
const PER_RUN = 50
/** Two machines answering each other would never stop. A person has more to say than this only rarely. */
const MESSAGES_A_DAY = 8
const DAY_MS = 86_400_000

type Card = { id: string; action_type: PendingActionType; payload: Record<string, unknown>; created_at: string; run_attempts: number }
/** `wait`: nothing is wrong, it isn't time yet. `ask`: a person takes it from here. */
type Outcome = { did: "done" } | { did: "wait"; note: string } | { did: "ask"; note: string }

export type RunTotals = { done: number; waiting: number; asked: number }

/** Finish what is waiting for one shop. Safe to run at any time and more than once: each card can be claimed only once. */
export async function runWaitingWork(db: SupabaseClient, shop: RunShop, now: Date = new Date()): Promise<RunTotals> {
  const totals: RunTotals = { done: 0, waiting: 0, asked: 0 }
  if (!isRunning(shop) || await creditStop(db, shop.id)) return totals
  const seen = new Set<string>()
  // A booking makes its own confirmation, so look again after finishing something.
  for (let pass = 0; pass < 3; pass += 1) {
    const { data, error } = await db
      .from("pending_actions")
      .select("id, action_type, payload, created_at, run_attempts")
      .eq("shop_id", shop.id).eq("status", "pending").gte("created_at", shop.run_since!).lt("run_attempts", MAX_TRIES)
      .order("created_at", { ascending: true }).limit(PER_RUN)
    if (error) return totals
    const todo = ((data as Card[] | null) ?? []).filter((c) => !seen.has(c.id) && askWhy(c.action_type, c.payload) === null)
    if (todo.length === 0) break
    let finished = 0
    for (const card of todo) {
      seen.add(card.id)
      let outcome: Outcome
      try {
        outcome = await finish(db, shop, card, now)
      } catch (err) {
        console.error("[runs] card failed:", err instanceof Error ? err.name : "unknown")
        outcome = { did: "ask", note: T.why.unsure }
      }
      if (outcome.did === "done") {
        finished += 1
        totals.done += 1
        continue
      }
      if (outcome.did === "wait") totals.waiting += 1
      else totals.asked += 1
      await db.from("pending_actions")
        .update({ run_note: outcome.note.slice(0, 500), ...(outcome.did === "ask" ? { run_attempts: MAX_TRIES } : {}) })
        .eq("id", card.id).eq("shop_id", shop.id).eq("status", "pending")
    }
    if (finished === 0) break
  }
  return totals
}

async function finish(db: SupabaseClient, shop: RunShop, card: Card, now: Date): Promise<Outcome> {
  const held = card.action_type === "send_sms" || card.action_type === "send_email"
    ? await messageHold(db, shop, card, now)
    : card.action_type === "book_appointment" ? await bookingHold(db, shop, card, now) : null
  if (held) return held

  const result = await executeApproval(db, card.id, shop.id, { userId: shop.owner_id }, { context: "automatic" })
  if (!result.ok) {
    // Tried and refused. A passing fault gets another go; the last one is for a person.
    const tries = card.run_attempts + 1
    if (tries >= MAX_TRIES) return { did: "ask", note: result.error }
    await db.from("pending_actions").update({ run_attempts: tries }).eq("id", card.id).eq("shop_id", shop.id).eq("status", "pending")
    return { did: "wait", note: result.error }
  }
  if (result.status !== "executed") return { did: "done" }
  await recordApprovalResolution(db, card.id, "auto")
  if (result.actionType === "create_quote") await sendMenuQuote(db, shop, result.resultId)
  return { did: "done" }
}

async function messageHold(db: SupabaseClient, shop: RunShop, card: Card, now: Date): Promise<Outcome | null> {
  const sms = card.action_type === "send_sms"
  if (sms ? !canText(shop) : !canEmail(shop)) return { did: "wait", note: sms ? T.wait.noTexting : T.wait.noEmail }
  if (sms && isQuietHours(now.getTime(), shop.timezone ?? "UTC", shop.quiet_hours_start, shop.quiet_hours_end)) return { did: "wait", note: T.wait.quietHours }
  const customerId = card.payload.customer_id
  if (typeof customerId !== "string") return { did: "ask", note: T.why.unsure }
  const { data, error } = await db
    .from("interactions").select("occurred_at").eq("shop_id", shop.id).eq("customer_id", customerId).eq("role", "gradia").in("channel", ["sms", "email"])
    .gte("occurred_at", new Date(now.getTime() - DAY_MS).toISOString()).order("occurred_at", { ascending: false }).limit(MESSAGES_A_DAY)
  if (error) return { did: "wait", note: T.wait.unread }
  const ours = (data as { occurred_at: string }[] | null) ?? []
  if (ours.length >= MESSAGES_A_DAY) return { did: "ask", note: T.why.tooMany }
  // Someone at the shop already answered. A second reply to the same message only confuses people.
  if (REPLIES.has(String(card.payload.source)) && ours[0] && Date.parse(ours[0].occurred_at) > Date.parse(card.created_at)) return { did: "ask", note: T.why.answered }
  return null
}

/**
 * By itself, Gradia books only a time that is certainly open: every calendar was read and nothing at all is in the way.
 * This check always runs here, whatever the conflict setting for people's own approvals says.
 */
async function bookingHold(db: SupabaseClient, shop: RunShop, card: Card, now: Date): Promise<Outcome | null> {
  if (!calendarKnown(shop) || !hoursConfirmed(shop.settings)) return { did: "ask", note: T.why.playbook }
  const start = new Date(String(card.payload.iso_start_time ?? ""))
  if (Number.isNaN(start.getTime()) || start <= now) return { did: "ask", note: T.why.timePassed }
  const { summary } = await stagingAvailability(db, shop.id, { start, end: new Date(start.getTime() + Number(card.payload.duration_minutes) * 60_000), path: "run:book", enabled: true })
  if (!summary || summary.error || (summary.calendar === "unchecked" && summary.calendar_unchecked_reason !== "not_connected")) return { did: "ask", note: T.why.calendarUnread }
  return summary.conflicts.length > 0 ? { did: "ask", note: T.why.timeTaken } : null
}

/**
 * Send a draft quote Gradia priced, but only when every line is on the shop's menu at a real price and, where the
 * price depends on size, the size is known. Otherwise the draft stays for the owner. True when it went out or is
 * waiting to; false when nothing will send it.
 */
export async function sendMenuQuote(db: SupabaseClient, shop: RunShop, quoteId: string, compose?: (url: string) => { subject: string; body: string }): Promise<boolean> {
  const baseUrl = configuredAppOrigin()
  // Prices nobody has confirmed (a starter menu, a website read) are never sent.
  if (!baseUrl || !menuConfirmed(shop.settings)) return false
  const { data, error } = await db.from("quotes").select("id, status, is_range, total_cents, line_items, customer_id, vehicle_id, internal_note").eq("shop_id", shop.id).eq("id", quoteId).maybeSingle()
  const quote = data as { status: string; is_range: boolean; total_cents: number; line_items: QuoteLineItem[] | null; customer_id: string; vehicle_id: string | null; internal_note: string | null } | null
  const lines = quote?.line_items ?? []
  if (error || !quote || quote.status !== "draft" || quote.is_range || lines.length === 0 || lines.some((l) => !l.service_id || !(l.price_cents > 0)) || /unmatched services/i.test(quote.internal_note ?? "")) return false

  const [menu, vehicle, customer] = await Promise.all([
    db.from("services").select("id, name, price_cents, base_price_by_size, duration_minutes, duration_by_size, condition_multipliers").eq("shop_id", shop.id).eq("active", true).in("id", lines.map((l) => l.service_id!)),
    quote.vehicle_id ? db.from("vehicles").select("size_class").eq("shop_id", shop.id).eq("id", quote.vehicle_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
    db.from("customers").select("phone, email").eq("shop_id", shop.id).eq("id", quote.customer_id).maybeSingle(),
  ])
  if (menu.error || vehicle.error || customer.error) return false
  const size = (vehicle.data as { size_class: VehicleSizeClass | null } | null)?.size_class ?? null
  const services = (menu.data as QuotableService[] | null) ?? []
  const priced = lines.every((l) => {
    const service = services.find((s) => s.id === l.service_id)
    const sizes = service ? pricedSizes(service) : null
    return sizes !== null && (sizes.length === 0 || (size !== null && sizes.includes(size)))
  })
  if (!priced) return false
  const person = customer.data as { phone: string | null; email: string | null } | null
  const via = person?.phone && canText(shop) ? "sms" : person?.email && canEmail(shop) ? "email" : null
  if (!via) return false
  const sent = await sendQuoteMessage(db, shop, { id: shop.owner_id }, { quoteId, via, baseUrl, compose, automatic: true })
  // Held means it is saved as a card and goes out when it may.
  return sent.ok || sent.held
}

/** Fill in the size of any vehicle Gradia is sure about, so its price can be exact. Never replaces one that is set. */
export async function fillVehicleSizes(db: SupabaseClient, shopId: string, customerId: string): Promise<void> {
  const { data } = await db.from("vehicles").select("id, make, model").eq("shop_id", shopId).eq("customer_id", customerId).is("size_class", null).limit(5)
  for (const v of (data as { id: string; make: string | null; model: string | null }[] | null) ?? []) {
    const size = knownSize(v)
    if (size) await db.from("vehicles").update({ size_class: size }).eq("id", v.id).eq("shop_id", shopId).is("size_class", null)
  }
}
export const sizeOf = (carInfo: string | null | undefined): VehicleSizeClass | null => knownSize(parseVehicle(carInfo))

export async function loadRunShop(db: SupabaseClient, shopId: string): Promise<RunShop | null> {
  const { data, error } = await db.from("shops").select(RUN_SHOP_COLUMNS).eq("id", shopId).maybeSingle()
  return error ? null : (data as unknown as RunShop | null)
}

/** Right after something arrives, so an answer takes seconds. The five-minute job catches anything this misses. */
export function runAfterResponse(db: SupabaseClient, shopId: string | (() => Promise<string | null>)): void {
  try {
    after(async () => {
      try {
        const { workShop } = await import("@/lib/run-new-leads")
        const id = typeof shopId === "string" ? shopId : await shopId()
        const shop = id ? await loadRunShop(db, id) : null
        if (shop) await workShop(db, shop)
      } catch (err) {
        console.error("[runs] after response failed:", err instanceof Error ? err.name : "unknown")
      }
    })
  } catch {
    // Outside a request there is nothing to run after.
  }
}
