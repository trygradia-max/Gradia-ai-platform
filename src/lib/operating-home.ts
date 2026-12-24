import { isWorking } from "@/lib/run-mode"
import { readAutonomy } from "@/lib/autonomy"
import { proposalNote, readQuoteProposal } from "@/lib/proposal-view"
import type { ChannelReadiness } from "@/lib/channel-readiness"
import { hasAutopilot } from "@/lib/entitlements"
import type { OperationsQueueItem } from "@/lib/operations-queue"
import type { OperationsQueuePage } from "@/lib/operations-queue-reader"
import { formatShortDate, formatTime, inWindow, type Window } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import type { AppointmentRow, CrmStage, JobStatus, PendingActionRow, QuoteRow, ShopRow } from "@/lib/types/database"

/**
 * Operating Home read model. Pure projections over rows already read for one
 * authorized shop: no I/O, no authority, no execution. A failed source becomes
 * `null`/"unavailable" and never a zero, an empty list or an all-clear.
 */

const T = STRINGS.pages.home

// ---------- Visits nobody closed out ----------

export type PastJob = { id: string; scheduledAt: string; customerName: string | null; serviceName: string | null }
export type PastJobRow = Pick<AppointmentRow, "id" | "scheduled_at" | "duration_minutes" | "service_name" | "internal_note" | "status"> & { customer: { name: string | null } | null }
/** How far back Home asks. Older ones stay on the calendar. */
export const WRAP_UP_DAYS = 14

/** Jobs whose finish time has passed, newest first. Blocked time is not a job. */
export function pastUnfinishedJobs(rows: PastJobRow[], now: Date): PastJob[] {
  return rows
    .filter((j) => j.internal_note !== "[block-time]" && Date.parse(j.scheduled_at) + (j.duration_minutes ?? 90) * 60_000 <= now.getTime())
    .sort((a, b) => Date.parse(b.scheduled_at) - Date.parse(a.scheduled_at))
    .map((j) => ({ id: j.id, scheduledAt: j.scheduled_at, customerName: j.customer?.name ?? null, serviceName: j.service_name }))
}

// ---------- Needs your attention ----------

export type AttentionKind = "unconfirmed" | "conflict" | "accepted" | "unchecked" | "edit" | "approval" | "identity" | "unfiled"

export type AttentionItem = {
  key: string
  kind: AttentionKind
  title: string
  detail: string
  action: string
  href: string
  /** Another source record for the same work (an intake behind an approval). */
  also: { label: string; href: string } | null
  observedAt: string
  /** Why it matters: the decision log's own sentence ("why"), else what was written
   *  down with the proposal ("noted"). Null when neither exists; never generated. */
  why: { label: string; text: string } | null
  /** What Gradia proposes, or the next step for an exception. Derived from the
   *  action type and its stored fields only. */
  next: { label: string; text: string } | null
}

/** Only the columns the attention list needs; the payload stays server-side. */
export type AttentionAction = Pick<PendingActionRow, "id" | "action_type" | "status" | "payload">

const RANK: Record<AttentionKind, number> = { unconfirmed: 0, conflict: 1, accepted: 2, unchecked: 3, edit: 4, approval: 5, identity: 6, unfiled: 6 }

function text(value: unknown, max = 60): string | null {
  if (typeof value !== "string") return null
  const t = value.replace(/\s+/g, " ").trim()
  if (!t) return null
  return t.length <= max ? t : `${t.slice(0, max).trimEnd()}…`
}

type StagedAvailability = { conflicts?: unknown; error?: unknown; failure?: unknown; calendar?: unknown }

function stagedAvailability(action: AttentionAction): "conflict" | "unchecked" | null {
  if (action.action_type !== "book_appointment" && action.action_type !== "reschedule_appointment") return null
  const a = action.payload?.availability as StagedAvailability | null | undefined
  if (!a || typeof a !== "object") return null
  if (a.error === true || a.failure) return "unchecked"
  if (Array.isArray(a.conflicts) && a.conflicts.length > 0) return "conflict"
  return a.calendar === "unchecked" ? "unchecked" : null
}

