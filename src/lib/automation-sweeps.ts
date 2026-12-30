/**
 * Automation sweeps (CRM C5) — deterministic candidate finders for the
 * catalog, run by the automations cron. SQL/code picks candidates; templates
 * fill from data; the runner (automations.ts) stages or sends through the
 * one send path. Each sweep is idempotent via automation_runs trigger_ref.
 *
 * #5/#6 (confirm/reminder) are NOT here — their existing crons keep their
 * exact machinery and consult the catalog for enabled/mode (zero behavior
 * change by default).
 */

import type { SupabaseClient } from "@supabase/supabase-js"

import {
  AUTOMATION_CATALOG,
  catalogEntry,
  loadAutomationConfigs,
  renderTemplate,
  runAutomationForTarget,
  type AutomationCatalogKey,
  type AutomationConfig,
  type AutomationTarget,
} from "@/lib/automations"
import { canText, followUpRoute, type Route, type RouteNeeds, type RoutePerson, type RouteShop } from "@/lib/follow-up-route"
import { armMaintenanceForJob, type MaintenanceEntry } from "@/lib/jobs"
import { withdrawStaleMessages, wroteSince } from "@/lib/message-freshness"
import { advanceQuoteFollowUps } from "@/lib/pipeline"
import { isQuoteExpired, quotePath } from "@/lib/quotes"
import { getReviewLink } from "@/lib/review-link"
import type { QuoteRow, ShopRow } from "@/lib/types/database"

type SweepShop = Pick<
  ShopRow,
  "id" | "owner_id" | "name" | "plan" | "voice_addon" | "tier" | "credit_period_start"
> & RouteShop

const DAY_MS = 86_400_000

export type SweepStats = Record<string, { considered: number; acted: number }>

const NEW_LEAD_WAIT_MINUTES = 5
const NEW_LEAD_MAX_AGE_HOURS = 48
const MISSED_CALL_MAX_AGE_HOURS = 6
const MISSED_CALL_SHORT_SECONDS = 10
export const LEAD_CHASE_DAYS = [1, 3, 7] as const
/** Past this the three-week revival takes over. */
const LEAD_CHASE_MAX_DAYS = 10
const REVIVAL_SILENT_DAYS = 21
/** Older than this is a win-back, not a lead: the Win back page handles it. */
const REVIVAL_MAX_AGE_DAYS = 90
export const QUOTE_FOLLOWUP_DAYS = [2, 5, 12] as const
/** Turning follow-ups on must not chase quotes from long ago. */
const QUOTE_FOLLOWUP_MAX_DAYS = 21
const REVIEW_DELAY_HOURS_DEFAULT = 4
const COMPLETED_LOOKBACK_DAYS = 7
const SERVICE_DUE_AHEAD_DAYS = 14
const SERVICE_DUE_LATE_DAYS = 30
/** Cards one kind of offer may add per run, so switching it on never buries the owner. */
const OFFERS_PER_RUN = 10

const QUOTE_FOLLOWUP_COPY: readonly string[] = [
  "Hi {customer_name}, just making sure you saw the quote we sent: {quote_link}. Any questions, we're right here. — {shop_name}",
  "Hi {customer_name}, {shop_name} here — still happy to get the car booked in whenever you're ready: {quote_link}. — {shop_name}",
  "Hi {customer_name}, last nudge from {shop_name}, promise! The quote's here if you'd like it: {quote_link}. Either way, thanks for considering us. — {shop_name}",
]

const LEAD_CHASE_COPY: readonly string[] = [
  "Hi {customer_name}, it's {shop_name}. Still want a hand with your car? Reply here and we'll get you a price and a time. — {shop_name}",
  "Hi {customer_name}, {shop_name} here. We have openings this week if you'd still like to get the car in. Want us to send a price? — {shop_name}",
  "Hi {customer_name}, last check-in from {shop_name}. If you still want the work done, reply any time and we'll pick it up from here. — {shop_name}",
]

