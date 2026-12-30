/**
 * A new website or Facebook lead, answered in seconds while Gradia is on: add the person, price what they asked for
 * from the shop's own menu, and send the quote with real open times. When something is missing it asks them for it.
 * Fixed wording and menu prices only; nothing here is written by a model.
 */
import { randomUUID } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"

import { ensureAutomationRow } from "@/lib/automations"
import { loadShopOpenTimes } from "@/lib/data/quote-times"
import { canEmail, canText } from "@/lib/follow-up-route"
import { buildLeadAnswer, greetingName, pricedSizes, QUOTE_LINK, recognizedVehicle, requestedService, serviceOptions } from "@/lib/lead-answer"
import { bestOffer, OFFER_COLUMNS, type ShopOffer } from "@/lib/offers"
import { recordInteraction } from "@/lib/memory"
import { isUniqueViolation } from "@/lib/provider-events"
import { buildQuoteLineItem, computeQuoteTotals, type QuotableService } from "@/lib/quotes"
import { isRunning, runWaitingWork, sendMenuQuote, sizeOf, type RunShop, type RunTotals } from "@/lib/runs"
import { formatPriceUsd, resolvePriceCents } from "@/lib/service-pricing"
import { resolveTimeZone, shopDate } from "@/lib/shop-day"
import { servicePayload } from "@/lib/service-purpose"
import { STRINGS } from "@/lib/strings"
import type { VehicleSizeClass } from "@/lib/types/database"
import { parseVehicle, type ParsedVehicle } from "@/lib/vehicle"
import { upsertCustomerVehicle } from "@/lib/vehicles"

const T = STRINGS.runs
const FRESH_MS = 48 * 60 * 60_000
const PER_RUN = 20
const VALID_DAYS = 14
const SOURCES = ["website_form", "meta_lead_ads"]

/** Everything Gradia does for one shop in one go: new leads first, then whatever is waiting. */
export async function workShop(db: SupabaseClient, shop: RunShop, now: Date = new Date()): Promise<RunTotals & { leads: number }> {
  if (!isRunning(shop)) return { done: 0, waiting: 0, asked: 0, leads: 0 }
  await acceptNewLeads(db, shop, now)
  const leads = await answerNewLeads(db, shop, now)
  return { ...(await runWaitingWork(db, shop, now)), leads }
}

const since = (shop: RunShop, now: Date) => new Date(Math.max(Date.parse(shop.run_since!), now.getTime() - FRESH_MS)).toISOString()

/** Put each new inquiry into the pipeline. Someone already on file, or a test, is refused by the database and stays for a person. */
async function acceptNewLeads(db: SupabaseClient, shop: RunShop, now: Date): Promise<void> {
  const { data, error } = await db
    .from("lead_workflows").select("id, revision").eq("shop_id", shop.id).eq("state", "identity_review").eq("handoff_pending", true).is("customer_id", null)
    .in("channel", ["website_form", "meta"]).gte("created_at", since(shop, now)).order("created_at", { ascending: false }).limit(PER_RUN)
  if (error) return
  for (const w of (data as { id: string; revision: number }[] | null) ?? []) {
    const { error: refused } = await db.rpc("accept_intake_lead_running", { p_shop: shop.id, p_workflow: w.id, p_revision: w.revision, p_command: randomUUID() })
    if (refused && refused.code !== "PT409" && refused.code !== "22023") console.error("[runs] lead could not be added:", refused.code)
  }
}

type NewLead = { id: string; customer_id: string | null; customer_name: string | null; car_info: string | null; pin_notes: string | null; created_at: string; customers: { phone: string | null; email: string | null } | null }

