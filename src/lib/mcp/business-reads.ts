/**
 * What an owner's own assistant (Muse, Claude, ChatGPT or another agent) reads to answer
 * questions about the shop. Read-only. Every query names the shop because the caller uses
 * the service client, and every number is one Gradia can trace: a job without a recorded
 * price is counted as unpriced, never estimated.
 */
import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod"

import { findBiTool } from "@/lib/bi-tools"
import type { QuoteLineItem } from "@/lib/types/database"

const DAY_MS = 86_400_000
const ROW_CAP = 1000
const DONE = ["completed", "paid", "closed"] as const

function rows<T>(result: { data: unknown; error: { message: string } | null }, what: string): T[] {
  // A failed read must never look like an empty shop.
  if (result.error) throw new Error(`${what} could not be read`)
  return (result.data as T[] | null) ?? []
}

type Job = {
  id: string
  customer_id: string | null
  service_name: string | null
  scheduled_at: string
  status: string | null
  quoted_amount_cents: number | null
  quote_id: string | null
}
type JobQuote = { id: string; total_cents: number; is_range: boolean; line_items: QuoteLineItem[] | null }
export type ServiceResult = { service: string; jobs: number; value_cents: number; share_percent: number | null }

/** A booked price, or the linked quote's exact total. A range is not a price. */
export function jobValue(job: Job, quote: JobQuote | undefined): number | null {
  if (job.quoted_amount_cents !== null && job.quoted_amount_cents > 0) return job.quoted_amount_cents
  return quote && !quote.is_range && quote.total_cents > 0 ? quote.total_cents : null
}

/** Job value by service. A job with several services is listed under their joined names. */
export function summarizeJobs(jobs: Job[], quotes: Map<string, JobQuote>) {
  const by = new Map<string, { jobs: number; value: number }>()
  let total = 0
  let unpriced = 0
  for (const job of jobs) {
    const quote = job.quote_id ? quotes.get(job.quote_id) : undefined
    const value = jobValue(job, quote)
    if (value === null) unpriced += 1
    const named = (quote?.line_items ?? []).map((l) => l.name?.trim()).filter(Boolean).join(" + ")
    const service = job.service_name?.trim() || named || "Service not recorded"
    const entry = by.get(service) ?? { jobs: 0, value: 0 }
    by.set(service, { jobs: entry.jobs + 1, value: entry.value + (value ?? 0) })
    total += value ?? 0
  }
  const by_service: ServiceResult[] = [...by]
    .map(([service, s]) => ({ service, jobs: s.jobs, value_cents: s.value, share_percent: total > 0 ? Math.round((s.value / total) * 100) : null }))
    .sort((a, b) => b.value_cents - a.value_cents || b.jobs - a.jobs)
  return { jobs: jobs.length, total_value_cents: total, jobs_without_a_price: unpriced, by_service }
}

export const jobResultsSchema = {
  from: z.iso.datetime({ offset: true }).describe("Start of the period, with offset."),
  to: z.iso.datetime({ offset: true }).describe("End of the period, with offset. Not included."),
  include: z.enum(["finished", "booked"]).default("finished").describe("finished: work marked complete. booked: every job scheduled in the period, done or not."),
}
export async function jobResults(db: SupabaseClient, shopId: string, input: { from: string; to: string; include: "finished" | "booked" }) {
  const from = new Date(input.from), to = new Date(input.to)
  if (!(from < to) || to.getTime() - from.getTime() > 400 * DAY_MS) throw new Error("Choose a period of up to 400 days")
  let query = db
    .from("appointments")
    .select("id, customer_id, service_name, scheduled_at, status, quoted_amount_cents, quote_id")
    .eq("shop_id", shopId)
    .gte("scheduled_at", from.toISOString())
    .lt("scheduled_at", to.toISOString())
  if (input.include === "finished") query = query.in("status", [...DONE])
  const jobs = rows<Job>(await query.order("scheduled_at", { ascending: true }).limit(ROW_CAP + 1), "Jobs")
  if (jobs.length > ROW_CAP) throw new Error("Too many jobs in that period. Choose a shorter one")
  const ids = [...new Set(jobs.map((j) => j.quote_id).filter((id): id is string => id !== null))]
  const quotes = new Map<string, JobQuote>()
  for (let i = 0; i < ids.length; i += 100) {
    const page = rows<JobQuote>(await db.from("quotes").select("id, total_cents, is_range, line_items").eq("shop_id", shopId).in("id", ids.slice(i, i + 100)), "Quotes")
    for (const q of page) quotes.set(q.id, q)
  }
  return {
    period: { from: from.toISOString(), to: to.toISOString() },
    include: input.include,
    ...summarizeJobs(jobs, quotes),
    meaning: "Value is the price agreed for each job, by scheduled date. It is not money collected, and it leaves out jobs without a recorded price.",
  }
}

type Inquiry = { id: string; channel: string; last_received_at: string }
/**
 * The owner's morning in one read: what waits on them, what's booked, who needs attention.
 * `lead_workflows` is closed to signed-in sessions, so a caller holding the owner's own session passes `readInquiries`.
 */
