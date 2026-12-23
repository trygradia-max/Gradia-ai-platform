import type { AgentSummaryDto, StepStatus } from "@/lib/agent-os/definition-dto"
import type { SetupReadiness, SetupStepId } from "@/lib/setup-readiness"
import { STRINGS } from "@/lib/strings"
import type { PendingActionType } from "@/lib/types/database"

/**
 * The owner's path to a first lead: set up -> configure the Gradia Agent -> test ->
 * activate -> prove one real lead workflow. A pure projection over facts other
 * modules already own; it adds no readiness truth of its own:
 *
 *   shop       the Setup checklist's own profile, hours/services and starting-point steps
 *   configure  a governed agent with a saved, immutable revision (`/agents` home DTO)
 *   test       the builder's own `steps.test` for that revision (trusted evaluator evidence);
 *              an activated revision passed the activation gate, which requires that evidence
 *   activate   the agent's active revision pointer and lifecycle
 *   prove      an approved next step whose recorded result belongs to a real (non-demo) lead:
 *              the lead its record names or, where that record has no lead column, the one
 *              lead of its customer. A lead and an unrelated approval never add up to proof
 *
 * Configured, tested, active and proven are separate claims and never promoted into
 * one another. An unreadable source is `unknown`: not done, not missing. Approved is
 * not delivered; nothing here claims a provider outcome.
 */

const T = STRINGS.pages.setup.journey

export type JourneyStageId = "shop" | "follow_ups" | "configure" | "test" | "activate" | "prove"
export type JourneyState = "done" | "needs_you" | "attention" | "not_yet" | "unknown"

export type JourneyAction = { label: string; href: string }

export type JourneyStage = {
  id: JourneyStageId
  /** 1-based position on the path. */
  n: number
  title: string
  state: JourneyState
  badge: string
  detail: string
  /** Why this stage matters and what happens next. Only on the current stage. */
  body: string | null
  /** The one place to act. Only on the current stage. */
  action: JourneyAction | null
}

export type SetupJourney = {
  stages: JourneyStage[]
  /** The first stage that is not done; null once the first lead is proven. */
  current: JourneyStageId | null
  /** The single primary action for the page: the current stage's action. */
  next: JourneyAction | null
  summary: string
}

export type AgentFacts =
  | { status: "unavailable" }
  | {
      status: "ok"
      canManage: boolean
      /** The agent the path follows (see `pickFocusAgent`); null when none is governed yet. */
      focus: AgentSummaryDto | null
      /** The builder's `steps.test` for the focus agent's latest revision; null when not read. */
      focusTest: StepStatus | "unavailable" | null
    }

export type ProofFacts = {
  /** Real (non-demo) leads on file; null when the read failed or could not be proven complete. */
  realLeads: number | null
  /** An approved next step's recorded result is tied to one real lead; null when that could not be fully checked. */
  proven: boolean | null
  /** Proposals waiting for a decision; null when unread. */
  waiting: number | null
  /** Real inquiries with no lead yet, and the newest one's page. Null when none or unread; nothing is claimed either way. */
  inquiry?: { count: number; href: string } | null
}

/** Follow-ups switched on, of all there are; null when unread. Reminders come on by default, so
 *  `chosen` is whether the owner switched on the ones that chase open quotes. */
export type FollowUpFacts = { on: number | null; total: number; chosen: boolean }

/** With `followUps`, the path is shop -> follow-ups -> first lead, and no agent has to be built. */
export type JourneyFacts = { agents: AgentFacts; proof: ProofFacts; followUps?: FollowUpFacts }

/**
 * The agent the path follows. Only governed agents count: a legacy agent has no
 * immutable revision, so it cannot be tested or activated through the governed path.
 * Active first, then one that was activated and stopped, then the most recently
 * saved definition, then an agent with no definition yet.
 */
export function pickFocusAgent(agents: readonly AgentSummaryDto[]): AgentSummaryDto | null {
  const governed = agents.filter((a) => a.governance === "governed")
  return (
    governed.find((a) => a.lifecycle === "active" && a.activeRevision) ??
    governed.find((a) => a.activeRevision) ??
    [...governed]
      .filter((a) => a.latestRevision)
      .sort((a, b) => Date.parse(b.latestRevision!.createdAt) - Date.parse(a.latestRevision!.createdAt))[0] ??
    governed[0] ??
    null
  )
}