async function answerNewLeads(db: SupabaseClient, shop: RunShop, now: Date): Promise<number> {
  const [leadsRes, menuRes] = await Promise.all([
    db.from("leads").select("id, customer_id, customer_name, car_info, pin_notes, created_at, customers(phone, email)").eq("shop_id", shop.id).eq("status", "new").eq("stage", "new").is("quote_id", null)
      .in("source", SOURCES).gte("created_at", since(shop, now)).order("created_at", { ascending: true }).limit(PER_RUN),
    db.from("services").select("id, name, price_cents, duration_minutes, base_price_by_size, duration_by_size, condition_multipliers").eq("shop_id", shop.id).eq("active", true).order("name"),
  ])
  if (leadsRes.error || menuRes.error) return 0
  const menu = (menuRes.data as QuotableService[] | null) ?? []
  let answered = 0
  for (const lead of (leadsRes.data as unknown as NewLead[] | null) ?? []) {
    if (!lead.customer_id || !lead.customers) continue
    const channel = lead.customers.phone && canText(shop) ? "sms" : lead.customers.email && canEmail(shop) ? "email" : null
    if (!channel || !await claimFirstAnswer(db, shop, lead)) continue
    try {
      await answerLead(db, shop, { ...lead, customer_id: lead.customer_id, customers: lead.customers }, menu, channel, now)
      answered += 1
    } catch (err) {
      // The lead is on the board and the day-one check-in still happens.
      console.error("[runs] first answer failed:", err instanceof Error ? err.name : "unknown")
    }
  }
  return answered
}

/** One first answer per lead, ever, shared with the "nobody has replied" check so the two can't both write. */
async function claimFirstAnswer(db: SupabaseClient, shop: RunShop, lead: NewLead): Promise<boolean> {
  const { count, error: readError } = await db.from("interactions").select("id", { count: "exact", head: true }).eq("shop_id", shop.id).eq("customer_id", lead.customer_id!).eq("role", "gradia").gte("occurred_at", lead.created_at)
  if (readError || (count ?? 0) > 0) return false
  const automationId = await ensureAutomationRow(db, shop.id, "new_lead_instant", { enabled: true, mode: "approval" })
  if (!automationId) return false
  const { error } = await db.from("automation_runs").insert({ shop_id: shop.id, automation_id: automationId, customer_id: lead.customer_id, lead_id: lead.id, trigger_ref: `lead:${lead.id}`, status: "sent", result: { by: "gradia" } })
  if (error && !isUniqueViolation(error)) console.error("[runs] first answer claim failed:", error.code)
  return !error
}

const namedIn = (notes: string | null) => /^Requested service: (.+)$/m.exec(notes ?? "")?.[1]

/** What they asked for, from the line the form itself wrote into the lead. Never a guess. */
export function askedFor(menu: readonly QuotableService[], notes: string | null): QuotableService | null {
  const named = namedIn(notes)
  return requestedService(menu, named) ?? requestedService(menu, (notes ?? "").replace(/^Requested service: .+$/m, ""))
}

/** What they could have meant, when the shop sells more than one of it: "ceramic coating" at a shop with a 2 year and a 5 year. */
export function optionsFor(menu: readonly QuotableService[], notes: string | null): QuotableService[] {
  return askedFor(menu, notes) ? [] : serviceOptions(menu, namedIn(notes))
}

/** The menu's own price for one option: exact when this vehicle's size is known, the menu's range when it isn't, nothing when there's no price. */
function optionPrice(service: QuotableService, size: VehicleSizeClass | null): string | null {
  const sizes = pricedSizes(service)
  const cents = sizes.length === 0 ? [service.price_cents] : size && sizes.includes(size) ? [resolvePriceCents(service, size)] : sizes.map((s) => resolvePriceCents(service, s))
  const [low, high] = [Math.min(...cents), Math.max(...cents)]
  if (!(low > 0)) return null
  return low === high ? formatPriceUsd(low) : T.firstReply.range(formatPriceUsd(low), formatPriceUsd(high))
}

export type FirstMessage = { kind: "quote"; service: QuotableService; size: VehicleSizeClass | null } | { kind: "ask" | "confirmPrice"; body: string }