function actionDetail(action: AttentionAction, zone: string): string {
  const p = action.payload ?? {}
  const when = text(p.iso_start_time) ?? text(p.new_iso_start_time)
  const at = when && Number.isFinite(Date.parse(when)) ? `${formatShortDate(when, zone)}, ${formatTime(when, zone)}` : null
  return (
    [
      text(p.customer_name, 40),
      text(p.car_info, 40),
      text(p.service, 40),
      action.action_type === "create_quote" ? text(readQuoteProposal(p).services.join(", "), 48) : null,
      at,
      action.action_type === "send_email" ? text(p.subject, 48) : null,
    ]
      .filter(Boolean)
      .join(" · ") || T.attention.noDetail
  )
}

const next = (text: string) => ({ label: T.attention.nextStep, text })

/** The change approving would make, said plainly. A quote names its services. */
function proposal(type: AttentionAction["action_type"], action: AttentionAction | null): { label: string; text: string } {
  const services = type === "create_quote" && action ? readQuoteProposal(action.payload).services : []
  return {
    label: T.attention.proposes,
    text: services.length ? T.attention.proposalQuote(text(services.join(", "), 80) ?? "") : T.attention.proposal[type],
  }
}

function why(action: AttentionAction | null, reasons: Map<string, string> | null): AttentionItem["why"] {
  if (!action) return null
  const logged = text(reasons?.get(action.id), 160)
  if (logged) return { label: T.attention.why, text: logged }
  const noted = text(proposalNote(action.action_type, action.payload), 160)
  return noted ? { label: T.attention.noted, text: noted } : null
}

function toAttention(
  item: OperationsQueueItem,
  actions: Map<string, AttentionAction> | null,
  zone: string,
  reasons: Map<string, string> | null
): AttentionItem {
  const source = item.sources.find((s) => s.kind === "pending_action") ?? item.sources[0]
  const intake = item.sources.find((s) => s.kind === "intake_workflow")
  const base = { key: item.workKey, observedAt: item.observedAt, href: source.href }
  const also =
    intake && intake !== source ? { label: T.attention.alsoIntake, href: intake.href } : null

  if (source.kind === "intake_workflow" && source.step === "pipeline") {
    return { ...base, also, kind: "unfiled", title: T.attention.unfiledTitle, detail: T.attention.unfiledDetail, action: T.attention.open, why: null, next: next(T.attention.next.unfiled) }
  }
  if (source.kind === "intake_workflow") {
    return { ...base, also, kind: "identity", title: T.attention.identityTitle, detail: T.attention.identityDetail, action: T.attention.open, why: null, next: next(T.attention.next.identity) }
  }
  const action = actions?.get(source.id) ?? null
  const detail = action ? actionDetail(action, zone) : T.attention.noDetail
  const because = why(action, reasons)
  if (item.state === "outcome_unconfirmed") {
    return { ...base, also, kind: "unconfirmed", title: T.attention.unconfirmedTitle[source.actionType], detail, action: T.attention.check, why: because, next: next(T.attention.next.unconfirmed) }
  }
  const availability = action ? stagedAvailability(action) : null
  if (availability === "conflict") {
    return { ...base, also, kind: "conflict", title: T.attention.conflictTitle, detail, action: T.attention.resolve, why: because, next: next(T.attention.next.conflict) }
  }
  if (availability === "unchecked") {
    return { ...base, also, kind: "unchecked", title: T.attention.uncheckedTitle, detail, action: T.attention.review, why: because, next: next(T.attention.next.unchecked) }
  }
  const draft = source.actionType === "send_sms" || source.actionType === "send_email"
  return {
    ...base,
    also,
    kind: action?.status === "edit_requested" ? "edit" : "approval",
    title: T.attention.approvalTitle[source.actionType],
    detail,
    action: draft ? T.attention.reviewDraft : T.attention.review,
    why: because,
    next: proposal(source.actionType, action),
  }
}

// ---------- Accepted, not booked ----------

/** A quote answered longer ago than this is left to the Quotes list. */
export const ACCEPTED_WINDOW_DAYS = 30

export type AcceptedQuoteRow = Pick<QuoteRow, "id" | "lead_id" | "total_cents" | "is_range" | "line_items"> & {
  responded_at: string
  customers: { name: string | null } | null
}

/**
 * Quotes a customer accepted that nobody has put on the calendar. One with a booking card
 * waiting is already in the queue. One with a job, or whose lead the owner moved to Booked
 * or Lost, is settled.
 */