/** The builder deep link for one agent and step; the builder validates both again. */
export function builderHref(agentId: string, step?: "test" | "activate"): string {
  return `/agents/build?agent=${encodeURIComponent(agentId)}${step ? `&step=${step}` : ""}`
}

// ---------- Stage evidence ----------

type Evidence =
  | { kind: "done"; detail: string }
  | { kind: "todo" | "attention"; detail: string; body: string; action: JourneyAction }
  | { kind: "unknown"; detail: string; action: JourneyAction }
  /** Not reachable yet because an earlier stage has nothing for it to work on. */
  | { kind: "blocked"; detail: string }

const SHOP_STEPS: readonly SetupStepId[] = ["profile", "hours_services", "starting_point"]

function shopEvidence(readiness: SetupReadiness): Evidence {
  const steps = readiness.groups.flatMap((g) => g.steps).filter((s) => SHOP_STEPS.includes(s.id))
  const open = steps.filter((s) => s.state !== "complete")
  if (open.length === 0) return { kind: "done", detail: T.shop.done }
  const detail = T.shop.missing(open.map((s) => s.title.toLowerCase()).join(", "))
  const actionable = open.find((s) => s.state !== "unknown" && s.hold)
  if (actionable?.hold) {
    return { kind: "todo", detail, body: T.shop.body, action: { label: actionable.hold.action, href: actionable.hold.href } }
  }
  const unread = open.find((s) => s.hold) ?? null
  return {
    kind: "unknown",
    detail: T.shop.unknown,
    action: unread?.hold ? { label: unread.hold.action, href: unread.hold.href } : { label: T.checkAgain, href: "/setup" },
  }
}

const agentsUnknown: Evidence = { kind: "unknown", detail: T.configure.unknown, action: { label: T.openAgents, href: "/agents" } }

function configureEvidence(agents: AgentFacts): Evidence {
  if (agents.status !== "ok") return agentsUnknown
  const { focus, canManage } = agents
  if (focus?.latestRevision) return { kind: "done", detail: T.configure.done(focus.name, focus.latestRevision.revision) }
  if (!canManage) {
    return { kind: "todo", detail: focus ? T.configure.noRevision(focus.name) : T.configure.none, body: T.ownerOnly, action: { label: T.openAgents, href: "/agents" } }
  }
  return focus
    ? { kind: "todo", detail: T.configure.noRevision(focus.name), body: T.configure.body, action: { label: T.configure.continue, href: builderHref(focus.agentId) } }
    : { kind: "todo", detail: T.configure.none, body: T.configure.body, action: { label: T.configure.create, href: "/agents/build" } }
}

function testEvidence(agents: AgentFacts): Evidence {
  if (agents.status !== "ok") return agentsUnknown
  const { focus, focusTest, canManage } = agents
  if (!focus?.latestRevision) return { kind: "blocked", detail: T.test.waiting }
  // Activation requires a passing trusted evaluation of the exact revision it binds.
  if (focus.activeRevision) return { kind: "done", detail: T.test.activeDone(focus.activeRevision.revision) }
  const rev = focus.latestRevision.revision
  const action = canManage ? { label: T.test.action(rev), href: builderHref(focus.agentId, "test") } : { label: T.openAgents, href: "/agents" }
  switch (focusTest) {
    case "complete":
      return { kind: "done", detail: T.test.done(rev) }
    case "attention":
      return { kind: "attention", detail: T.test.failed(rev), body: canManage ? T.test.failedBody : T.ownerOnly, action: canManage ? { ...action, label: T.test.review } : action }
    case "incomplete":
    case "blocked":
      return { kind: "todo", detail: T.test.untested(rev), body: canManage ? T.test.body : T.ownerOnly, action }
    default:
      return { kind: "unknown", detail: T.test.unknown, action: { label: T.openAgents, href: "/agents" } }
  }
}