/** True when a call record reads as "we didn't really take that call". */
export function looksLikeMissedCall(record: {
  ended_reason: string | null
  duration_seconds: number | null
}): boolean {
  const reason = (record.ended_reason ?? "").toLowerCase()
  if (/no-?answer|did-?not-?answer|busy|failed|error|twilio-failed/.test(reason)) {
    return true
  }
  return (record.duration_seconds ?? Number.POSITIVE_INFINITY) < MISSED_CALL_SHORT_SECONDS
}

function publicOrigin(): string {
  const configured = process.env.GRADIA_DASHBOARD_URL?.trim()
  if (configured) {
    try {
      return new URL(configured).origin
    } catch {
      /* fall through */
    }
  }
  return ""
}

/** Run every catalog sweep for one shop. Returns per-key stats. */
export async function runAutomationSweeps(
  supabase: SupabaseClient,
  shop: SweepShop,
  now: Date = new Date()
): Promise<SweepStats> {
  // Clear out drafts the world has overtaken before writing new ones.
  await withdrawStaleMessages(supabase, shop.id, now)
  const completed = await completedEvents(supabase, shop.id, new Date(now.getTime() - COMPLETED_LOOKBACK_DAYS * DAY_MS).toISOString())
  // Whoever marked the job done, and whether or not follow-ups are on.
  for (const evt of completed) await armMaintenanceForJob(supabase, shop.id, evt.appointmentId, new Date(evt.occurredAt))

  const configs = await loadAutomationConfigs(supabase, shop.id, shop.run_mode)
  const stats: SweepStats = {}
  const track = (key: AutomationCatalogKey, considered: number, acted: number) => {
    stats[key] = { considered, acted }
  }

  const run = async (
    key: AutomationCatalogKey,
    fn: (config: AutomationConfig) => Promise<[number, number]>
  ) => {
    const config = configs.get(key)
    if (!config?.enabled) {
      track(key, 0, 0)
      return
    }
    try {
      const [considered, acted] = await fn(config)
      track(key, considered, acted)
    } catch (err) {
      console.error(`[automation-sweeps] ${key} failed for ${shop.id}:`, err)
      track(key, 0, 0)
    }
  }

  await run("new_lead_instant", (c) => sweepNewLeadInstant(supabase, shop, c, now))
  await run("lead_chase", (c) => sweepLeadChase(supabase, shop, c, now))
  await run("missed_call_textback", (c) => sweepMissedCallTextback(supabase, shop, c, now))
  await run("quote_followup", (c) => sweepQuoteFollowup(supabase, shop, c, now))
  await run("lead_revival", (c) => sweepLeadRevival(supabase, shop, c, now))
  await run("job_completed", (c) => sweepJobCompleted(supabase, shop, c, completed))
  await run("review_request", (c) => sweepReviewRequest(supabase, shop, c, completed, now))
  await run("service_due", (c) => sweepServiceDue(supabase, shop, c, now))
  return stats
}

type Message = Pick<AutomationTarget, "triggerRef" | "reason" | "category" | "leadId" | "appointmentId" | "quoteId">

/** Stage one message on the channel that can carry it. False when nothing can, or it was already done. */
async function followUp(
  supabase: SupabaseClient,
  shop: SweepShop,
  config: AutomationConfig,
  person: RoutePerson & { name: string | null },
  needs: RouteNeeds,
  template: string,
  vars: Record<string, string>,
  message: Omit<Message, "category">
): Promise<boolean> {
  const route: Route | null = await followUpRoute(supabase, shop, person, needs)
  if (!route) return false
  if (await hasOpenDraft(supabase, shop.id, person.id)) return false
  const body = renderTemplate(template, vars)
  const need = needs[route.channel]!
  const outcome = await runAutomationForTarget(supabase, shop, config, {
    ...message,
    ...(route.channel === "sms" ? { toPhone: route.destination } : { toEmail: route.destination, subject: renderTemplate(catalogEntry(config.key).emailSubject ?? "{shop_name}", vars) }),
    customerId: person.id,
    customerName: person.name,
    body,
    category: need === "service" ? "transactional" : "marketing",
    // A thank-you answers for a job they paid for. Everything else here is a check-in.
    followUp: config.key !== "job_completed",
  })
  return outcome.ok && !outcome.status.startsWith("skipped")
}