export function acceptedWithoutBooking(
  quotes: AcceptedQuoteRow[],
  links: {
    cards: { payload: Record<string, unknown> | null }[]
    jobs: { lead_id: string | null; quote_id: string | null }[]
    leads: { id: string; stage: CrmStage | null }[]
  }
): AttentionItem[] {
  const named = new Set<unknown>(
    [...links.cards.flatMap((c) => [c.payload?.quote_id, c.payload?.lead_id]), ...links.jobs.flatMap((j) => [j.quote_id, j.lead_id])].filter(Boolean)
  )
  for (const lead of links.leads) if (lead.stage === "booked" || lead.stage === "lost") named.add(lead.id)
  return quotes
    .filter((q) => !named.has(q.id) && !(q.lead_id && named.has(q.lead_id)))
    .map((q) => ({
      key: `quote:${q.id}`,
      kind: "accepted" as const,
      title: T.attention.acceptedTitle,
      detail: [text(q.customers?.name, 40), q.is_range ? null : formatCents(q.total_cents), text((q.line_items ?? []).map((l) => l.name).filter(Boolean).join(", "), 48)]
        .filter(Boolean)
        .join(" · "),
      action: T.attention.book,
      href: `/customers/bookings/new?quote=${q.id}`,
      also: null,
      observedAt: q.responded_at,
      why: null,
      next: next(T.attention.next.accepted),
    }))
}

export type AttentionView =
  | { status: "unavailable" }
  | {
      status: "ready"
      items: AttentionItem[]
      /** More authorized work exists beyond this loaded window. */
      hasMore: boolean
      conflicts: number
      unconfirmed: number
      /** Accepted by the customer, with no booking. Null when that could not be read. */
      accepted: number | null
      approvals: number
      identity: number
      /** Linked to a customer, but with no lead on the board. */
      unfiled: number
    }

export function buildAttention(
  queue: OperationsQueuePage,
  actions: Map<string, AttentionAction> | null,
  zone: string,
  /** Decision-log sentences by action id; null when they could not be read. */
  reasons: Map<string, string> | null = null,
  /** Accepted quotes with no booking; null when they could not be read. */
  accepted: AttentionItem[] | null = []
): AttentionView {
  if (queue.status === "unavailable") return { status: "unavailable" }
  const items = queue.items
    .map((item) => toAttention(item, actions, zone, reasons))
    .concat(accepted ?? [])
    .sort((a, b) => RANK[a.kind] - RANK[b.kind] || b.observedAt.localeCompare(a.observedAt) || a.key.localeCompare(b.key))
  const count = (...kinds: AttentionKind[]) => items.filter((i) => kinds.includes(i.kind)).length
  return {
    status: "ready",
    items,
    hasMore: queue.hasMore,
    conflicts: count("conflict"),
    unconfirmed: count("unconfirmed"),
    accepted: accepted && count("accepted"),
    approvals: count("conflict", "unchecked", "edit", "approval"),
    identity: count("identity"),
    unfiled: count("unfiled"),
  }
}

/** "4", or "20+" when the loaded window is not all of the work. */
export function attentionCount(view: AttentionView): string | null {
  return view.status === "ready" ? `${view.items.length}${view.hasMore ? "+" : ""}` : null
}

// ---------- Today ----------

export type JobRow = Pick<
  AppointmentRow,
  "id" | "scheduled_at" | "duration_minutes" | "service_name" | "confirmed_at" | "status" | "quote_id" | "pending_action_id" | "quoted_amount_cents" | "internal_note" | "vehicle_id"
> & { customer: { name: string | null } | null }

const DONE: ReadonlySet<JobStatus> = new Set(["completed", "paid", "closed"])
export const BLOCK_TIME_NOTE = "[block-time]"

export type TodayJob = {
  id: string
  scheduledAt: string
  durationMinutes: number | null
  status: JobStatus
  customerName: string | null
  vehicle: string | null
  serviceName: string | null
  assignee: string | null
}

export function jobStatus(row: Pick<JobRow, "status" | "confirmed_at">): JobStatus {
  const s = row.status ?? "booked"
  return s === "booked" && row.confirmed_at ? "confirmed" : s
}

