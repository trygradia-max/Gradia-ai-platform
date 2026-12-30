/**
 * What Gradia knows about a conversation before it writes the next message: the
 * person's own history (no age limit), their vehicle, past jobs, open quote, next
 * booking, the shop's menu and real openings. Code decides what the next step is;
 * the model only words it.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

import { listShopKnowledge } from "@/lib/knowledge"
import { houseRules, shopNotes } from "@/lib/lessons"
import { loadShopOpenTimes, type ShopForTimes } from "@/lib/data/quote-times"
import { firstOpenings, pickedService, pricedSizes, requestedService } from "@/lib/lead-answer"
import { preflightInbound } from "@/lib/provider-boundary"
import { buildQuoteLineItem, type QuotableService } from "@/lib/quotes"
import { SIZE_CLASS_LABELS } from "@/lib/service-menu"
import { formatPriceUsd, resolveDurationMinutes, resolvePriceCents } from "@/lib/service-pricing"
import { bookingZone, formatDateTime } from "@/lib/shop-day"
import type { CrmStage, QuoteLineItem, QuoteStatus, ShopRow, VehicleSizeClass } from "@/lib/types/database"

const HISTORY_MESSAGES = 20
const ACTIVE_DAYS = 30
const DAY_MS = 86_400_000

export type ConversationShop = ShopForTimes & Pick<ShopRow, "name" | "owner_id">
type Message = { role: "customer" | "gradia"; content: string; occurred_at: string }
type Vehicle = { id: string; year: number | null; make: string | null; model: string | null; size_class: VehicleSizeClass | null }
type Quote = { id: string; status: QuoteStatus; total_cents: number; is_range: boolean; line_items: QuoteLineItem[] | null; lead_id: string | null }
type Job = { service_name: string | null; scheduled_at: string; status: string | null; timezone: string | null }

export type NextStep = "answer_only" | "offer_times" | "price_and_times" | "ask_vehicle" | "ask_service"

export type ConversationContext = {
  shopName: string
  customer: { id: string; name: string | null; phone: string | null; email: string | null }
  /** Oldest first. The last one is the message being answered. */
  messages: Message[]
  vehicle: Vehicle | null
  service: QuotableService | null
  size: VehicleSizeClass | null
  priceCents: number | null
  minutes: number
  /** ISO start times and the exact words a message may use for them. */
  openings: { iso: string; label: string }[]
  quote: Quote | null
  leadId: string | null
  nextJob: Job | null
  step: NextStep
  /** Everything the reply may state as fact. Prices and times must come from here. */
  facts: string
}

function list<T>(result: { data: unknown; error: unknown }): T[] {
  // Unknown is never treated as empty: a reply built on a failed read could be wrong.
  if (result.error) throw new Error("conversation context unavailable")
  return (result.data as T[] | null) ?? []
}

const vehicleName = (v: Vehicle) => [v.year, v.make, v.model].filter(Boolean).join(" ")

/** The next step for this conversation. Rules only, so the same facts always give the same step. */
export function chooseStep(input: { nextJob: unknown; quote: Pick<Quote, "status"> | null; service: QuotableService | null; needsSize: boolean; size: VehicleSizeClass | null }): NextStep {
  if (input.nextJob) return "answer_only"
  if (input.quote) return "offer_times"
  if (!input.service) return "ask_service"
  return input.needsSize && !input.size ? "ask_vehicle" : "price_and_times"
}