/** A message to this customer is already waiting for the owner. One card per person at a time. */
async function hasOpenDraft(supabase: SupabaseClient, shopId: string, customerId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("pending_actions")
    .select("id")
    .eq("shop_id", shopId)
    .in("action_type", ["send_sms", "send_email"])
    .in("status", ["pending", "edit_requested"])
    .eq("payload->>customer_id", customerId)
    .limit(1)
  // Unreadable: wait for the next run rather than risk a second message.
  return Boolean(error) || (data?.length ?? 0) > 0
}

/** #1 — lead created ≥5 min ago, nothing outbound since. Speed is the point. */
async function sweepNewLeadInstant(
  supabase: SupabaseClient,
  shop: SweepShop,
  config: AutomationConfig,
  now: Date
): Promise<[number, number]> {
  if (!canText(shop)) return [0, 0]
  const newest = new Date(now.getTime() - NEW_LEAD_WAIT_MINUTES * 60_000).toISOString()
  const oldest = new Date(now.getTime() - NEW_LEAD_MAX_AGE_HOURS * 3_600_000).toISOString()
  const { data } = await supabase
    .from("leads")
    .select("id, customer_id, customer_name, phone, created_at, status")
    .eq("shop_id", shop.id)
    .eq("status", "new")
    .gte("created_at", oldest)
    .lte("created_at", newest)
    .limit(50)
  const leads =
    (data as { id: string; customer_id: string | null; customer_name: string; phone: string; created_at: string }[] | null) ??
    []

  let acted = 0
  for (const lead of leads) {
    if (!lead.phone?.trim()) continue
    // "No contact": no outbound interaction to this customer since the lead
    // landed. Leads without a customer link check nothing — better to text
    // once than to go silent (dedupe still guarantees once).
    if (lead.customer_id) {
      const { count } = await supabase
        .from("interactions")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop.id)
        .eq("customer_id", lead.customer_id)
        .eq("role", "gradia")
        .gte("occurred_at", lead.created_at)
      if ((count ?? 0) > 0) continue
      if (await hasOpenDraft(supabase, shop.id, lead.customer_id)) continue
    }
    const body = renderTemplate(config.template, {
      customer_name: firstName(lead.customer_name),
      shop_name: shop.name,
    })
    const outcome = await runAutomationForTarget(supabase, shop, config, {
      customerId: lead.customer_id,
      leadId: lead.id,
      toPhone: lead.phone,
      customerName: lead.customer_name,
      body,
      triggerRef: `lead:${lead.id}`,
      reason: "New lead — instant reply",
      category: "transactional",
    })
    if (outcome.ok && !outcome.status.startsWith("skipped")) acted += 1
  }
  return [leads.length, acted]
}

/**
 * A lead we answered who went quiet before there was a quote: days 1, 3 and 7. The quote follow-ups own the ones with
 * a quote. By text only the first is part of answering them; the later two need their yes to offers, or go by email.
 */