function activateEvidence(agents: AgentFacts, tested: boolean): Evidence {
  if (agents.status !== "ok") return agentsUnknown
  const { focus, canManage } = agents
  if (!focus?.latestRevision) return { kind: "blocked", detail: T.activate.waiting }
  if (focus.activeRevision && focus.lifecycle === "active") return { kind: "done", detail: T.activate.done(focus.activeRevision.revision) }
  const openAgent = { label: T.activate.openAgent, href: `/agents/${encodeURIComponent(focus.agentId)}` }
  if (focus.lifecycle === "paused" || focus.lifecycle === "blocked") {
    return { kind: "attention", detail: T.activate[focus.lifecycle], body: T.activate.heldBody, action: openAgent }
  }
  if (!tested) return { kind: "blocked", detail: T.activate.waiting }
  return canManage
    ? { kind: "todo", detail: T.activate.ready(focus.latestRevision.revision), body: T.activate.body, action: { label: T.activate.action, href: builderHref(focus.agentId, "activate") } }
    : { kind: "todo", detail: T.activate.ready(focus.latestRevision.revision), body: T.ownerOnly, action: { label: T.openAgents, href: "/agents" } }
}

function proveEvidence({ realLeads, proven, waiting, inquiry }: ProofFacts): Evidence {
  if (proven) return { kind: "done", detail: T.prove.done }
  if (realLeads === null || proven === null) {
    return { kind: "unknown", detail: T.prove.unknown, action: { label: T.prove.openPipeline, href: "/customers" } }
  }
  if (realLeads === 0 && inquiry) {
    return { kind: "todo", detail: T.prove.inquiry(inquiry.count), body: T.prove.inquiryBody, action: { label: T.prove.openInquiry, href: inquiry.href } }
  }
  if (realLeads === 0) {
    return { kind: "todo", detail: T.prove.noLead, body: T.prove.noLeadBody, action: { label: T.prove.addLead, href: "/customers" } }
  }
  if (waiting !== null && waiting > 0) {
    return { kind: "todo", detail: T.prove.waiting(waiting), body: T.prove.waitingBody, action: { label: T.prove.openApprovals, href: "/approvals" } }
  }
  return { kind: "todo", detail: T.prove.noResult, body: T.prove.noResultBody, action: { label: T.prove.openPipeline, href: "/customers" } }
}

function followUpEvidence({ on, total, chosen }: FollowUpFacts): Evidence {
  const action = { label: T.followUps.action, href: "/settings#automations" }
  if (on === null) return { kind: "unknown", detail: T.followUps.unknown, action }
  const detail = T.followUps.count(on, total)
  return chosen ? { kind: "done", detail } : { kind: "todo", detail, body: T.followUps.body, action }
}

// ---------- The path ----------

export function buildSetupJourney(readiness: SetupReadiness, facts: JourneyFacts): SetupJourney {
  const shop = shopEvidence(readiness)
  const configure = configureEvidence(facts.agents)
  const test = testEvidence(facts.agents)
  const activate = activateEvidence(facts.agents, test.kind === "done")
  const prove = proveEvidence(facts.proof)
  const ordered: [JourneyStageId, Evidence][] = facts.followUps
    ? [["shop", shop], ["follow_ups", followUpEvidence(facts.followUps)], ["prove", prove]]
    : [["shop", shop], ["configure", configure], ["test", test], ["activate", activate], ["prove", prove]]

  let current: JourneyStageId | null = null
  const stages = ordered.map(([id, ev], i): JourneyStage => {
    const base = { id, n: i + 1, title: T.stages[id], body: null, action: null }
    if (ev.kind === "done") return { ...base, state: "done", badge: T.badge.done, detail: ev.detail }
    if (current === null) {
      current = id
      if (ev.kind === "unknown") return { ...base, state: "unknown", badge: T.badge.unknown, detail: ev.detail, body: T.unknownBody, action: ev.action }
      // A stage with nothing to work on cannot be the first open stage; the earlier
      // stage it waits on would be open. Kept total so a bad input never renders blank.
      if (ev.kind === "blocked") return { ...base, state: "not_yet", badge: T.badge.not_yet, detail: ev.detail }
      const state = ev.kind === "attention" ? "attention" : "needs_you"
      return { ...base, state, badge: T.badge[state], detail: ev.detail, body: ev.body, action: ev.action }
    }
    // Past the current stage: say what is on record, offer nothing to do yet.
    if (ev.kind === "unknown") return { ...base, state: "unknown", badge: T.badge.unknown, detail: ev.detail }
    return { ...base, state: "not_yet", badge: T.badge.not_yet, detail: ev.detail }
  })

  const open = stages.find((s) => s.id === current) ?? null
  const unknown = stages.some((s) => s.state === "unknown")
  return {
    stages,
    current,
    next: open?.action ?? null,
    summary: [open ? T.summary(open.n, stages.length, open.title) : T.summaryDone, unknown ? T.summaryUnknown : null]
      .filter(Boolean)
      .join(" "),
  }
}

