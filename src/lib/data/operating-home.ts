import { goesOutAlone, type RunnableCard } from "@/lib/data/run-status"
import { isWorking } from "@/lib/run-mode"
import "server-only"

import { unstable_rethrow } from "next/navigation"

import { getChannelReadiness } from "@/app/actions/channel-readiness"
import { readActivityFeed, type ActivityFeedItem } from "@/lib/data/activity"
import { loadOperationsQueueForCurrentShop } from "@/lib/data/operations-queue"
import type { ChannelKey, ChannelReadiness } from "@/lib/channel-readiness"
import {
  ACCEPTED_WINDOW_DAYS,
  acceptedWithoutBooking,
  buildAttention,
  buildBooked,
  buildOpenQuotes,
  buildToday,
  callSwitch,
  customerActionPermission,
  pastUnfinishedJobs,
  WRAP_UP_DAYS,
  type AcceptedQuoteRow,
  type Amount,
  type AttentionAction,
  type AttentionView,
  type CallSwitchView,
  type HomeShop,
  type JobRow,
  type LinkedQuote,
  type OpenQuoteRow,
  type PastJob,
  type PastJobRow,
  type PermissionView,
  type TodayJob,
} from "@/lib/operating-home"
import { UNFINISHED } from "@/lib/jobs"
import { shopDate, shopDay, shopWeek } from "@/lib/shop-day"
import { readShopTimeZone } from "@/lib/shop-time-zone"
import { requireShop } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"
import type { CrmStage } from "@/lib/types/database"
import { describeVehicle } from "@/lib/vehicles"

export type OperatingHome = {
  observedAt: string
  zone: string
  zoneFallback: boolean
  /** "Pacific Time": every Home day and time is on this clock. */
  zoneLabel: string
  /** False while the zone is the unconfirmed default (or unreadable). */
  zoneConfirmed: boolean
  attention: AttentionView
  callsToday: number | null
  today: { total: number; open: TodayJob[] } | null
  /** Past visits still open. Null when unread, which shows nothing rather than an all-clear. */
  wrapUp: PastJob[] | null
  booked: { all: Amount; fromCalls: Amount | null } | null
  openQuotes: Amount | null
  channels: Record<ChannelKey, ChannelReadiness> | null
  agent: { calls: CallSwitchView; permission: PermissionView; practice: boolean } | null
  activity: { items: ActivityFeedItem[]; incomplete: boolean } | null
}

/** PostgREST returns at most this many rows; a full page means "there may be more". */
const ROW_LIMIT = 1000

const JOB_COLUMNS =
  "id, scheduled_at, duration_minutes, service_name, confirmed_at, status, quote_id, pending_action_id, quoted_amount_cents, internal_note, vehicle_id, customer:customers(name)"

async function settled<R>(label: string, read: PromiseLike<R>): Promise<R | null> {
  try {
    return await read
  } catch (err) {
    unstable_rethrow(err) // auth redirects are control flow, not a failed read
    console.error(`[data/operating-home] ${label} failed:`, err)
    return null
  }
}

type Result<T> = { data: T | null; error: unknown }
function rows<T>(label: string, result: Result<unknown> | null): T[] | null {
  if (!result || result.error) {
    if (result?.error) console.error(`[data/operating-home] ${label} query failed:`, result.error)
    return null
  }
  return (result.data as T[] | null) ?? []
}

/**
 * Everything Operating Home shows, for the signed-in owner's active shop. Reads
 * only, through the session client (RLS) plus the existing owner-gated readiness
 * action. Each source fails on its own: a broken read is `null` for that panel
 * and never blanks or zeroes the rest.
 */