async function sweepLeadChase(supabase: SupabaseClient, shop: SweepShop, config: AutomationConfig, now: Date): Promise<[number, number]> {
  const { data } = await supabase
    .from("leads").select("id, customer_id, customer_name, created_at, customers(id, name, phone, email)")
    .eq("shop_id", shop.id).eq("status", "new").is("quote_id", null)
    .lte("created_at", new Date(now.getTime() - LEAD_CHASE_DAYS[0] * DAY_MS).toISOString())
    .gte("created_at", new Date(now.getTime() - LEAD_CHASE_MAX_DAYS * DAY_MS).toISOString())
    .order("created_at", { ascending: false }).limit(200)
  const leads = (data as unknown as { id: string; customer_id: string | null; created_at: string; customers: (RoutePerson & { name: string | null }) | null }[] | null) ?? []
  let acted = 0
  for (const lead of leads) {
    if (!lead.customers || !lead.customer_id) continue
    const days = (now.getTime() - Date.parse(lead.created_at)) / DAY_MS
    const touch = LEAD_CHASE_DAYS.findLastIndex((d) => days >= d)
    const { data: ours, error } = await supabase
      .from("interactions").select("occurred_at").eq("shop_id", shop.id).eq("customer_id", lead.customer_id).eq("role", "gradia").gte("occurred_at", lead.created_at)
      .order("occurred_at", { ascending: false }).limit(1).maybeSingle()
    if (error) continue
    const last = (ours as { occurred_at: string } | null)?.occurred_at
    // Written to in the last day already, or they answered: leave them be.
    if (last && now.getTime() - Date.parse(last) < DAY_MS) continue
    if (await wroteSince(supabase, shop.id, lead.customer_id, last ?? new Date(Date.parse(lead.created_at) + 60_000).toISOString())) continue
    const staged = await followUp(
      supabase, shop, config, lead.customers,
      { sms: touch === 0 ? "service" : "marketing", email: "service" },
      config.template !== catalogDefault("lead_chase") ? config.template : LEAD_CHASE_COPY[touch],
      { customer_name: firstName(lead.customers.name), shop_name: shop.name },
      { leadId: lead.id, triggerRef: `chase:${lead.id}:touch${touch + 1}`, reason: `Lead check-in ${touch + 1} of 3` }
    )
    if (staged) acted += 1
  }
  return [leads.length, acted]
}

/** #2 — recent call we didn't take, no text since. */
async function sweepMissedCallTextback(
  supabase: SupabaseClient,
  shop: SweepShop,
  config: AutomationConfig,
  now: Date
): Promise<[number, number]> {
  if (!canText(shop)) return [0, 0]
  const oldest = new Date(now.getTime() - MISSED_CALL_MAX_AGE_HOURS * 3_600_000).toISOString()
  const { data } = await supabase
    .from("call_records")
    .select("id, customer_id, ended_reason, duration_seconds, started_at")
    .eq("shop_id", shop.id)
    .gte("started_at", oldest)
    .limit(50)
  const records =
    (data as {
      id: string
      customer_id: string | null
      ended_reason: string | null
      duration_seconds: number | null
      started_at: string | null
    }[] | null) ?? []

  let acted = 0
  const missed = records.filter(looksLikeMissedCall)
  for (const rec of missed) {
    if (!rec.customer_id) continue
    const { data: cust } = await supabase
      .from("customers")
      .select("id, name, phone")
      .eq("id", rec.customer_id)
      .maybeSingle()
    const customer = cust as { id: string; name: string | null; phone: string | null } | null
    if (!customer?.phone) continue
    // Skip when we've texted them since the call.
    const { count } = await supabase
      .from("interactions")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", shop.id)
      .eq("customer_id", customer.id)
      .eq("role", "gradia")
      .eq("channel", "sms")
      .gte("occurred_at", rec.started_at ?? oldest)
    if ((count ?? 0) > 0) continue
    if (await hasOpenDraft(supabase, shop.id, customer.id)) continue

    const body = renderTemplate(config.template, {
      customer_name: firstName(customer.name),
      shop_name: shop.name,
    })
    const outcome = await runAutomationForTarget(supabase, shop, config, {
      customerId: customer.id,
      toPhone: customer.phone,
      customerName: customer.name,
      body,
      triggerRef: `call:${rec.id}`,
      callRecordId: rec.id,
      reason: "Missed call — text back",
      category: "transactional",
    })
    if (outcome.ok && !outcome.status.startsWith("skipped")) acted += 1
  }
  return [missed.length, acted]
}

/** #3 — 2d/5d/12d after a quote went quiet, escalating copy. Also drives
 *  the pipeline stage move through the existing exported sweep. */