// ---------- Evidence filters (shared with the loader, pure for tests) ----------

/** Rows are demo work when they carry the seed's explicit markers, or belong to a demo customer. */
export type DemoMarkers = { demoCustomerIds: ReadonlySet<string> }

export type LeadEvidenceRow = { id: string; customer_id: string | null; source: string | null; customer_name: string | null }
/** An approved action with a recorded result. The last four fields are read from its payload. */
export type ResultEvidenceRow = {
  id: string
  action_type: PendingActionType
  result_id: string
  decided_at: string | null
  smoke: string | null
  source: string | null
  lead_id: string | null
  quote_id: string | null
}

const isDemoCustomer = (id: string | null, m: DemoMarkers) => id !== null && m.demoCustomerIds.has(id)

export function isRealLead(row: LeadEvidenceRow, m: DemoMarkers): boolean {
  return row.source !== "demo" && !(row.customer_name ?? "").startsWith("SMOKE:") && !isDemoCustomer(row.customer_id, m)
}

export function isRealResult(row: Pick<ResultEvidenceRow, "smoke" | "source">): boolean {
  return row.smoke !== "true" && row.source !== "demo"
}

/**
 * How many rows of one bounded page are real. A full page with none real cannot
 * prove "none", so it is unknown (null), never zero.
 */
export function countReal<R>(rows: readonly R[] | null, isReal: (row: R) => boolean, pageSize: number): number | null {
  if (rows === null) return null
  const real = rows.filter(isReal).length
  return real === 0 && rows.length >= pageSize ? null : real
}

// ---------- Which lead an approved result belongs to ----------

/**
 * The record each next step's `result_id` points at, as the approval executor writes it
 * (`lib/approvals.ts`). An action that is not listed is never proof: `create_lead`,
 * `resolve_customer` and `record_interaction` file who wrote in or what was reported, and
 * `cancel_appointment` deletes the record its result names.
 */
const RESULT_RECORD: Partial<Record<PendingActionType, "quote" | "lead" | "appointment" | "interaction" | "customer">> = {
  create_quote: "quote",
  // The lead it booked. A booking that kept no lead records its appointment, which matches no lead.
  book_appointment: "lead",
  reschedule_appointment: "appointment",
  send_sms: "interaction",
  send_email: "interaction",
  add_note: "interaction",
  update_customer: "customer",
}
export const NEXT_STEP_ACTIONS = Object.keys(RESULT_RECORD) as PendingActionType[]