export async function loadOperatingHome(now: Date = new Date()): Promise<OperatingHome> {
  const shop = await requireShop()
  const db = await createClient()
  const shopRes = await settled(
    "shop",
    db
      .from("shops")
      .select("timezone, settings, plan, tier, voice_addon, voice_live, simulation_mode, run_mode")
      .eq("id", shop.id)
      .maybeSingle()
  )
  const shopRow = shopRes && !shopRes.error ? (shopRes.data as HomeShop | null) : null
  const tz = readShopTimeZone(shopRow)
  const { zone, fallback } = tz
  const day = shopDay(now, zone)
  const week = shopWeek(now, zone)

  const [queue, jobsRes, callsRes, quotesRes, acceptedRes, autopilotRes, readiness, activity, pastRes] = await Promise.all([
    settled("queue", loadOperationsQueueForCurrentShop({ limit: 20 })),
    settled(
      "jobs",
      db
        .from("appointments")
        .select(JOB_COLUMNS)
        .eq("shop_id", shop.id)
        .gte("scheduled_at", week.start.toISOString())
        .lt("scheduled_at", week.end.toISOString())
        .order("scheduled_at", { ascending: true })
        .limit(ROW_LIMIT)
    ),
    settled(
      "calls",
      db
        .from("call_records")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop.id)
        .gte("created_at", day.start.toISOString())
        .lt("created_at", day.end.toISOString())
    ),
    settled(
      "quotes",
      db
        .from("quotes")
        .select("id, total_cents, is_range, valid_until")
        .eq("shop_id", shop.id)
        .in("status", ["sent", "viewed"])
        .limit(ROW_LIMIT)
    ),
    settled(
      "accepted quotes",
      db
        .from("quotes")
        .select("id, lead_id, total_cents, is_range, line_items, responded_at, customers(name)")
        .eq("shop_id", shop.id)
        .eq("status", "accepted")
        .gte("responded_at", new Date(now.getTime() - ACCEPTED_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString())
        .order("responded_at", { ascending: false })
        .limit(ROW_LIMIT)
    ),
    settled(
      "automations",
      db
        .from("automations")
        .select("id", { count: "exact", head: true })
        .eq("shop_id", shop.id)
        .eq("enabled", true)
        .eq("mode", "autopilot")
    ),
    settled("readiness", getChannelReadiness()),
    settled("activity", readActivityFeed(8)),
    settled(
      "past jobs",
      db
        .from("appointments")
        .select("id, scheduled_at, duration_minutes, service_name, internal_note, status, customer:customers(name)")
        .eq("shop_id", shop.id)
        .in("status", [...UNFINISHED])
        // The shop's other software says when its own jobs are done.
        .is("external_id", null)
        .gte("scheduled_at", new Date(now.getTime() - WRAP_UP_DAYS * 24 * 60 * 60 * 1000).toISOString())
        .lt("scheduled_at", now.toISOString())
        .limit(ROW_LIMIT)
    ),
  ])

  const jobs = rows<JobRow>("jobs", jobsRes)
  const pastJobs = rows<PastJobRow>("past jobs", pastRes)
  const openQuoteRows = rows<OpenQuoteRow>("quotes", quotesRes)
  const todayIds = (jobs ?? [])
    .filter((j) => Date.parse(j.scheduled_at) >= day.start.getTime() && Date.parse(j.scheduled_at) < day.end.getTime())
    .map((j) => j.id)
  const ids = (values: (string | null | undefined)[]) => [...new Set(values.filter((v): v is string => Boolean(v)))]
  const quoteIds = ids((jobs ?? []).map((j) => j.quote_id))
  const actionIds = ids((jobs ?? []).map((j) => j.pending_action_id))
  const vehicleIds = ids((jobs ?? []).filter((j) => todayIds.includes(j.id)).map((j) => j.vehicle_id))
  const queueActionIds =
    queue?.status === "ready"
      ? ids(queue.items.flatMap((i) => i.sources.map((s) => (s.kind === "pending_action" ? s.id : null))))
      : []
  const acceptedRows = rows<AcceptedQuoteRow>("accepted quotes", acceptedRes)
  const acceptedIds = ids((acceptedRows ?? []).map((q) => q.id))
  const acceptedLeadIds = ids((acceptedRows ?? []).map((q) => q.lead_id))
  const none = Promise.resolve({ data: [], error: null } as Result<unknown>)

  // One follow-up batch; every read stays tenant-scoped and bounded by the ids above.
  const [queueActionsRes, decisionsRes, linkedQuotesRes, callActionsRes, vehiclesRes, assignmentsRes, membersRes, bookingCardsRes, quoteJobsRes, leadJobsRes, quoteLeadsRes] = await Promise.all([
    queueActionIds.length
      ? settled("queue actions", db.from("pending_actions").select("id, action_type, status, payload, run_attempts, run_note").eq("shop_id", shop.id).in("id", queueActionIds))
      : none,
    // The decision log's "why" for exactly these proposals. Missing rows mean no line, never an invented one.
    queueActionIds.length
      ? settled("decisions", db.from("action_decisions").select("pending_action_id, because").eq("shop_id", shop.id).in("pending_action_id", queueActionIds))
      : none,
    quoteIds.length
      ? settled("linked quotes", db.from("quotes").select("id, total_cents, is_range").eq("shop_id", shop.id).in("id", quoteIds))
      : none,
    actionIds.length
      ? settled("call actions", db.from("pending_actions").select("id").eq("shop_id", shop.id).in("id", actionIds).not("payload->>vapi_call_id", "is", null))
      : none,
    vehicleIds.length
      ? settled("vehicles", db.from("vehicles").select("id, year, make, model, color").eq("shop_id", shop.id).in("id", vehicleIds))
      : none,
    todayIds.length
      ? settled("assignments", db.from("shop_assignments").select("member_id, appointment_id").eq("shop_id", shop.id).in("appointment_id", todayIds))
      : none,
    todayIds.length
      ? settled("members", db.from("shop_memberships").select("id, display_name").eq("shop_id", shop.id).eq("active", true))
      : none,
    // Whether an accepted quote is already being booked, is booked, or was settled by hand.
    acceptedIds.length
      ? settled("booking cards", db.from("pending_actions").select("payload").eq("shop_id", shop.id).eq("action_type", "book_appointment").in("status", ["pending", "edit_requested"]).limit(ROW_LIMIT))
      : none,
    acceptedIds.length
      ? settled("quote jobs", db.from("appointments").select("lead_id, quote_id").eq("shop_id", shop.id).in("quote_id", acceptedIds))
      : none,
    acceptedLeadIds.length
      ? settled("lead jobs", db.from("appointments").select("lead_id, quote_id").eq("shop_id", shop.id).in("lead_id", acceptedLeadIds))
      : none,
    acceptedLeadIds.length
      ? settled("quote leads", db.from("leads").select("id, stage").eq("shop_id", shop.id).in("id", acceptedLeadIds))
      : none,
  ])

  const queueActions = rows<AttentionAction & RunnableCard>("queue actions", queueActionsRes)
  // While Gradia is on, what it finishes by itself is not on the owner's list.
  const alone = new Set(isWorking(shopRow) ? (queueActions ?? []).filter(goesOutAlone).map((a) => a.id) : [])
  const ownersQueue = queue?.status === "ready" ? { ...queue, items: queue.items.filter((i) => !i.sources.some((s) => s.kind === "pending_action" && alone.has(s.id))) } : queue
  const decisions = rows<{ pending_action_id: string; because: string }>("decisions", decisionsRes)
  const linkedQuotes = rows<LinkedQuote>("linked quotes", linkedQuotesRes)
  const callActions = rows<{ id: string }>("call actions", callActionsRes)

  const bookingCards = rows<{ payload: Record<string, unknown> | null }>("booking cards", bookingCardsRes)
  const quoteJobs = rows<{ lead_id: string | null; quote_id: string | null }>("quote jobs", quoteJobsRes)
  const leadJobs = rows<{ lead_id: string | null; quote_id: string | null }>("lead jobs", leadJobsRes)
  const quoteLeads = rows<{ id: string; stage: CrmStage | null }>("quote leads", quoteLeadsRes)
  // One unread part could hide a booking that exists, so then nothing is claimed.
  const accepted =
    acceptedRows && bookingCards && quoteJobs && leadJobs && quoteLeads
      ? acceptedWithoutBooking(acceptedRows, { cards: bookingCards, jobs: [...quoteJobs, ...leadJobs], leads: quoteLeads })
      : null

  // Labels only: a missing vehicle or assignee is simply not shown.
  const vehicles = new Map<string, string>()
  type Vehicle = { id: string; year: number | null; make: string | null; model: string | null; color: string | null }
  for (const v of rows<Vehicle>("vehicles", vehiclesRes) ?? []) {
    const label = describeVehicle({ ...v, color: null } as Parameters<typeof describeVehicle>[0])
    if (label) vehicles.set(v.id, label)
  }
  const memberName = new Map(
    (rows<{ id: string; display_name: string | null }>("members", membersRes) ?? []).map((m) => [m.id, m.display_name])
  )
  const assignees = new Map<string, string>()
  for (const a of rows<{ member_id: string; appointment_id: string | null }>("assignments", assignmentsRes) ?? []) {
    const name = memberName.get(a.member_id)?.trim()
    if (a.appointment_id && name) assignees.set(a.appointment_id, name)
  }

  const channels = readiness?.ok ? readiness.channels : null
  const countOf = (res: { count: number | null; error: unknown } | null) => (res && !res.error ? res.count : null)

  return {
    observedAt: now.toISOString(),
    zone,
    zoneFallback: fallback,
    zoneLabel: tz.label,
    zoneConfirmed: tz.confirmed,
    attention: ownersQueue
      ? buildAttention(
          ownersQueue,
          queueActions && new Map(queueActions.map((a) => [a.id, a])),
          zone,
          decisions && new Map(decisions.map((d) => [d.pending_action_id, d.because])),
          accepted
        )
      : { status: "unavailable" },
    callsToday: countOf(callsRes),
    today: jobs && jobs.length < ROW_LIMIT ? buildToday(jobs, day, { vehicles, assignees }) : null,
    wrapUp: pastJobs && pastUnfinishedJobs(pastJobs, now),
    // A truncated or half-read week is not a total.
    booked:
      jobs && jobs.length < ROW_LIMIT && linkedQuotes
        ? buildBooked(
            jobs,
            week,
            new Map(linkedQuotes.map((q) => [q.id, q])),
            callActions && new Set(callActions.map((a) => a.id))
          )
        : null,
    openQuotes:
      openQuoteRows && openQuoteRows.length < ROW_LIMIT ? buildOpenQuotes(openQuoteRows, shopDate(now, zone)) : null,
    channels,
    agent: shopRow
      ? {
          calls: callSwitch(shopRow, channels?.calls ?? null),
          permission: customerActionPermission(shopRow, countOf(autopilotRes)),
          practice: shopRow.simulation_mode === true,
        }
      : null,
    activity,
  }
}