async function sweepQuoteFollowup(
  supabase: SupabaseClient,
  shop: SweepShop,
  config: AutomationConfig,
  now: Date
): Promise<[number, number]> {
  // Stage move first (quote_sent past its timer → follow_up).
  await advanceQuoteFollowUps(supabase, { shopId: shop.id, now })

  const { data } = await supabase
    .from("quotes")
    .select("*, customers(id, name, phone, email)")
    .eq("shop_id", shop.id)
    .in("status", ["sent", "viewed"])
    .gte("sent_at", new Date(now.getTime() - QUOTE_FOLLOWUP_MAX_DAYS * DAY_MS).toISOString())
    .order("sent_at", { ascending: false })
    .limit(200)
  const quotes =
    (data as (QuoteRow & { customers: { id: string; name: string | null; phone: string | null; email: string | null } | null })[] | null) ??
    []

  const origin = publicOrigin()
  let acted = 0
  for (const quote of quotes) {
    // A nudge about a quote is no use without the way to open it.
    if (!quote.customers || !quote.sent_at || !quote.public_token || !origin) continue
    if (isQuoteExpired(quote.valid_until, now)) continue
    const daysSilent = (now.getTime() - Date.parse(quote.sent_at)) / DAY_MS
    // Highest due touch wins; trigger_ref per touch keeps it 3-max forever.
    let touch = -1
    for (let i = QUOTE_FOLLOWUP_DAYS.length - 1; i >= 0; i--) {
      if (daysSilent >= QUOTE_FOLLOWUP_DAYS[i]) {
        touch = i
        break
      }
    }
    if (touch < 0) continue
    // They answered. That is a conversation now, not a quiet quote.
    if (await wroteSince(supabase, shop.id, quote.customers.id, quote.sent_at)) continue

    const template =
      config.template !== catalogDefault("quote_followup")
        ? config.template // owner override applies to every touch
        : QUOTE_FOLLOWUP_COPY[touch]
    // They asked for this quote. The first check-in is part of answering them; by text, the
    // later nudges need their yes to offers, so without one those go by email.
    const staged = await followUp(
      supabase, shop, config, quote.customers,
      { sms: touch === 0 ? "service" : "marketing", email: "service" },
      template,
      { customer_name: firstName(quote.customers.name), shop_name: shop.name, quote_link: `${origin}${quotePath(quote.public_token)}` },
      { leadId: quote.lead_id, quoteId: quote.id, triggerRef: `quote:${quote.id}:touch${touch + 1}`, reason: `Quote follow-up ${touch + 1} of 3` }
    )
    if (staged) acted += 1
  }
  return [quotes.length, acted]
}