export function buildToday(
  rows: JobRow[],
  day: Window,
  labels: { vehicles: Map<string, string>; assignees: Map<string, string> }
): { total: number; open: TodayJob[] } {
  const jobs = rows.filter((r) => r.internal_note !== BLOCK_TIME_NOTE && inWindow(r.scheduled_at, day))
  return {
    total: jobs.length,
    open: jobs
      .map((r) => ({
        id: r.id,
        scheduledAt: r.scheduled_at,
        durationMinutes: r.duration_minutes,
        status: jobStatus(r),
        customerName: r.customer?.name?.trim() || null,
        vehicle: (r.vehicle_id && labels.vehicles.get(r.vehicle_id)) || null,
        serviceName: r.service_name?.trim() || null,
        assignee: labels.assignees.get(r.id) ?? null,
      }))
      .filter((j) => !DONE.has(j.status))
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt)),
  }
}

// ---------- Financial impact ----------

/** `cents: null` means no amount was ever recorded. It is not zero dollars. */
export type Amount = { cents: number | null; count: number; priced: number }

export type LinkedQuote = { id: string; total_cents: number; is_range: boolean }
export type OpenQuoteRow = LinkedQuote & { valid_until: string | null }

function amount(values: (number | null)[]): Amount {
  const priced = values.filter((v): v is number => v !== null)
  return {
    count: values.length,
    priced: priced.length,
    cents: values.length === 0 ? 0 : priced.length === 0 ? null : priced.reduce((s, v) => s + v, 0),
  }
}

/**
 * Scheduled value of the week's jobs: the amount recorded on the job, otherwise
 * the total of the exact quote linked to it. A range quote has no single value,
 * so it counts as unpriced. Nothing is estimated from the service menu.
 */
export function buildBooked(
  rows: JobRow[],
  week: Window,
  quotes: Map<string, LinkedQuote>,
  callActionIds: Set<string> | null
): { all: Amount; fromCalls: Amount | null } {
  const jobs = rows.filter((r) => r.internal_note !== BLOCK_TIME_NOTE && inWindow(r.scheduled_at, week))
  const value = (r: JobRow): number | null => {
    if (typeof r.quoted_amount_cents === "number") return r.quoted_amount_cents
    const q = r.quote_id ? quotes.get(r.quote_id) : undefined
    return q && !q.is_range ? q.total_cents : null
  }
  return {
    all: amount(jobs.map(value)),
    fromCalls: callActionIds
      ? amount(jobs.filter((r) => r.pending_action_id && callActionIds.has(r.pending_action_id)).map(value))
      : null,
  }
}

/** Quotes marked sent or viewed and still inside their own validity date. */
export function buildOpenQuotes(rows: OpenQuoteRow[], today: string): Amount {
  return amount(
    rows
      .filter((q) => !q.valid_until || q.valid_until >= today)
      .map((q) => (q.is_range ? null : q.total_cents))
  )
}

export function formatCents(cents: number): string {
  const whole = cents % 100 === 0
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  })
}

// ---------- Agent ----------

export type HomeShop = Pick<ShopRow, "timezone" | "settings" | "plan" | "voice_addon" | "tier" | "voice_live" | "simulation_mode"> & Partial<Pick<ShopRow, "run_mode">>

/**
 * What Gradia may do without asking, from the settings the executor reads.
 * `autopilot` is null when the automation switches could not be read: the
 * widest claim we can make then is that permission could not be checked.
 */
export type PermissionView = "approval_required" | "some_automatic" | "routine_alone" | "unknown"

export function customerActionPermission(shop: HomeShop, autopilot: number | null): PermissionView {
  if (isWorking(shop)) return "routine_alone"
  if (shop.run_mode) return "approval_required"
  const cfg = readAutonomy(shop)
  const widened =
    hasAutopilot(shop) &&
    (cfg.default === "autonomous" || Object.values(cfg.overrides).includes("autonomous"))
  if (widened || (autopilot ?? 0) > 0) return "some_automatic"
  return autopilot === null ? "unknown" : "approval_required"
}

/**
 * The calls switch, never proof that a call connects. "on" needs both the
 * owner's switch and every readiness check this code can make.
 */
export type CallSwitchView = "on" | "on_incomplete" | "off" | "unknown"

export function callSwitch(shop: Pick<HomeShop, "voice_live">, calls: ChannelReadiness | null): CallSwitchView {
  if (!shop.voice_live) return "off"
  if (!calls) return "unknown"
  return calls.state === "ready" ? "on" : "on_incomplete"
}