/** The next message for a new lead. Rules only: the same lead and menu always give the same answer. */
export function firstMessage(input: { shopName: string; name: string | null; vehicle: ParsedVehicle; service: QuotableService | null; options?: readonly QuotableService[]; size: VehicleSizeClass | null }): FirstMessage {
  const { service, size, shopName } = input
  const first = greetingName(input.name)
  const vehicle = recognizedVehicle(input.vehicle)
  if (!service && input.options?.length) {
    const lines = input.options.map((o) => T.firstReply.option(o.name, optionPrice(o, size)))
    return { kind: "ask", body: T.firstReply.whichOne(first, shopName, vehicle, lines) }
  }
  if (!service) return { kind: "ask", body: T.firstReply.whichService(first, shopName, vehicle) }
  const sizes = pricedSizes(service)
  if (sizes.length === 0) {
    return buildQuoteLineItem(service, null).price_cents > 0 ? { kind: "quote", service, size: null } : { kind: "confirmPrice", body: T.firstReply.priceComing(first, shopName, service.name) }
  }
  if (size && sizes.includes(size)) return { kind: "quote", service, size }
  const prices = sizes.map((s) => resolvePriceCents(service, s))
  const range: [string, string] = [formatPriceUsd(Math.min(...prices)), formatPriceUsd(Math.max(...prices))]
  return vehicle
    ? { kind: "confirmPrice", body: T.firstReply.rangeKnownVehicle(first, shopName, service.name, vehicle, ...range) }
    : { kind: "ask", body: T.firstReply.rangeAskVehicle(first, shopName, service.name, ...range) }
}

async function answerLead(db: SupabaseClient, shop: RunShop, lead: NewLead & { customer_id: string; customers: NonNullable<NewLead["customers"]> }, menu: QuotableService[], channel: "sms" | "email", now: Date): Promise<void> {
  const vehicle = parseVehicle(lead.car_info)
  const size = sizeOf(lead.car_info)
  const vehicleId = await upsertCustomerVehicle(db, shop.id, lead.customer_id, vehicle)
  if (vehicleId && size) await db.from("vehicles").update({ size_class: size }).eq("id", vehicleId).eq("shop_id", shop.id).is("size_class", null)
  const message = firstMessage({ shopName: shop.name, name: lead.customer_name, vehicle, service: askedFor(menu, lead.pin_notes), options: optionsFor(menu, lead.pin_notes), size })

  if (message.kind === "quote") {
    const offer = await runningOffer(db, shop, message.service, message.size, now)
    const quoteId = await draftMenuQuote(db, shop, lead, vehicleId, message.service, message.size, offer, now)
    if (!quoteId) return
    const minutes = buildLeadAnswer({ shopName: shop.name, leadName: null, vehicle, service: message.service, size: message.size, times: null, channel }).minutes
    const times = minutes > 0 ? await loadShopOpenTimes(db, shop, minutes, now) : null
    const answer = buildLeadAnswer({ shopName: shop.name, leadName: lead.customer_name, vehicle, service: message.service, size: message.size, times, channel, offer })
    if (await sendMenuQuote(db, shop, quoteId, (url) => ({ subject: answer.subject, body: answer.body.replace(QUOTE_LINK, () => url) }))) return
    // The quote is saved but nothing will send it, so it goes on the owner's list instead of going quiet.
    await prepareFirstReply(db, shop, lead, channel, { body: T.firstReply.priceComing(greetingName(lead.customer_name), shop.name, message.service.name), reason: T.firstReply.reasonUnsent, needsOwner: true }, now)
    return
  }
  await noteMissing(db, shop, lead, message.kind)
  // The exact price is a person's call here, so they see it before the customer does.
  await prepareFirstReply(db, shop, lead, channel, { body: message.body, reason: message.kind === "ask" ? T.firstReply.reasonAsk : T.firstReply.reasonPrice, needsOwner: message.kind === "confirmPrice" }, now)
}