/** #4 — engaged leads silent for 21 days. */
async function sweepLeadRevival(
  supabase: SupabaseClient,
  shop: SweepShop,
  config: AutomationConfig,
  now: Date
): Promise<[number, number]> {
  const cutoff = new Date(now.getTime() - REVIVAL_SILENT_DAYS * DAY_MS).toISOString()
  const { data } = await supabase
    .from("leads")
    .select("id, customer_id, customer_name, created_at, customers(id, name, phone, email)")
    .eq("shop_id", shop.id)
    .in("status", ["new", "quoted"])
    .lt("created_at", cutoff)
    .gte("created_at", new Date(now.getTime() - REVIVAL_MAX_AGE_DAYS * DAY_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(200)
  const leads =
    (data as unknown as { id: string; customer_id: string | null; customer_name: string; customers: (RoutePerson & { name: string | null }) | null }[] | null) ?? []

  let acted = 0
  for (const lead of leads) {
    if (acted >= OFFERS_PER_RUN) break
    if (!lead.customers || !lead.customer_id) continue
    // "Had engaged": at least one inbound message ever.
    const { count: inbound } = await supabase
      .from("interactions")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", shop.id)
      .eq("customer_id", lead.customer_id)
      .eq("role", "customer")
    if ((inbound ?? 0) === 0) continue
    // "Silent 21d": nothing either direction in the window.
    const { count: recent } = await supabase
      .from("interactions")
      .select("id", { count: "exact", head: true })
      .eq("shop_id", shop.id)
      .eq("customer_id", lead.customer_id)
      .gte("occurred_at", cutoff)
    if ((recent ?? 0) > 0) continue

    const staged = await followUp(
      supabase, shop, config, lead.customers,
      { sms: "marketing", email: "marketing" },
      config.template,
      { customer_name: firstName(lead.customer_name), shop_name: shop.name },
      { leadId: lead.id, triggerRef: `revival:${lead.id}`, reason: "Lead revival — 3 weeks quiet" }
    )
    if (staged) acted += 1
  }
  return [leads.length, acted]
}

/** Completed-job events from the timeline (written by advanceJobStatus). */
async function completedEvents(
  supabase: SupabaseClient,
  shopId: string,
  sinceIso: string
): Promise<{ appointmentId: string; customerId: string | null; occurredAt: string }[]> {
  const { data } = await supabase
    .from("interactions")
    .select("customer_id, occurred_at, metadata")
    .eq("shop_id", shopId)
    .eq("metadata->>kind", "job_status")
    .eq("metadata->>to", "completed")
    .gte("occurred_at", sinceIso)
    .limit(100)
  return (
    (data as { customer_id: string | null; occurred_at: string; metadata: Record<string, unknown> }[] | null) ?? []
  )
    .map((r) => ({
      appointmentId: String(r.metadata?.appointment_id ?? ""),
      customerId: r.customer_id,
      occurredAt: r.occurred_at,
    }))
    .filter((r) => r.appointmentId)
}

type CompletedEvent = Awaited<ReturnType<typeof completedEvents>>[number]

/** #7 — thanks + aftercare right after Complete. */
async function sweepJobCompleted(
  supabase: SupabaseClient,
  shop: SweepShop,
  config: AutomationConfig,
  events: CompletedEvent[]
): Promise<[number, number]> {
  let acted = 0
  for (const evt of events) {
    const target = await completedTarget(supabase, shop, evt)
    if (!target) continue
    const staged = await followUp(supabase, shop, config, target.person, { sms: "service", email: "service" }, config.template, target.vars, {
      triggerRef: `completed:${evt.appointmentId}`,
      appointmentId: evt.appointmentId,
      reason: "Job completed — thanks + care",
    })
    if (staged) acted += 1
  }
  return [events.length, acted]
}

/** #8 — the neutral review ask, delay-tunable, needs a review link. */
async function sweepReviewRequest(
  supabase: SupabaseClient,
  shop: SweepShop,
  config: AutomationConfig,
  completed: CompletedEvent[],
  now: Date
): Promise<[number, number]> {
  const reviewLink = getReviewLink({ settings: shop.settings })
  if (!reviewLink) return [0, 0] // nothing to link to — skip entirely

  const delayHours =
    typeof config.config.delay_hours === "number" && config.config.delay_hours > 0
      ? config.config.delay_hours
      : REVIEW_DELAY_HOURS_DEFAULT
  const dueBefore = now.getTime() - delayHours * 3_600_000
  const events = completed.filter((e) => Date.parse(e.occurredAt) <= dueBefore)
  let acted = 0
  for (const evt of events) {
    const target = await completedTarget(supabase, shop, evt)
    if (!target) continue
    // By text this needs their yes to offers. By email it is about the job they just had,
    // and carries the unsubscribe link. Everyone gets the same words either way.
    const staged = await followUp(supabase, shop, config, target.person, { sms: "marketing", email: "service" }, config.template, { ...target.vars, review_link: reviewLink }, {
      triggerRef: `review:${evt.appointmentId}`,
      appointmentId: evt.appointmentId,
      reason: "Review request",
    })
    if (staged) acted += 1
  }
  return [events.length, acted]
}

/** #9 — the next visit is due, from the date set when the last job was completed. */
async function sweepServiceDue(
  supabase: SupabaseClient,
  shop: SweepShop,
  config: AutomationConfig,
  now: Date
): Promise<[number, number]> {
  const [vehiclesRes, servicesRes, upcomingRes] = await Promise.all([
    supabase.from("vehicles").select("id, maintenance_schedule, customers(id, name, phone, email)").eq("shop_id", shop.id).not("maintenance_schedule", "eq", "[]").limit(1000),
    supabase.from("services").select("id, name").eq("shop_id", shop.id),
    supabase.from("appointments").select("customer_id").eq("shop_id", shop.id).gte("scheduled_at", now.toISOString()).limit(1000),
  ])
  if (vehiclesRes.error || servicesRes.error || upcomingRes.error) return [0, 0]
  const names = new Map(((servicesRes.data as { id: string; name: string }[] | null) ?? []).map((v) => [v.id, v.name]))
  const booked = new Set(((upcomingRes.data as { customer_id: string | null }[] | null) ?? []).map((a) => a.customer_id))
  const vehicles = (vehiclesRes.data as unknown as { id: string; maintenance_schedule: unknown; customers: (RoutePerson & { name: string | null }) | null }[] | null) ?? []
  const from = now.getTime() - SERVICE_DUE_LATE_DAYS * DAY_MS
  const until = now.getTime() + SERVICE_DUE_AHEAD_DAYS * DAY_MS

  let considered = 0
  let acted = 0
  for (const vehicle of vehicles) {
    if (acted >= OFFERS_PER_RUN) break
    if (!vehicle.customers || booked.has(vehicle.customers.id) || !Array.isArray(vehicle.maintenance_schedule)) continue
    const due = (vehicle.maintenance_schedule as MaintenanceEntry[])
      .filter((e) => names.has(e?.service_id) && Date.parse(e?.next_due_at) >= from && Date.parse(e?.next_due_at) <= until)
      .sort((a, b) => Date.parse(a.next_due_at) - Date.parse(b.next_due_at))[0]
    if (!due) continue
    considered += 1
    const service = names.get(due.service_id)!
    const staged = await followUp(
      supabase, shop, config, vehicle.customers,
      { sms: "marketing", email: "marketing" },
      config.template,
      { customer_name: firstName(vehicle.customers.name), shop_name: shop.name, services: service },
      { triggerRef: `due:${vehicle.id}:${due.service_id}:${due.next_due_at.slice(0, 10)}`, reason: `${service} is due` }
    )
    if (staged) acted += 1
  }
  return [considered, acted]
}

async function completedTarget(
  supabase: SupabaseClient,
  shop: SweepShop,
  evt: { appointmentId: string; customerId: string | null }
): Promise<{ person: RoutePerson & { name: string | null }; vars: Record<string, string> } | null> {
  if (!evt.customerId) return null
  const [{ data: person }, { data: appt }] = await Promise.all([
    supabase.from("customers").select("id, name, phone, email").eq("shop_id", shop.id).eq("id", evt.customerId).maybeSingle(),
    supabase.from("appointments").select("service_name, external_id").eq("shop_id", shop.id).eq("id", evt.appointmentId).maybeSingle(),
  ])
  // A job from the shop's other software gets its thank-you and review request there, not twice.
  if (!person || (appt as { external_id: string | null } | null)?.external_id) return null
  const customer = person as RoutePerson & { name: string | null }
  return {
    person: customer,
    vars: {
      customer_name: firstName(customer.name),
      shop_name: shop.name,
      services: (appt as { service_name: string | null } | null)?.service_name ?? "detail",
    },
  }
}

function firstName(name: string | null | undefined): string {
  return (name ?? "").trim().split(/\s+/)[0] || "there"
}

const AUTOMATION_CATALOG_DEFAULTS = new Map(
  AUTOMATION_CATALOG.map((e) => [e.key, e.defaultTemplate])
)

function catalogDefault(key: AutomationCatalogKey): string {
  return AUTOMATION_CATALOG_DEFAULTS.get(key) ?? ""
}