type OnLead = { id: string; lead_id: string | null; customer_id: string | null }
export type ProofLeadRow = LeadEvidenceRow & { quote_id: string | null; created_at: string }
/** The records the results point at, and every lead they name or whose customer they name. */
export type ProofRecords = {
  quotes: readonly OnLead[]
  appointments: readonly OnLead[]
  interactions: readonly { id: string; customer_id: string | null }[]
  leads: readonly ProofLeadRow[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** Distinct well-formed ids. A malformed payload id names nothing and must not fail the read of the rest. */
const ids = (values: (string | null | undefined)[]) => [...new Set(values.filter((v): v is string => Boolean(v && UUID.test(v))))]
const resultsOf = (rows: readonly ResultEvidenceRow[], record: string) => rows.filter((r) => RESULT_RECORD[r.action_type] === record)

/** The records to read first: the ones the results point at. */
export function proofRecordIds(rows: readonly ResultEvidenceRow[]) {
  const interactions = resultsOf(rows, "interaction")
  return {
    quotes: ids([...resultsOf(rows, "quote").map((r) => r.result_id), ...interactions.map((r) => r.quote_id)]),
    appointments: ids(resultsOf(rows, "appointment").map((r) => r.result_id)),
    interactions: ids(interactions.map((r) => r.result_id)),
  }
}

/** Then the leads: by id where one is named, and all leads of a customer where only the customer is. */
export function proofLeadIds(rows: readonly ResultEvidenceRow[], records: Omit<ProofRecords, "leads">) {
  return {
    leads: ids([
      ...resultsOf(rows, "lead").map((r) => r.result_id),
      ...resultsOf(rows, "interaction").map((r) => r.lead_id),
      ...[...records.quotes, ...records.appointments].map((r) => r.lead_id),
    ]),
    customers: ids([...resultsOf(rows, "customer").map((r) => r.result_id), ...records.interactions.map((r) => r.customer_id)]),
  }
}

/** What one result durably points at; null when its record is gone, unlinked or names two leads. */
function resultLink(row: ResultEvidenceRow, rec: ProofRecords): { leadId: string | null; customerId: string | null } | null {
  // A quote is on a lead only when both point at each other, the decision record's own rule.
  const quoteLead = (q: OnLead) => (q.lead_id && rec.leads.some((l) => l.id === q.lead_id && l.quote_id === q.id) ? q.lead_id : null)
  switch (RESULT_RECORD[row.action_type]) {
    case "quote": {
      const quote = rec.quotes.find((q) => q.id === row.result_id)
      const leadId = quote ? quoteLead(quote) : null
      return quote && leadId ? { leadId, customerId: quote.customer_id } : null
    }
    case "appointment": {
      const job = rec.appointments.find((a) => a.id === row.result_id)
      return job?.lead_id ? { leadId: job.lead_id, customerId: job.customer_id } : null
    }
    case "lead":
      return { leadId: row.result_id, customerId: null }
    case "customer":
      return { leadId: null, customerId: row.result_id }
    case "interaction": {
      const entry = rec.interactions.find((i) => i.id === row.result_id)
      if (!entry) return null
      // Messages and notes have no lead column; the approved proposal may name the lead or its quote.
      let leadId = row.lead_id
      if (row.quote_id) {
        const quote = rec.quotes.find((q) => q.id === row.quote_id)
        if (!quote) return null
        if (quote.lead_id) {
          const onLead = quoteLead(quote)
          if (!onLead || (leadId && leadId !== onLead)) return null
          leadId = onLead
        }
      }
      return { leadId, customerId: entry.customer_id }
    }
    default:
      return null
  }
}

/** Does this approved result belong to one real lead? Only by recorded ids: never by name, phone or recency. */
export function provesLead(row: ResultEvidenceRow, rec: ProofRecords, m: DemoMarkers): boolean {
  if (!isRealResult(row)) return false
  const link = resultLink(row, rec)
  if (!link || isDemoCustomer(link.customerId, m)) return false
  if (link.leadId) {
    const lead = rec.leads.find((l) => l.id === link.leadId)
    if (!lead || !isRealLead(lead, m)) return false
    return !lead.customer_id || !link.customerId || lead.customer_id === link.customerId
  }
  if (!link.customerId) return false
  const [lead, ...others] = rec.leads.filter((l) => l.customer_id === link.customerId)
  // Two leads for one customer: nothing on record says which one this step was for.
  if (!lead || others.length > 0 || !isRealLead(lead, m)) return false
  // Dates only ever rule this out: a decision made before the lead existed was not its next step.
  return Date.parse(row.decided_at ?? "") >= Date.parse(lead.created_at)
}

/** Null when any source was unread, or when a full page holds no proof: later results were not checked. */
export function leadProven(rows: readonly ResultEvidenceRow[] | null, rec: ProofRecords | null, m: DemoMarkers | null, pageSize: number): boolean | null {
  if (!rows || !rec || !m) return null
  if (rows.some((r) => provesLead(r, rec, m))) return true
  return rows.length >= pageSize ? null : false
}