/** What the Playbook couldn't answer for this lead, asked of the owner once. The answer covers the next one too. */
async function noteMissing(db: SupabaseClient, shop: RunShop, lead: NewLead, kind: FirstMessage["kind"]): Promise<void> {
  const asked = namedIn(lead.pin_notes)?.replace(/\s+/g, " ").trim().slice(0, 60)
  if (!asked || kind === "quote") return
  const { data } = await db.from("services").select("id, name, price_cents, base_price_by_size").eq("shop_id", shop.id).eq("active", true)
  const menu = (data as QuotableService[] | null) ?? []
  // Selling two kinds of it is not the same as not selling it.
  if (serviceOptions(menu, asked).length > 0) return
  const service = requestedService(menu, asked)
  const priced = service && (service.price_cents > 0 || pricedSizes(service).length > 0)
  if (priced) return
  const { error } = await db.rpc("put_shop_suggestion", {
    p_shop: shop.id, p_kind: service ? "service_price" : "new_service", p_key: service ? service.id : asked.toLowerCase(), p_value: { name: service?.name ?? asked }, p_source: "leads", p_seen: 1,
  })
  if (error) console.error("[runs] missing info could not be noted:", error.code)
}

async function prepareFirstReply(db: SupabaseClient, shop: RunShop, lead: NewLead & { customers: NonNullable<NewLead["customers"]> }, channel: "sms" | "email", reply: { body: string; reason: string; needsOwner: boolean }, now: Date): Promise<void> {
  const payload = await servicePayload(db, shop.id, {
    source: "automation:new_lead_instant", category: "transactional", customer_id: lead.customer_id, customer_name: lead.customer_name, body: reply.body,
    reason: reply.reason, drafted_at: now.toISOString(),
    ...(reply.needsOwner ? { needs_owner: true } : {}),
    ...(channel === "sms" ? { to_phone: lead.customers.phone } : { to_email: lead.customers.email, subject: T.firstReply.subject(shop.name) }),
  })
  const { error } = await db.from("pending_actions").insert({ shop_id: shop.id, action_type: channel === "sms" ? "send_sms" : "send_email", payload, requested_by: shop.owner_id })
  if (error) throw new Error("first reply could not be saved")
}

type RunningOffer = { title: string; savesCents: number } | null
/** The owner's own offer, when one is running for this service. Unread means no offer: a promise is never guessed. */
async function runningOffer(db: SupabaseClient, shop: RunShop, service: QuotableService, size: VehicleSizeClass | null, now: Date): Promise<RunningOffer> {
  const today = shopDate(now, resolveTimeZone(shop.timezone).zone)
  const { data } = await db.from("shop_offers").select(OFFER_COLUMNS).eq("shop_id", shop.id).lte("starts_on", today).gte("ends_on", today).limit(50)
  const best = bestOffer((data as ShopOffer[] | null) ?? [], service.id, buildQuoteLineItem(service, size).price_cents, today)
  return best && { title: best.offer.title, savesCents: best.savesCents }
}

async function draftMenuQuote(db: SupabaseClient, shop: RunShop, lead: NewLead, vehicleId: string | null, service: QuotableService, size: VehicleSizeClass | null, offer: RunningOffer, now: Date): Promise<string | null> {
  const lines = [buildQuoteLineItem(service, size)]
  const { data, error } = await db.from("quotes").insert({
    shop_id: shop.id, customer_id: lead.customer_id, vehicle_id: vehicleId, lead_id: lead.id, status: "draft", line_items: lines, ...computeQuoteTotals(lines, offer?.savesCents ?? 0), ...(offer ? { customer_note: T.offerNote(offer.title) } : {}),
    valid_until: new Date(now.getTime() + VALID_DAYS * 86_400_000).toISOString().slice(0, 10), created_by: "agent",
  }).select("id").single()
  if (error || !data) throw new Error("quote could not be saved")
  const id = (data as { id: string }).id
  await db.from("leads").update({ quote_id: id }).eq("id", lead.id).eq("shop_id", shop.id).is("quote_id", null)
  await recordInteraction(db, { shopId: shop.id, customerId: lead.customer_id, channel: "note", role: "system", content: T.quoteDrafted(service.name), metadata: { kind: "quote", quote_id: id, event: "drafted", source: "gradia" } })
  return id
}