export async function dailyBrief(db: SupabaseClient, shopId: string, now: Date = new Date(), readInquiries?: () => Promise<Inquiry[]>) {
  const [shop, waiting, inquiries, jobs, accepted, hot, cold] = await Promise.all([
    db.from("shops").select("name, timezone").eq("id", shopId).maybeSingle(),
    db.from("pending_actions").select("id, action_type, payload, created_at").eq("shop_id", shopId).in("status", ["pending", "edit_requested"]).order("created_at", { ascending: true }).limit(25),
    readInquiries
      ? readInquiries()
      : db.from("lead_workflows").select("id, channel, last_received_at").eq("shop_id", shopId).eq("state", "identity_review").order("last_received_at", { ascending: true }).limit(25).then((r) => rows<Inquiry>(r, "Inquiries")),
    db.from("appointments").select("id, customer_id, service_name, scheduled_at, status, duration_minutes").eq("shop_id", shopId).gte("scheduled_at", new Date(now.getTime() - DAY_MS).toISOString()).lt("scheduled_at", new Date(now.getTime() + 7 * DAY_MS).toISOString()).order("scheduled_at", { ascending: true }).limit(50),
    db.from("quotes").select("id, customer_id, total_cents, responded_at").eq("shop_id", shopId).eq("status", "accepted").order("responded_at", { ascending: true }).limit(25),
    findBiTool("top_heat_leads")!.handler(db, shopId, {}),
    findBiTool("cold_leads")!.handler(db, shopId, { limit: 10 }),
  ])
  if (shop.error || !shop.data) throw new Error("Shop could not be read")
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : null)
  return {
    shop: shop.data.name as string,
    time_zone: (shop.data.timezone as string | null) ?? "not set: ask the owner before stating clock times",
    now: now.toISOString(),
    waiting_for_approval: rows<{ id: string; action_type: string; payload: Record<string, unknown>; created_at: string }>(waiting, "Approvals").map((a) => ({
      id: a.id, type: a.action_type, for: text(a.payload.customer_name), why: text(a.payload.reason), message: text(a.payload.body), waiting_since: a.created_at,
    })),
    new_inquiries_to_review: inquiries,
    jobs_yesterday_through_next_7_days: rows(jobs, "Jobs"),
    accepted_quotes_without_a_booking: rows(accepted, "Quotes"),
    hottest_leads: hot,
    leads_gone_cold: cold,
  }
}

export const customerFileSchema = {
  customer_id: z.uuid(),
  history_limit: z.number().int().min(1).max(100).default(40),
}
/** One person's whole file. History has no age limit: a customer from last year is still known. */
export async function customerFile(db: SupabaseClient, shopId: string, input: { customer_id: string; history_limit: number }) {
  const mine = (table: string, columns: string) => db.from(table).select(columns).eq("shop_id", shopId).eq("customer_id", input.customer_id)
  const customer = await db.from("customers").select("id, name, phone, email, created_at, do_not_contact, sms_opted_out_at").eq("shop_id", shopId).eq("id", input.customer_id).maybeSingle()
  if (customer.error) throw new Error("Customer could not be read")
  if (!customer.data) return { found: false as const }
  const [vehicles, leads, quotes, jobs, history] = await Promise.all([
    mine("vehicles", "id, year, make, model, color, size_class").limit(20),
    mine("leads", "id, status, stage, car_info, pin_notes, created_at").order("created_at", { ascending: false }).limit(20),
    mine("quotes", "id, status, total_cents, is_range, line_items, sent_at, responded_at, created_at").order("created_at", { ascending: false }).limit(20),
    mine("appointments", "id, service_name, scheduled_at, status, quoted_amount_cents").order("scheduled_at", { ascending: false }).limit(20),
    mine("interactions", "channel, role, content, occurred_at").order("occurred_at", { ascending: false }).limit(input.history_limit),
  ])
  return {
    found: true as const,
    customer: customer.data,
    vehicles: rows(vehicles, "Vehicles"),
    leads: rows(leads, "Leads"),
    quotes: rows(quotes, "Quotes"),
    jobs: rows(jobs, "Jobs"),
    newest_messages_first: rows<{ content: string }>(history, "History").map((m) => ({ ...m, content: m.content.slice(0, 1500) })),
  }
}

export const listLeadsSchema = {
  view: z.enum(["newest", "hottest", "cold"]).default("newest"),
  limit: z.number().int().min(1).max(20).default(10),
}
const LEAD_VIEWS = { newest: "recent_leads", hottest: "top_heat_leads", cold: "cold_leads" } as const
export const listLeads = (db: SupabaseClient, shopId: string, input: { view: keyof typeof LEAD_VIEWS; limit: number }) =>
  findBiTool(LEAD_VIEWS[input.view])!.handler(db, shopId, { limit: input.limit })

export const findPersonSchema = { query: z.string().min(1).max(120).describe("Name, part of a name, or phone digits") }
export const findPerson = (db: SupabaseClient, shopId: string, input: { query: string }) => findBiTool("find_person")!.handler(db, shopId, input)