/** Null when this person isn't in an open conversation with the shop. Throws when that can't be read. */
export async function loadConversation(
  db: SupabaseClient,
  shop: ConversationShop,
  customerId: string,
  now: Date = new Date()
): Promise<ConversationContext | null> {
  const mine = (table: string, columns: string) => db.from(table).select(columns).eq("shop_id", shop.id).eq("customer_id", customerId)
  const [customerRes, historyRes, vehiclesRes, leadsRes, quotesRes, jobsRes, menuRes] = await Promise.all([
    db.from("customers").select("id, name, phone, email, do_not_contact").eq("shop_id", shop.id).eq("id", customerId).maybeSingle(),
    mine("interactions", "role, content, occurred_at").in("role", ["customer", "gradia"]).in("channel", ["sms", "email", "voice"]).order("occurred_at", { ascending: false }).limit(HISTORY_MESSAGES),
    mine("vehicles", "id, year, make, model, size_class").limit(5),
    mine("leads", "id, stage, status, created_at").order("created_at", { ascending: false }).limit(5),
    mine("quotes", "id, status, total_cents, is_range, line_items, lead_id").in("status", ["sent", "viewed", "accepted"]).order("created_at", { ascending: false }).limit(1),
    mine("appointments", "service_name, scheduled_at, status, timezone").order("scheduled_at", { ascending: false }).limit(10),
    db.from("services").select("id, name, price_cents, duration_minutes, base_price_by_size, duration_by_size, condition_multipliers").eq("shop_id", shop.id).eq("active", true).order("name"),
  ])
  if (customerRes.error) throw new Error("conversation context unavailable")
  const customer = customerRes.data as (ConversationContext["customer"] & { do_not_contact: boolean }) | null
  if (!customer || customer.do_not_contact !== false) return null

  // A message that tried to give Gradia orders was held when it arrived. It stays out here too.
  const messages = list<Message>(historyRes).reverse()
    .filter((m) => m.role !== "customer" || preflightInbound({ channel: "sms", body: m.content.slice(0, 1_600) }).verdict !== "hold")
  const vehicles = list<Vehicle>(vehiclesRes)
  const lead = list<{ id: string; stage: CrmStage | null; status: string }>(leadsRes).find((l) => l.status !== "booked" && l.stage !== "booked" && l.stage !== "lost") ?? null
  const quote = list<Quote>(quotesRes)[0] ?? null
  const jobs = list<Job>(jobsRes)
  const menu = list<QuotableService>(menuRes)
  const nextJob = jobs.filter((j) => Date.parse(j.scheduled_at) > now.getTime()).at(-1) ?? null
  const spokeRecently = messages.some((m) => m.role === "gradia" && now.getTime() - Date.parse(m.occurred_at) < ACTIVE_DAYS * DAY_MS)
  if (!lead && !quote && !nextJob && !spokeRecently) return null

  const quoted = quote?.line_items?.length === 1 ? menu.find((s) => s.id === quote.line_items![0].service_id) ?? null : null
  // The newest message that clearly names one menu service. Never a guess.
  // Or the one they picked from the few Gradia had just listed.
  const listedBefore = (i: number) => messages.slice(0, i).findLast((m) => m.role === "gradia")?.content ?? ""
  const asked = messages.map((m, i) => (m.role === "customer" ? requestedService(menu, m.content) ?? pickedService(menu, listedBefore(i), m.content) : null)).findLast(Boolean) ?? null
  const service = quoted ?? asked
  const vehicle = vehicles.length === 1 ? vehicles[0] : null
  const sizes = service ? pricedSizes(service) : []
  const size = vehicle?.size_class && sizes.includes(vehicle.size_class) ? vehicle.size_class : null
  const step = chooseStep({ nextJob, quote, service, needsSize: sizes.length > 0, size })

  const priced = service && (sizes.length === 0 || size)
  const priceCents = quote && !quote.is_range ? quote.total_cents : priced ? buildQuoteLineItem(service, size).price_cents : null
  const minutes = service?.duration_minutes == null ? 0 : resolveDurationMinutes({ duration_minutes: service.duration_minutes, duration_by_size: service.duration_by_size }, size)
  const canBook = step === "offer_times" || step === "price_and_times"
  const times = canBook && minutes > 0 ? await loadShopOpenTimes(db, shop, minutes, now) : null
  const openings = firstOpenings(times).map((iso) => ({ iso, label: formatDateTime(iso, times!.zone, { withZone: true }) }))

  const knowledge = await listShopKnowledge(db, shop.id)
  const menuLine = (s: QuotableService) => {
    const bySize = pricedSizes(s)
    return bySize.length === 0
      ? `- ${s.name}: ${formatPriceUsd(s.price_cents)}`
      : `- ${s.name}: ${bySize.map((c) => `${SIZE_CLASS_LABELS[c]} ${formatPriceUsd(resolvePriceCents(s, c))}`).join(", ")}`
  }
  const past = jobs.filter((j) => Date.parse(j.scheduled_at) <= now.getTime()).slice(0, 5)
  const at = (j: Job) => formatDateTime(j.scheduled_at, bookingZone(j.timezone, shop.timezone), { withZone: true })
  // Month only: a clock time in the facts is one the reply may offer, so none come from old jobs.
  const monthOf = (j: Job) => new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: bookingZone(j.timezone, shop.timezone) }).format(new Date(j.scheduled_at))
  const facts = [
    vehicles.length > 0 ? `Vehicles on file: ${vehicles.map(vehicleName).filter(Boolean).join("; ") || "no details"}` : "Vehicle: not known",
    past.length > 0 ? `Work we did for them before: ${past.map((j) => `${j.service_name ?? "service not recorded"} (${monthOf(j)})`).join("; ")}` : "Work we did for them before: none on record",
    nextJob ? `Their next booking: ${nextJob.service_name ?? "service not recorded"}, ${at(nextJob)}` : null,
    quote && priceCents !== null ? `Open quote we sent: ${quote.line_items?.map((l) => l.name).filter(Boolean).join(" + ") || "services"}, ${formatPriceUsd(priceCents)}` : null,
    !quote && service && priceCents !== null ? `Price for what they asked: ${service.name}, ${formatPriceUsd(priceCents)}` : null,
    openings.length > 0 ? `Open times:\n${openings.map((o, i) => `${i + 1}. ${o.label}`).join("\n")}` : canBook ? "Open times: not available right now. Ask what day suits them." : null,
    `Menu:\n${menu.map(menuLine).join("\n") || "none on file"}`,
    shopNotes(knowledge),
    houseRules(knowledge),
  ].filter(Boolean).join("\n")

  const { do_not_contact: _dnc, ...person } = customer
  void _dnc
  return { shopName: shop.name, customer: person, messages, vehicle, service, size, priceCents, minutes, openings, quote, leadId: quote?.lead_id ?? lead?.id ?? null, nextJob, step, facts }
}
