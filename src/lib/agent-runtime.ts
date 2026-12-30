/**
 * Custom-agent runtime. Dispatches enabled agents matching their
 * cadence to recipe-specific executors. Recipes are coded handlers
 * with known semantics; the planner is constrained to pick from this
 * catalog when it emits a `recipe` block on the config.
 *
 * Only `lead_followup_sms` ships in this chunk. Future recipes plug
 * in alongside via `RECIPE_HANDLERS`.
 *
 * Every outbound recipe respects HITL — actions stage `send_sms` /
 * `send_email` pending_actions, never send directly.
 */

import { hasMailCredential } from "@/lib/google-access"
import { randomUUID } from "node:crypto"

import { servicePayload } from "@/lib/service-purpose"
import type { SupabaseClient } from "@supabase/supabase-js"

import { looksOptedOut, resolveFreeformAudience } from "@/lib/agent-audience"
import { parseAgentConfig } from "@/lib/agent-config-schema"
import { claimResumableRun, recoverStaleRuns } from "@/lib/agent-os/run-lifecycle"
import { serviceEffectChecks } from "@/lib/agent-os/pre-effect-checks"
import { resolveGovernedPlaybook } from "@/lib/agent-os/playbooks/registry"
import { runPlaybook, type RunOutcome } from "@/lib/agent-os/run-executor"
import {
  assertGovernedRunCurrent,
  claimScheduledAgentRun,
  finishScheduledAgentRun,
  loadGovernedAgentStates,
  markScheduledAgentRunUnknown,
  recordAgentRun,
  type TriggerSource,
} from "@/lib/agent-runs"
import { isAutonomyAllowed } from "@/lib/autonomy"
import { assessCommercialExecution, billingBlockedReason } from "@/lib/commercial-execution-gate"
import { isOverCreditLimit, recordUsage } from "@/lib/credits"
import { recordActionDecision } from "@/lib/decision-log"
import { buildDrafterGrounding } from "@/lib/drafting-context"
import { hasPackage2, isPaid } from "@/lib/entitlements"
import { getReviewLink } from "@/lib/review-link"
import {
  draftReviewRequestEmail,
  draftReviewRequestSms,
} from "@/lib/review-request"
import { recordApprovalResolution } from "@/lib/trust"
import { getPricing, priceUsage } from "@/lib/pricing"
import { findCustomerByChannel } from "@/lib/customers"
import { draftAppointmentReminderEmail } from "@/lib/email-drafter"
import { FEATURES } from "@/lib/features"
import { verifierPayloadFragment, verifyDraft } from "@/lib/draft-verifier"
import {
  draftAppointmentReminderSms,
  draftCustomSmsForCustomer,
} from "@/lib/sms-drafter"
import { bookingZone, formatDateTime } from "@/lib/shop-day"
import type {
  AgentConfig,
  AppointmentRow,
  CustomAgentRow,
  CustomerRow,
  FreeformPlan,
  LeadRow,
  PendingActionType,
  ServiceRow,
  ShopRow,
} from "@/lib/types/database"

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const MIN_GAP_MS: Record<"hourly" | "daily" | "weekly", number> = {
  hourly: 50 * 60 * 1000, // 50 min
  daily: 23 * HOUR_MS,
  weekly: 6 * DAY_MS,
}

export type AgentRunOutcome = {
  agentId: string
  agentName: string
  fired: boolean
  /** Why we didn't fire, when fired === false. */
  reason?: string
  /** Per-recipe counters (e.g., { proposed_sms: 3, skipped_already_contacted: 1 }). */
  stats?: Record<string, number>
  /** Pending action ids this run produced — surfaced as deep links in
   *  the run-history UI so operators can jump straight to the
   *  generated approvals. */
  pendingActionIds?: string[]
}

function isCadenceWindowOpen(
  schedule: AgentConfig["schedule"],
  now: Date
): { open: boolean; reason?: string } {
  if (!schedule) return { open: false, reason: "no schedule" }
  if (schedule.cadence === "hourly") return { open: true }
  const hour = now.getUTCHours()
  const expectedHour = schedule.hour_of_day ?? 14
  if (hour !== expectedHour) {
    return {
      open: false,
      reason: `hour ${hour} ≠ ${expectedHour} (UTC) — waits for window`,
    }
  }
  if (schedule.cadence === "weekly") {
    const expectedDow = schedule.day_of_week ?? 1
    if (now.getUTCDay() !== expectedDow) {
      return {
        open: false,
        reason: `weekday ${now.getUTCDay()} ≠ ${expectedDow} — wrong day`,
      }
    }
  }
  return { open: true }
}

function shouldFireOnSchedule(
  agent: CustomAgentRow,
  now: Date
): { fire: boolean; reason?: string } {
  const schedule = agent.config.schedule
  if (!schedule) return { fire: false, reason: "no schedule on config" }

  const window = isCadenceWindowOpen(schedule, now)
  if (!window.open) return { fire: false, reason: window.reason }

  if (agent.last_fired_at) {
    const elapsed = now.getTime() - new Date(agent.last_fired_at).getTime()
    if (elapsed < MIN_GAP_MS[schedule.cadence]) {
      return {
        fire: false,
        reason: `fired recently (${Math.round(elapsed / 60_000)}m ago)`,
      }
    }
  }
  return { fire: true }
}

/** Stable identity for one eligible UTC schedule window. The database unique
 * index turns this into the cross-instance dedupe key. Only call this after
 * shouldFireOnSchedule has accepted the window. */
export function scheduledAgentTriggerKey(
  schedule: NonNullable<AgentConfig["schedule"]>,
  now: Date
): string {
  const iso = now.toISOString()
  if (schedule.cadence === "hourly") {
    return `hourly:${iso.slice(0, 13)}:00Z`
  }
  const date = iso.slice(0, 10)
  const hour = schedule.hour_of_day ?? 14
  if (schedule.cadence === "daily") {
    return `daily:${date}:h${hour}`
  }
  return `weekly:${date}:d${schedule.day_of_week ?? 1}:h${hour}`
}

async function stampFired(
  supabase: SupabaseClient,
  agentId: string,
  shopId: string
): Promise<void> {
  await supabase
    .from("custom_agents")
    .update({ last_fired_at: new Date().toISOString() })
    .eq("id", agentId)
    .eq("shop_id", shopId)
}

// ---------- recipe: lead_followup_sms ----------

async function executeLeadFollowupSms(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow
): Promise<AgentRunOutcome> {
  const stats = { matched: 0, proposed_sms: 0, skipped_no_phone: 0, skipped_recent_inbound: 0 }
  const pendingActionIds: string[] = []
  const recipe = agent.config.recipe
  if (!recipe || recipe.id !== "lead_followup_sms") {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "recipe missing or wrong id",
    }
  }
  if (!shop.twilio_phone_number) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "Twilio number not connected",
    }
  }

  const { status, min_lead_age_days, no_inbound_within_days } = recipe.params

  const now = Date.now()
  const ageCutoffIso = new Date(now - min_lead_age_days * DAY_MS).toISOString()
  const recentInboundCutoffIso = new Date(
    now - no_inbound_within_days * DAY_MS
  ).toISOString()

  const { data: leadRows, error: leadErr } = await supabase
    .from("leads")
    .select("*")
    .eq("shop_id", shop.id)
    .eq("status", status)
    .lte("created_at", ageCutoffIso)
    .order("created_at", { ascending: true })
    .limit(50)

  if (leadErr) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: `lead query failed: ${leadErr.message}`,
    }
  }
  const leads = (leadRows as LeadRow[] | null) ?? []
  stats.matched = leads.length

  for (const lead of leads) {
    if (!lead.phone?.trim()) {
      stats.skipped_no_phone += 1
      continue
    }

    // Skip when the customer reached out recently — we don't want to
    // pester someone mid-conversation.
    const { data: recentInbound } = await supabase
      .from("interactions")
      .select("id")
      .eq("shop_id", shop.id)
      .eq("role", "customer")
      .gte("occurred_at", recentInboundCutoffIso)
      .or(
        lead.customer_id
          ? `customer_id.eq.${lead.customer_id}`
          : `metadata->>from_phone.eq.${lead.phone}`
      )
      .limit(1)

    if (recentInbound && recentInbound.length > 0) {
      stats.skipped_recent_inbound += 1
      continue
    }

    const draft = await draftCustomSmsForCustomer({
      shopName: shop.name,
      customerName: lead.customer_name,
      vehicle: lead.car_info,
      service: lead.pin_notes,
      intent: agent.config.action.intent_summary,
    }).catch(() => null)

    if (!draft) continue

    const reason = `Custom agent · ${agent.name}`

    // Look up the customer FK if we have it from the lead.
    const customer = lead.customer_id
      ? await findCustomerByChannel(supabase, shop.id, { phone: lead.phone })
      : null

    const { data: pending, error: pendingErr } = await supabase
      .from("pending_actions")
      .insert({
        shop_id: shop.id,
        action_type: "send_sms",
        payload: {
          category: "marketing",
          to_phone: lead.phone,
          body: draft,
          customer_name: lead.customer_name,
          customer_id: customer?.id ?? lead.customer_id ?? null,
          reason,
          source: "custom_agent",
          custom_agent_id: agent.id,
          lead_id: lead.id,
          ...(await verifyBeforeStaging(supabase, shop, {
            channel: "sms",
            body: draft,
            customerName: lead.customer_name,
          })),
        },
        requested_by: agent.owner_id,
      })
      .select("id")
      .single()

    if (pendingErr || !pending) {
      console.error("[agent-runtime] pending insert failed:", pendingErr)
      continue
    }

    // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
    await recordActionDecision(supabase, {
      shopId: shop.id,
      pendingActionId: pending.id,
      source: "custom_agent",
      because: `Staged a follow-up because this lead has been "${status}" for ${min_lead_age_days}+ days with no reply in the last ${no_inbound_within_days} days.`,
      inputs: {
        rule: "lead_followup_sms",
        custom_agent_id: agent.id,
        lead_id: lead.id,
        lead_status: status,
        min_lead_age_days,
        no_inbound_within_days,
      },
    })
    stats.proposed_sms += 1
    pendingActionIds.push(pending.id)
  }

  return {
    agentId: agent.id,
    agentName: agent.name,
    fired: true,
    stats,
    pendingActionIds,
  }
}

// ---------- cross-model draft verification (sharpening brief P1) ----------

/** Per-process service-menu cache — one fetch per shop per cron tick. */
const serviceMenuCache = new Map<
  string,
  Pick<ServiceRow, "name" | "price_cents">[]
>()

async function serviceMenuFor(
  supabase: SupabaseClient,
  shopId: string
): Promise<Pick<ServiceRow, "name" | "price_cents">[]> {
  const cached = serviceMenuCache.get(shopId)
  if (cached) return cached
  const { data } = await supabase
    .from("services")
    .select("name, price_cents")
    .eq("shop_id", shopId)
  const menu = (data as Pick<ServiceRow, "name" | "price_cents">[] | null) ?? []
  serviceMenuCache.set(shopId, menu)
  return menu
}

/**
 * Runs the separate critic over a draft about to be staged and returns
 * the payload fragment to merge in: empty when clean, a `verifier` flag
 * with objections when not. Never throws, never blocks staging.
 */
async function verifyBeforeStaging(
  supabase: SupabaseClient,
  shop: ShopRow,
  draft: {
    channel: "sms" | "email"
    body: string
    subject?: string | null
    customerName?: string | null
  }
): Promise<Record<string, unknown>> {
  const result = await verifyDraft({
    channel: draft.channel,
    body: draft.body,
    subject: draft.subject ?? null,
    customerName: draft.customerName ?? null,
    shopName: shop.name,
    services: await serviceMenuFor(supabase, shop.id),
  })
  if (!result.pass) {
    console.warn(
      `[agent-runtime] verifier flagged a ${draft.channel} draft for ${shop.id}:`,
      result.objections
    )
  }
  return verifierPayloadFragment(result)
}

// ---------- recipe: appointment_reminder_email ----------

async function executeAppointmentReminderEmail(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow
): Promise<AgentRunOutcome> {
  const stats = {
    matched: 0,
    proposed_email: 0,
    skipped_no_email: 0,
    skipped_already_reminded: 0,
  }
  const pendingActionIds: string[] = []
  const recipe = agent.config.recipe
  if (!recipe || recipe.id !== "appointment_reminder_email") {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "recipe missing or wrong id",
    }
  }
  if (!hasMailCredential(shop)) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "Gmail not connected via Aurinko",
    }
  }

  const { hours_before, window_hours } = recipe.params
  const now = Date.now()
  const targetMs = now + hours_before * HOUR_MS
  const lowerIso = new Date(targetMs - window_hours * HOUR_MS).toISOString()
  const upperIso = new Date(targetMs + window_hours * HOUR_MS).toISOString()

  const { data: apptRows, error: apptErr } = await supabase
    .from("appointments")
    .select("*, customer:customers(id, name, email, phone)")
    .eq("shop_id", shop.id)
    // Booked in the shop's other software, which sends its own reminder.
    .is("external_id", null)
    .gte("scheduled_at", lowerIso)
    .lte("scheduled_at", upperIso)
    .order("scheduled_at", { ascending: true })
    .limit(50)
  if (apptErr) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: `appointment query failed: ${apptErr.message}`,
    }
  }
  type JoinedAppt = AppointmentRow & {
    customer: Pick<CustomerRow, "id" | "name" | "email" | "phone"> | null
  }
  const appts = (apptRows as JoinedAppt[] | null) ?? []
  stats.matched = appts.length

  for (const appt of appts) {
    const email = appt.customer?.email?.trim()
    if (!email) {
      stats.skipped_no_email += 1
      continue
    }

    // Dedup by payload->appointment_id on existing pending send_emails
    // for this shop. Stripe-style upsert isn't an option (no unique
    // index) so we do a cheap exists-check.
    const { data: existing } = await supabase
      .from("pending_actions")
      .select("id")
      .eq("shop_id", shop.id)
      .eq("action_type", "send_email")
      .eq("payload->>appointment_id", appt.id)
      .limit(1)
    if (existing && existing.length > 0) {
      stats.skipped_already_reminded += 1
      continue
    }

    const draft = await draftAppointmentReminderEmail({
      shopName: shop.name,
      customerName: appt.customer?.name ?? "there",
      service: appt.service_name,
      isoStartTime: appt.scheduled_at,
      timezone: bookingZone(appt.timezone, shop.timezone),
      vehicle: null,
    }).catch(() => null)
    if (!draft) continue

    const reason = appt.service_name?.trim()
      ? `Reminder · ${appt.service_name.trim()}`
      : "Appointment reminder"

    const { data: pending, error: pendingErr } = await supabase
      .from("pending_actions")
      .insert({
        shop_id: shop.id,
        action_type: "send_email",
        payload: await servicePayload(supabase, shop.id, {
          category: "transactional",
          to_email: email,
          subject: draft.subject,
          body: draft.body,
          customer_name: appt.customer?.name ?? null,
          customer_id: appt.customer?.id ?? null,
          reason,
          source: "custom_agent",
          custom_agent_id: agent.id,
          appointment_id: appt.id,
          ...(await verifyBeforeStaging(supabase, shop, {
            channel: "email",
            body: draft.body,
            subject: draft.subject,
            customerName: appt.customer?.name ?? null,
          })),
        }),
        requested_by: agent.owner_id,
      })
      .select("id")
      .single()

    if (pendingErr || !pending) {
      console.error("[agent-runtime] email pending insert failed:", pendingErr)
      continue
    }

    // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
    await recordActionDecision(supabase, {
      shopId: shop.id,
      pendingActionId: pending.id,
      source: "custom_agent",
      because: `Staged a reminder because the ${appt.service_name?.trim() || "appointment"} is coming up and no reminder email had been sent yet.`,
      inputs: {
        rule: "appointment_reminder_email",
        custom_agent_id: agent.id,
        appointment_id: appt.id,
        scheduled_at: appt.scheduled_at,
      },
    })
    stats.proposed_email += 1
    pendingActionIds.push(pending.id)
  }

  return {
    agentId: agent.id,
    agentName: agent.name,
    fired: true,
    stats,
    pendingActionIds,
  }
}

// ---------- recipe: appointment_reminder_sms ----------

/**
 * SMS twin of the email reminder (work order item 3). Same window logic;
 * differences: requires a phone + the shop's SMS line, honors STOP
 * opt-outs before staging (compliance — never draft to an opted-out
 * customer), and stages send_sms approvals. HITL as always.
 */
async function executeAppointmentReminderSms(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow
): Promise<AgentRunOutcome> {
  const stats = {
    matched: 0,
    proposed_sms: 0,
    skipped_no_phone: 0,
    skipped_already_reminded: 0,
    skipped_opted_out: 0,
  }
  const pendingActionIds: string[] = []
  const recipe = agent.config.recipe
  if (!recipe || recipe.id !== "appointment_reminder_sms") {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "recipe missing or wrong id",
    }
  }
  if (!shop.twilio_phone_number) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "no SMS number connected",
    }
  }

  const { hours_before, window_hours } = recipe.params
  const now = Date.now()
  const targetMs = now + hours_before * HOUR_MS
  const lowerIso = new Date(targetMs - window_hours * HOUR_MS).toISOString()
  const upperIso = new Date(targetMs + window_hours * HOUR_MS).toISOString()

  const { data: apptRows, error: apptErr } = await supabase
    .from("appointments")
    .select("*, customer:customers(id, name, email, phone)")
    .eq("shop_id", shop.id)
    // Booked in the shop's other software, which sends its own reminder.
    .is("external_id", null)
    .gte("scheduled_at", lowerIso)
    .lte("scheduled_at", upperIso)
    .order("scheduled_at", { ascending: true })
    .limit(50)
  if (apptErr) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: `appointment query failed: ${apptErr.message}`,
    }
  }
  type JoinedAppt = AppointmentRow & {
    customer: Pick<CustomerRow, "id" | "name" | "email" | "phone"> | null
  }
  const appts = (apptRows as JoinedAppt[] | null) ?? []
  stats.matched = appts.length

  for (const appt of appts) {
    const phone = appt.customer?.phone?.trim()
    if (!phone) {
      stats.skipped_no_phone += 1
      continue
    }

    // STOP compliance: never stage to a customer who opted out.
    if (appt.customer?.id) {
      const { data: inbound } = await supabase
        .from("interactions")
        .select("content")
        .eq("shop_id", shop.id)
        .eq("role", "customer")
        .eq("customer_id", appt.customer.id)
        .order("created_at", { ascending: false })
        .limit(20)
      const optedOut = (
        (inbound as { content: string }[] | null) ?? []
      ).some((r) => looksOptedOut(r.content))
      if (optedOut) {
        stats.skipped_opted_out += 1
        continue
      }
    }

    // Dedup: one reminder SMS per appointment.
    const { data: existing } = await supabase
      .from("pending_actions")
      .select("id")
      .eq("shop_id", shop.id)
      .eq("action_type", "send_sms")
      .eq("payload->>appointment_id", appt.id)
      .limit(1)
    if (existing && existing.length > 0) {
      stats.skipped_already_reminded += 1
      continue
    }

    const body = await draftAppointmentReminderSms({
      shopName: shop.name,
      customerName: appt.customer?.name ?? "there",
      service: appt.service_name,
      isoStartTime: appt.scheduled_at,
      timezone: bookingZone(appt.timezone, shop.timezone),
      vehicle: null,
    }).catch(() => null)
    if (!body) continue

    const reason = appt.service_name?.trim()
      ? `Reminder · ${appt.service_name.trim()}`
      : "Appointment reminder"

    const { data: pending, error: pendingErr } = await supabase
      .from("pending_actions")
      .insert({
        shop_id: shop.id,
        action_type: "send_sms",
        payload: await servicePayload(supabase, shop.id, {
          category: "transactional",
          to_phone: phone,
          body,
          customer_name: appt.customer?.name ?? null,
          customer_id: appt.customer?.id ?? null,
          reason,
          source: "custom_agent",
          custom_agent_id: agent.id,
          appointment_id: appt.id,
          ...(await verifyBeforeStaging(supabase, shop, {
            channel: "sms",
            body,
            customerName: appt.customer?.name ?? null,
          })),
        }),
        requested_by: agent.owner_id,
      })
      .select("id")
      .single()

    if (pendingErr || !pending) {
      console.error("[agent-runtime] sms reminder insert failed:", pendingErr)
      continue
    }

    // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
    await recordActionDecision(supabase, {
      shopId: shop.id,
      pendingActionId: pending.id,
      source: "custom_agent",
      because: `Staged a reminder because the ${appt.service_name?.trim() || "appointment"} is coming up and no reminder text had been sent yet.`,
      inputs: {
        rule: "appointment_reminder_sms",
        custom_agent_id: agent.id,
        appointment_id: appt.id,
        scheduled_at: appt.scheduled_at,
      },
    })
    stats.proposed_sms += 1
    pendingActionIds.push(pending.id)
  }

  return {
    agentId: agent.id,
    agentName: agent.name,
    fired: true,
    stats,
    pendingActionIds,
  }
}

// ---------- recipe: stale_customer_sms ----------

async function executeStaleCustomerSms(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow
): Promise<AgentRunOutcome> {
  const stats = {
    matched: 0,
    proposed_sms: 0,
    skipped_no_phone: 0,
    skipped_cooldown: 0,
  }
  const pendingActionIds: string[] = []
  const recipe = agent.config.recipe
  if (!recipe || recipe.id !== "stale_customer_sms") {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "recipe missing or wrong id",
    }
  }
  if (!shop.twilio_phone_number) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "Twilio number not connected",
    }
  }

  const { inactive_days, cooldown_days } = recipe.params
  const inactiveCutoffIso = new Date(
    Date.now() - inactive_days * DAY_MS
  ).toISOString()
  const cooldownCutoffIso = new Date(
    Date.now() - cooldown_days * DAY_MS
  ).toISOString()

  // Step 1: find customers whose last interaction is older than the
  // inactivity threshold. Aggregating MAX(occurred_at) per customer in
  // Postgres is the right call here; from JS we do a select-order-cap.
  // For pilot scale (< few thousand customers/shop) this is fine.
  const { data: customerRows } = await supabase
    .from("customers")
    .select("id, name, phone")
    .eq("shop_id", shop.id)
    .not("phone", "is", null)
    .order("updated_at", { ascending: false })
    .limit(500)
  const candidates = (customerRows as Pick<CustomerRow, "id" | "name" | "phone">[] | null) ?? []
  if (candidates.length === 0) {
    return { agentId: agent.id, agentName: agent.name, fired: true, stats }
  }

  // Step 2: for each candidate, find max(occurred_at) on interactions
  // and the most recent outbound SMS we sent. Done as a single batch
  // query per condition.
  const ids = candidates.map((c) => c.id)
  const { data: recentRows } = await supabase
    .from("interactions")
    .select("customer_id, occurred_at")
    .eq("shop_id", shop.id)
    .in("customer_id", ids)
    .gt("occurred_at", inactiveCutoffIso)
  const recentSet = new Set(
    ((recentRows as { customer_id: string | null }[] | null) ?? [])
      .map((r) => r.customer_id)
      .filter((id): id is string => Boolean(id))
  )

  const { data: cooldownRows } = await supabase
    .from("interactions")
    .select("customer_id, occurred_at, role, channel, metadata")
    .eq("shop_id", shop.id)
    .eq("role", "gradia")
    .eq("channel", "sms")
    .in("customer_id", ids)
    .gt("occurred_at", cooldownCutoffIso)
  const cooldownSet = new Set(
    ((cooldownRows as { customer_id: string | null }[] | null) ?? [])
      .map((r) => r.customer_id)
      .filter((id): id is string => Boolean(id))
  )

  for (const customer of candidates) {
    if (recentSet.has(customer.id)) continue // not actually stale
    if (!customer.phone) {
      stats.skipped_no_phone += 1
      continue
    }
    if (cooldownSet.has(customer.id)) {
      stats.skipped_cooldown += 1
      continue
    }
    stats.matched += 1

    const draft = await draftCustomSmsForCustomer({
      shopName: shop.name,
      customerName: customer.name ?? "there",
      vehicle: null,
      service: null,
      intent: agent.config.action.intent_summary,
    }).catch(() => null)
    if (!draft) continue

    const reason = `Custom agent · ${agent.name}`

    const { data: pending, error: pendingErr } = await supabase
      .from("pending_actions")
      .insert({
        shop_id: shop.id,
        action_type: "send_sms",
        payload: {
          category: "marketing",
          to_phone: customer.phone,
          body: draft,
          customer_name: customer.name,
          customer_id: customer.id,
          reason,
          source: "custom_agent",
          custom_agent_id: agent.id,
          ...(await verifyBeforeStaging(supabase, shop, {
            channel: "sms",
            body: draft,
            customerName: customer.name,
          })),
        },
        requested_by: agent.owner_id,
      })
      .select("id")
      .single()

    if (pendingErr || !pending) {
      console.error("[agent-runtime] stale-sms pending insert failed:", pendingErr)
      continue
    }

    // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
    await recordActionDecision(supabase, {
      shopId: shop.id,
      pendingActionId: pending.id,
      source: "custom_agent",
      because: `Staged a check-in because there's been no contact with ${customer.name || "this customer"} in ${inactive_days}+ days and no outreach in the last ${cooldown_days} days.`,
      inputs: {
        rule: "stale_customer_sms",
        custom_agent_id: agent.id,
        customer_id: customer.id,
        inactive_days,
        cooldown_days,
      },
    })
    stats.proposed_sms += 1
    pendingActionIds.push(pending.id)
  }

  return {
    agentId: agent.id,
    agentName: agent.name,
    fired: true,
    stats,
    pendingActionIds,
  }
}

// ---------- recipe: freeform_outreach (hybrid Chat agent) ----------

/**
 * Runs a free-form plan: resolve the (guardrailed) audience, draft a
 * per-recipient message in our voice, and stage each as a pending_actions
 * approval. NEVER sends directly — every message is HITL-gated, exactly like
 * the coded recipes. Audience resolution (cap, cooldown, opt-out, no-inbound,
 * inactivity) lives in lib/agent-audience.ts.
 */
async function executeFreeformOutreach(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow
): Promise<AgentRunOutcome> {
  const plan = agent.config.freeform
  if (!plan) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "no free-form plan on this agent",
    }
  }
  if (plan.channel === "sms" && !shop.twilio_phone_number) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "Twilio number not connected",
    }
  }
  if (plan.channel === "email" && !hasMailCredential(shop)) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "Gmail not connected via Aurinko",
    }
  }

  let audience
  try {
    audience = await resolveFreeformAudience(supabase, shop, plan)
  } catch (err) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: err instanceof Error ? err.message : "audience resolve failed",
    }
  }
  if (audience.blocked) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: audience.blocked,
    }
  }

  const stats: Record<string, number> = {
    matched: audience.stats.candidates,
    proposed: 0,
    skipped_no_contact: audience.stats.skipped_no_contact,
    skipped_active: audience.stats.skipped_active,
    skipped_recent_inbound: audience.stats.skipped_recent_inbound,
    skipped_cooldown: audience.stats.skipped_cooldown,
    skipped_opted_out: audience.stats.skipped_opted_out,
    skipped_no_permission: audience.stats.skipped_no_permission,
    draft_failed: 0,
  }
  const pendingActionIds: string[] = []
  const reason = `Custom agent · ${agent.name}`
  const grounding = await buildDrafterGrounding(supabase, shop.id)

  for (const t of audience.targets) {
    if (plan.channel === "sms") {
      if (!t.phone) continue
      const body = await draftCustomSmsForCustomer({
        shopName: shop.name,
        customerName: t.name ?? "there",
        vehicle: t.vehicle,
        service: t.service,
        intent: plan.message_intent,
        knowledge: grounding,
      }).catch(() => null)
      if (!body) {
        stats.draft_failed += 1
        continue
      }

      const { data: pending, error: pendingErr } = await supabase
        .from("pending_actions")
        .insert({
          shop_id: shop.id,
          action_type: "send_sms",
          payload: {
            to_phone: t.phone,
            body,
            customer_name: t.name,
            customer_id: t.customerId,
            reason,
            source: "custom_agent",
            category: "marketing",
            custom_agent_id: agent.id,
            lead_id: t.leadId,
            ...(await verifyBeforeStaging(supabase, shop, {
              channel: "sms",
              body,
              customerName: t.name,
            })),
          },
          requested_by: agent.owner_id,
        })
        .select("id")
        .single()
      if (pendingErr || !pending) {
        console.error("[agent-runtime] freeform sms insert failed:", pendingErr)
        continue
      }
      // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
      await recordActionDecision(supabase, {
        shopId: shop.id,
        pendingActionId: pending.id,
        source: "custom_agent",
        because: `Staged because they matched this agent's ${plan.entity} audience for: ${plan.message_intent}`,
        inputs: {
          rule: "freeform_outreach",
          custom_agent_id: agent.id,
          channel: plan.channel,
          entity: plan.entity,
          filters: plan.filters,
          message_intent: plan.message_intent,
          lead_id: t.leadId ?? null,
          customer_id: t.customerId ?? null,
        },
      })
      stats.proposed += 1
      pendingActionIds.push(pending.id)
    } else {
      if (!t.email) continue
      const draft = await draftCustomEmailForCustomer({
        shopName: shop.name,
        customerName: t.name ?? "there",
        service: t.service,
        when: null,
        intent: plan.message_intent,
        knowledge: grounding,
      }).catch(() => null)
      if (!draft) {
        stats.draft_failed += 1
        continue
      }

      const { data: pending, error: pendingErr } = await supabase
        .from("pending_actions")
        .insert({
          shop_id: shop.id,
          action_type: "send_email",
          payload: {
          category: "marketing",
            to_email: t.email,
            subject: draft.subject,
            body: draft.body,
            customer_name: t.name,
            customer_id: t.customerId,
            reason,
            source: "custom_agent",
            custom_agent_id: agent.id,
            ...(await verifyBeforeStaging(supabase, shop, {
              channel: "email",
              body: draft.body,
              subject: draft.subject,
              customerName: t.name,
            })),
          },
          requested_by: agent.owner_id,
        })
        .select("id")
        .single()
      if (pendingErr || !pending) {
        console.error(
          "[agent-runtime] freeform email insert failed:",
          pendingErr
        )
        continue
      }
      // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
      await recordActionDecision(supabase, {
        shopId: shop.id,
        pendingActionId: pending.id,
        source: "custom_agent",
        because: `Staged because they matched this agent's ${plan.entity} audience for: ${plan.message_intent}`,
        inputs: {
          rule: "freeform_outreach",
          custom_agent_id: agent.id,
          channel: plan.channel,
          entity: plan.entity,
          filters: plan.filters,
          message_intent: plan.message_intent,
          customer_id: t.customerId ?? null,
        },
      })
      stats.proposed += 1
      pendingActionIds.push(pending.id)
    }
  }

  return {
    agentId: agent.id,
    agentName: agent.name,
    fired: true,
    stats,
    pendingActionIds,
  }
}

export type OutreachStageSource = {
  /** "gradia_agent" (owner box) or "custom_agent" (scheduled). */
  source: string
  /** Human label on each pending_action (e.g. "Gradia Agent · text Tesla owners"). */
  reason: string
  /** User id recorded as requested_by on each pending_action. */
  requestedBy: string
  /** Set for scheduled custom agents; null for the owner box. */
  customAgentId?: string | null
}

export type OutreachStageResult = {
  staged: number
  pendingActionIds: string[]
  stats: Record<string, number>
  blocked?: string
}

/**
 * Execution layer for outreach — resolves a FreeformPlan's guardrail-filtered
 * audience and STAGES a per-recipient send_sms/send_email into pending_actions.
 * NEVER sends: every row lands in /approvals for the human gate. The Gradia
 * Agent conversation loop calls this only after the owner confirms in chat
 * (the loop itself has no send tool — locked principle #1/#2).
 *
 * Mirrors the staging in executeFreeformOutreach (the scheduled path); the two
 * can be consolidated onto this once the scheduled executor is migrated.
 */
export async function stageOutreachPlan(
  supabase: SupabaseClient,
  shop: ShopRow,
  plan: FreeformPlan,
  src: OutreachStageSource
): Promise<OutreachStageResult> {
  // Shadow Mode — bulk staging is suppressed wholesale while simulating.
  if (shop.simulation_mode) {
    return {
      staged: 0,
      pendingActionIds: [],
      stats: {},
      blocked: "Shadow Mode is on — nothing was staged.",
    }
  }
  let audience
  try {
    audience = await resolveFreeformAudience(supabase, shop, plan)
  } catch (err) {
    return {
      staged: 0,
      pendingActionIds: [],
      stats: {},
      blocked: err instanceof Error ? err.message : "audience resolve failed",
    }
  }
  if (audience.blocked) {
    return { staged: 0, pendingActionIds: [], stats: {}, blocked: audience.blocked }
  }

  const stats: Record<string, number> = {
    matched: audience.stats.candidates,
    proposed: 0,
    skipped_no_contact: audience.stats.skipped_no_contact,
    skipped_active: audience.stats.skipped_active,
    skipped_recent_inbound: audience.stats.skipped_recent_inbound,
    skipped_cooldown: audience.stats.skipped_cooldown,
    skipped_opted_out: audience.stats.skipped_opted_out,
    skipped_no_permission: audience.stats.skipped_no_permission,
    draft_failed: 0,
  }
  const pendingActionIds: string[] = []
  // Everyone in this plan is one campaign, so Approvals can show it as one decision.
  const campaignId = randomUUID()
  const { source, reason, requestedBy, customAgentId = null } = src
  const grounding = await buildDrafterGrounding(supabase, shop.id)

  for (const t of audience.targets) {
    if (plan.channel === "sms") {
      if (!t.phone) continue
      const body = await draftCustomSmsForCustomer({
        shopName: shop.name,
        customerName: t.name ?? "there",
        vehicle: t.vehicle,
        service: t.service,
        intent: plan.message_intent,
        knowledge: grounding,
      }).catch(() => null)
      if (!body) {
        stats.draft_failed += 1
        continue
      }
      const { data: pending, error: pendingErr } = await supabase
        .from("pending_actions")
        .insert({
          shop_id: shop.id,
          action_type: "send_sms",
          payload: {
            to_phone: t.phone,
            body,
            customer_name: t.name,
            customer_id: t.customerId,
            reason,
            source,
            category: "marketing",
            campaign_id: campaignId,
            custom_agent_id: customAgentId,
            lead_id: t.leadId,
            ...(await verifyBeforeStaging(supabase, shop, {
              channel: "sms",
              body,
              customerName: t.name,
            })),
          },
          requested_by: requestedBy,
        })
        .select("id")
        .single()
      if (pendingErr || !pending) {
        console.error("[agent-runtime] outreach sms insert failed:", pendingErr)
        continue
      }
      // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
      await recordActionDecision(supabase, {
        shopId: shop.id,
        pendingActionId: pending.id,
        source,
        because: `Staged because they matched the requested ${plan.entity} audience for: ${plan.message_intent}`,
        inputs: {
          rule: "outreach_plan",
          custom_agent_id: customAgentId,
          request_label: reason,
          channel: plan.channel,
          entity: plan.entity,
          filters: plan.filters,
          message_intent: plan.message_intent,
          lead_id: t.leadId ?? null,
          customer_id: t.customerId ?? null,
        },
      })
      stats.proposed += 1
      pendingActionIds.push(pending.id)
    } else {
      if (!t.email) continue
      const draft = await draftCustomEmailForCustomer({
        shopName: shop.name,
        customerName: t.name ?? "there",
        service: t.service,
        when: null,
        intent: plan.message_intent,
        knowledge: grounding,
      }).catch(() => null)
      if (!draft) {
        stats.draft_failed += 1
        continue
      }
      const { data: pending, error: pendingErr } = await supabase
        .from("pending_actions")
        .insert({
          shop_id: shop.id,
          action_type: "send_email",
          payload: {
            category: "marketing",
            campaign_id: campaignId,
            to_email: t.email,
            subject: draft.subject,
            body: draft.body,
            customer_name: t.name,
            customer_id: t.customerId,
            reason,
            source,
            custom_agent_id: customAgentId,
            ...(await verifyBeforeStaging(supabase, shop, {
              channel: "email",
              body: draft.body,
              subject: draft.subject,
              customerName: t.name,
            })),
          },
          requested_by: requestedBy,
        })
        .select("id")
        .single()
      if (pendingErr || !pending) {
        console.error("[agent-runtime] outreach email insert failed:", pendingErr)
        continue
      }
      // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
      await recordActionDecision(supabase, {
        shopId: shop.id,
        pendingActionId: pending.id,
        source,
        because: `Staged because they matched the requested ${plan.entity} audience for: ${plan.message_intent}`,
        inputs: {
          rule: "outreach_plan",
          custom_agent_id: customAgentId,
          request_label: reason,
          channel: plan.channel,
          entity: plan.entity,
          filters: plan.filters,
          message_intent: plan.message_intent,
          customer_id: t.customerId ?? null,
        },
      })
      stats.proposed += 1
      pendingActionIds.push(pending.id)
    }
  }

  return { staged: stats.proposed, pendingActionIds, stats }
}

// ---------- event-driven recipe handlers ----------

// Lazy-imports kept inline so this module doesn't grab the email
// drafter unless an event recipe actually runs.
import type { AgentEvent } from "@/lib/agent-events"
import { draftCustomEmailForCustomer } from "@/lib/email-drafter"

async function executePaymentReceivedThankYouSms(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow,
  event: AgentEvent
): Promise<AgentRunOutcome> {
  if (event.kind !== "payment_received") {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "wrong event kind",
    }
  }
  if (!shop.twilio_phone_number) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "Twilio number not connected",
    }
  }
  if (!event.customerPhone) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "no phone on file for the paying customer",
    }
  }

  const intent =
    agent.config.action.intent_summary?.trim() ||
    "Thank them for paying and let them know we appreciate the business."

  const draft = await draftCustomSmsForCustomer({
    shopName: shop.name,
    customerName: event.customerName ?? "there",
    vehicle: null,
    service: null,
    intent: `${intent}\n\nContext: They just paid $${(event.amountCents / 100).toFixed(2)}.`,
  }).catch(() => null)
  if (!draft) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "drafter returned no message",
    }
  }

  const reason = `Custom agent · ${agent.name}`
  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "send_sms",
      payload: await servicePayload(supabase, shop.id, {
          category: "transactional",
        to_phone: event.customerPhone,
        body: draft,
        customer_name: event.customerName,
        customer_id: event.customerId,
        reason,
        source: "custom_agent_event",
        custom_agent_id: agent.id,
        event_kind: event.kind,
        stripe_invoice_id: event.stripeInvoiceId,
        ...(await verifyBeforeStaging(supabase, shop, {
          channel: "sms",
          body: draft,
          customerName: event.customerName,
        })),
      }),
      requested_by: agent.owner_id,
    })
    .select("id")
    .single()
  if (pendingErr || !pending) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: `pending insert failed: ${pendingErr?.message ?? "unknown"}`,
    }
  }

  // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
  await recordActionDecision(supabase, {
    shopId: shop.id,
    pendingActionId: pending.id,
    source: "custom_agent_event",
    because: `Staged a thank-you because their payment of $${(event.amountCents / 100).toFixed(2)} was received.`,
    inputs: {
      rule: "payment_received_thank_you_sms",
      custom_agent_id: agent.id,
      event_kind: event.kind,
      stripe_invoice_id: event.stripeInvoiceId ?? null,
      amount_cents: event.amountCents,
    },
  })

  return {
    agentId: agent.id,
    agentName: agent.name,
    fired: true,
    stats: { proposed_sms: 1 },
    pendingActionIds: [pending.id],
  }
}

async function executeBookingApprovedPrepEmail(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow,
  event: AgentEvent
): Promise<AgentRunOutcome> {
  if (event.kind !== "booking_approved") {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "wrong event kind",
    }
  }
  if (!hasMailCredential(shop)) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "Gmail not connected via Aurinko",
    }
  }
  if (!event.customerEmail) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "no email on file for the booked customer",
    }
  }

  const intent =
    agent.config.action.intent_summary?.trim() ||
    "Send a brief pre-appointment note with anything they should know before we see them."

  const whenText = formatDateTime(event.isoStartTime, bookingZone(event.timezone, shop.timezone), { withZone: true })

  const draft = await draftCustomEmailForCustomer({
    shopName: shop.name,
    customerName: event.customerName,
    service: event.serviceName,
    when: whenText,
    intent,
  }).catch(() => null)
  if (!draft) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "drafter returned no email",
    }
  }

  const reason = `Custom agent · ${agent.name}`
  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "send_email",
      payload: await servicePayload(supabase, shop.id, {
          category: "transactional",
        to_email: event.customerEmail,
        subject: draft.subject,
        body: draft.body,
        customer_name: event.customerName,
        customer_id: event.customerId,
        reason,
        source: "custom_agent_event",
        custom_agent_id: agent.id,
        event_kind: event.kind,
        appointment_id: event.appointmentId,
        ...(await verifyBeforeStaging(supabase, shop, {
          channel: "email",
          body: draft.body,
          subject: draft.subject,
          customerName: event.customerName,
        })),
      }),
      requested_by: agent.owner_id,
    })
    .select("id")
    .single()
  if (pendingErr || !pending) {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: `pending insert failed: ${pendingErr?.message ?? "unknown"}`,
    }
  }

  // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
  await recordActionDecision(supabase, {
    shopId: shop.id,
    pendingActionId: pending.id,
    source: "custom_agent_event",
    because: `Staged a prep note because their ${event.serviceName?.trim() || "appointment"} was booked for ${whenText}.`,
    inputs: {
      rule: "booking_approved_prep_email",
      custom_agent_id: agent.id,
      event_kind: event.kind,
      appointment_id: event.appointmentId ?? null,
      iso_start_time: event.isoStartTime,
    },
  })

  return {
    agentId: agent.id,
    agentName: agent.name,
    fired: true,
    stats: { proposed_email: 1 },
    pendingActionIds: [pending.id],
  }
}

/**
 * Post-job review request (NEXT-1). Fires on payment_received. Sends the SAME
 * neutral ask to every paying customer with the shop's review link — no
 * sentiment-gating (FTC / Google policy). Category is "marketing", so the
 * send-policy still requires consent or an established business relationship
 * (a paid customer has one). HITL always.
 */
async function executeReviewRequestSms(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow,
  event: AgentEvent
): Promise<AgentRunOutcome> {
  const no = (reason: string): AgentRunOutcome => ({
    agentId: agent.id,
    agentName: agent.name,
    fired: false,
    reason,
  })
  if (event.kind !== "payment_received") return no("wrong event kind")
  if (!shop.twilio_phone_number) return no("Twilio number not connected")
  if (!event.customerPhone) return no("no phone on file for the paying customer")
  const reviewLink = getReviewLink(shop)
  if (!reviewLink) return no("no review link set (Settings → Reviews)")

  const grounding = await buildDrafterGrounding(supabase, shop.id)
  const draft = await draftReviewRequestSms({
    shopName: shop.name,
    customerName: event.customerName ?? "there",
    reviewLink,
    knowledge: grounding,
  }).catch(() => null)
  if (!draft) return no("drafter returned no message")

  const reason = `Custom agent · ${agent.name}`
  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "send_sms",
      payload: {
        to_phone: event.customerPhone,
        body: draft,
        customer_name: event.customerName,
        customer_id: event.customerId,
        reason,
        source: "review_request",
        category: "marketing",
        custom_agent_id: agent.id,
        event_kind: event.kind,
        ...(await verifyBeforeStaging(supabase, shop, {
          channel: "sms",
          body: draft,
          customerName: event.customerName,
        })),
      },
      requested_by: agent.owner_id,
    })
    .select("id")
    .single()
  if (pendingErr || !pending) {
    return no(`pending insert failed: ${pendingErr?.message ?? "unknown"}`)
  }

  // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
  await recordActionDecision(supabase, {
    shopId: shop.id,
    pendingActionId: pending.id,
    source: "review_request",
    because:
      "Staged a review request because their payment was received — every paying customer gets the same ask, no cherry-picking.",
    inputs: {
      rule: "review_request_sms",
      custom_agent_id: agent.id,
      event_kind: event.kind,
    },
  })

  return {
    agentId: agent.id,
    agentName: agent.name,
    fired: true,
    stats: { proposed_sms: 1 },
    pendingActionIds: [pending.id],
  }
}

/** Email variant of the post-job review request (NEXT-1). */
async function executeReviewRequestEmail(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow,
  event: AgentEvent
): Promise<AgentRunOutcome> {
  const no = (reason: string): AgentRunOutcome => ({
    agentId: agent.id,
    agentName: agent.name,
    fired: false,
    reason,
  })
  if (event.kind !== "payment_received") return no("wrong event kind")
  if (!hasMailCredential(shop)) return no("Gmail not connected via Aurinko")
  if (!event.customerEmail) return no("no email on file for the paying customer")
  const reviewLink = getReviewLink(shop)
  if (!reviewLink) return no("no review link set (Settings → Reviews)")

  const grounding = await buildDrafterGrounding(supabase, shop.id)
  const draft = await draftReviewRequestEmail({
    shopName: shop.name,
    customerName: event.customerName ?? "there",
    reviewLink,
    knowledge: grounding,
  }).catch(() => null)
  if (!draft) return no("drafter returned no email")

  const reason = `Custom agent · ${agent.name}`
  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "send_email",
      payload: {
        to_email: event.customerEmail,
        subject: draft.subject,
        body: draft.body,
        customer_name: event.customerName,
        customer_id: event.customerId,
        reason,
        source: "review_request",
        category: "marketing",
        custom_agent_id: agent.id,
        event_kind: event.kind,
        ...(await verifyBeforeStaging(supabase, shop, {
          channel: "email",
          body: draft.body,
          subject: draft.subject,
          customerName: event.customerName,
        })),
      },
      requested_by: agent.owner_id,
    })
    .select("id")
    .single()
  if (pendingErr || !pending) {
    return no(`pending insert failed: ${pendingErr?.message ?? "unknown"}`)
  }

  // Glass Box decision log (spec §8-A6b) — best-effort, never throws.
  await recordActionDecision(supabase, {
    shopId: shop.id,
    pendingActionId: pending.id,
    source: "review_request",
    because:
      "Staged a review request because their payment was received — every paying customer gets the same ask, no cherry-picking.",
    inputs: {
      rule: "review_request_email",
      custom_agent_id: agent.id,
      event_kind: event.kind,
    },
  })

  return {
    agentId: agent.id,
    agentName: agent.name,
    fired: true,
    stats: { proposed_email: 1 },
    pendingActionIds: [pending.id],
  }
}

// ---------- recipe dispatch ----------

type RecipeHandler = (
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow
) => Promise<AgentRunOutcome>

type EventRecipeHandler = (
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow,
  event: AgentEvent
) => Promise<AgentRunOutcome>

/** Exported for the eval harness — recipes ship gated on tests (#6). */
export const RECIPE_HANDLERS: Record<string, RecipeHandler> = {
  lead_followup_sms: executeLeadFollowupSms,
  appointment_reminder_email: executeAppointmentReminderEmail,
  appointment_reminder_sms: executeAppointmentReminderSms,
  stale_customer_sms: executeStaleCustomerSms,
}

/**
 * Resolves the handler for an agent: a known recipe, or the free-form
 * outreach executor when the plan carries a freeform block. Returns null when
 * neither is present (plan saved but not runnable).
 */
function resolveScheduledHandler(agent: CustomAgentRow): RecipeHandler | null {
  const recipeId = agent.config.recipe?.id
  if (recipeId) return RECIPE_HANDLERS[recipeId] ?? null
  if (agent.config.freeform && FEATURES.freeformPlanner)
    return executeFreeformOutreach
  return null
}

/** Exported for the eval harness — recipes ship gated on tests (#6). */
export const EVENT_RECIPE_HANDLERS: Record<string, EventRecipeHandler> = {
  payment_received_thank_you_sms: executePaymentReceivedThankYouSms,
  booking_approved_prep_email: executeBookingApprovedPrepEmail,
  review_request_sms: executeReviewRequestSms,
  review_request_email: executeReviewRequestEmail,
}

/**
 * Entry point used by agent-events.dispatchAgentEvent. Looks up the
 * matching handler by recipe id and runs it. Errors swallowed —
 * caller logs.
 */
export async function runEventRecipe(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow,
  event: AgentEvent
): Promise<AgentRunOutcome> {
  const triggerSource: TriggerSource = `event:${event.kind}`
  try {
    if (await isGovernedAgent(supabase, agent.id)) {
      const outcome: AgentRunOutcome = { agentId: agent.id, agentName: agent.name, fired: false, reason: GOVERNED_ONLY_REASON }
      await recordAgentRun(supabase, { agentId: agent.id, shopId: shop.id, triggerSource, outcome })
      return outcome
    }
  } catch {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "could not verify this agent's governance state — nothing was run",
    }
  }
  // Commercial lapse gate: no NEW paid work unless billing is active. Nothing is disabled.
  const billingGate = await assessCommercialExecution(supabase, shop.id)
  if (!billingGate.allowed) {
    const outcome: AgentRunOutcome = { agentId: agent.id, agentName: agent.name, fired: false, reason: billingBlockedReason(billingGate) }
    await recordAgentRun(supabase, { agentId: agent.id, shopId: shop.id, triggerSource, outcome })
    return outcome
  }
  const recipeId = agent.config.recipe?.id
  if (!recipeId) {
    const outcome: AgentRunOutcome = {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "no recipe on this agent",
    }
    await recordAgentRun(supabase, {
      agentId: agent.id,
      shopId: shop.id,
      triggerSource,
      outcome,
    })
    return outcome
  }
  const handler = EVENT_RECIPE_HANDLERS[recipeId]
  if (!handler) {
    const outcome: AgentRunOutcome = {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: `unknown event recipe: ${recipeId}`,
    }
    await recordAgentRun(supabase, {
      agentId: agent.id,
      shopId: shop.id,
      triggerSource,
      outcome,
    })
    return outcome
  }
  if (shop.simulation_mode) {
    const outcome: AgentRunOutcome = {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "shadow mode — nothing staged",
    }
    await recordAgentRun(supabase, {
      agentId: agent.id,
      shopId: shop.id,
      triggerSource,
      outcome,
    })
    return outcome
  }
  const outcome = await maybeAutoExecute(
    supabase,
    shop,
    agent,
    await handler(supabase, shop, agent, event)
  )
  await recordAgentRun(supabase, {
    agentId: agent.id,
    shopId: shop.id,
    triggerSource,
    outcome,
  })
  return outcome
}

/**
 * Autonomous post-step (BUILD_REFERENCE §5). For an agent in autonomous mode,
 * immediately execute the non-floor pending_actions the handler just staged —
 * so they send + log instead of waiting in /approvals. ALWAYS_HITL actions
 * (money / calendar) are never auto-executed; they stay pending for a human.
 *
 * executeApproval is dynamic-imported to avoid a static import cycle
 * (agent-runtime → approvals → agent-events → agent-runtime).
 *
 * Note: staging is not yet mode-aware — the handler stages the pending row
 * first and this executes it. (The former Slack-card side effect was removed
 * by CLEANUP-001 / D-052; nothing external is posted for it.)
 */
async function maybeAutoExecute(
  supabase: SupabaseClient,
  shop: ShopRow,
  agent: CustomAgentRow,
  outcome: AgentRunOutcome
): Promise<AgentRunOutcome> {
  if (!outcome.fired) return outcome
  const ids = outcome.pendingActionIds ?? []
  if (ids.length === 0) return outcome
  // Autonomy is a Package 2 capability; nothing auto-executes without it.
  if (!hasPackage2(shop)) return outcome

  // P0-011: ids come from this run's own shop-scoped inserts, but the
  // explicit predicate makes that an enforced mechanism — a handler bug
  // leaking a foreign id can never auto-execute another tenant's action.
  const { data } = await supabase
    .from("pending_actions")
    .select("id, action_type, status")
    .in("id", ids)
    .eq("shop_id", shop.id)
  const rows =
    (data as
      | { id: string; action_type: PendingActionType; status: string }[]
      | null) ?? []

  const { executeApproval } = await import("@/lib/approvals")
  let executed = 0
  for (const row of rows) {
    if (row.status !== "pending") continue
    if (!isAutonomyAllowed(row.action_type)) continue
    // The current activated policy is authoritative; old agent/trust toggles
    // cannot grant autonomy. The executor checks it atomically when claiming.
    try {
      // context "automatic": if a calendar action ever slipped past the
      // ALWAYS_HITL filter above, the executor's conflict gate hard-blocks
      // it (D-015) — defense in depth, not the primary guard.
      const result = await executeApproval(
        supabase,
        row.id,
        shop.id,
        { userId: agent.owner_id },
        { context: "automatic" }
      )
      if (result.ok && result.status === "executed") {
        executed += 1
        void recordApprovalResolution(supabase, row.id, "auto")
      }
    } catch (err) {
      console.error("[agent-runtime] autonomous execute threw:", err)
    }
  }

  return {
    ...outcome,
    stats: { ...(outcome.stats ?? {}), auto_executed: executed },
  }
}

async function loadShop(
  supabase: SupabaseClient,
  shopId: string
): Promise<ShopRow | null> {
  const { data } = await supabase
    .from("shops")
    .select("*")
    .eq("id", shopId)
    .maybeSingle()
  return (data as ShopRow | null) ?? null
}

// ---------- governed (versioned definition) runs ----------

/** Broad/free-form execution remains off. The feature gate below enables only the finite,
 * reviewed missed-lead playbook; every other bound definition is finished without execution. */
/** @deprecated Test-visible proof that broad governed execution is still off. */
export const GOVERNED_EXECUTOR_ENABLED = false as const

export function governedExecutorEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.GRADIA_GOVERNED_MISSED_LEAD_V1 === "true"
}

/** Stable identity of one interval window for a governed definition. The database unique index turns
 * it into the cross-instance dedupe key. */
export function governedWindowKey(everyMinutes: number, now: Date): string {
  return `interval:${everyMinutes}m:${Math.floor(now.getTime() / (everyMinutes * 60_000))}`
}

const GOVERNED_ONLY_REASON =
  "this agent has a governed definition; it runs only through a bound scheduled claim"

/** True when the agent is governed. Throws only if it cannot tell, so callers fail closed. */
async function isGovernedAgent(supabase: SupabaseClient, agentId: string): Promise<boolean> {
  return (await loadGovernedAgentStates(supabase, [agentId])).has(agentId)
}

export async function runGovernedScheduledAgent(
  supabase: SupabaseClient,
  agent: CustomAgentRow,
  state: { lifecycle: string; activeRevision: number | null },
  now: Date,
  onClaim: (ctx: { runId: string; attempt: number; workerId: string }) => void
): Promise<AgentRunOutcome | null> {
  if (state.lifecycle !== "active" || state.activeRevision === null) return null
  const { data, error } = await supabase
    .from("agent_definition_revisions")
    .select("definition")
    .eq("shop_id", agent.shop_id)
    .eq("agent_id", agent.id)
    .eq("revision", state.activeRevision)
    .maybeSingle()
  if (error) throw new Error(`governed definition lookup failed: ${error.message}`)
  const schedule = (data?.definition as { schedule?: { kind?: string; everyMinutes?: number } } | undefined)?.schedule
  // Manual and event definitions are never started by the cron tick.
  if (!schedule || schedule.kind !== "interval" || !Number.isInteger(schedule.everyMinutes)) return null

  const workerId = randomUUID()
  const claim = await claimScheduledAgentRun(supabase, {
    agentId: agent.id,
    triggerKey: governedWindowKey(schedule.everyMinutes as number, now),
    workerId,
  })
  const base = { agentId: agent.id, agentName: agent.name, fired: false }
  if (claim.outcome === "refused") {
    console.warn("[agent-runtime] governed definition refused:", agent.id, claim.reasons.join(","))
    return { ...base, reason: `governed definition not runnable: ${claim.reasons.join(", ")}` }
  }
  if (claim.outcome !== "claimed") {
    return {
      ...base,
      reason:
        claim.outcome === "active_duplicate"
          ? "already running for this schedule window"
          : claim.outcome === "unknown"
            ? "previous attempt outcome unknown — reconciliation required"
            : claim.outcome === "open_duplicate"
              ? "this schedule window already has open work that is waiting or paused"
              : claim.outcome === "terminal_duplicate"
                ? "schedule window already handled"
                : "agent disabled before its schedule claim",
    }
  }
  const ctx = { runId: claim.runId, attempt: claim.attempt, workerId }
  onClaim(ctx)
  if (claim.shopId !== agent.shop_id || !claim.governed) {
    throw new Error("governed claim returned a different shop or no binding")
  }

  const finish = async (reason: string, errorCode: string): Promise<AgentRunOutcome> => {
    const outcome: AgentRunOutcome = { ...base, reason }
    const done = await finishScheduledAgentRun(supabase, {
      runId: ctx.runId, workerId, attempt: ctx.attempt, state: "skipped", fired: false, reason, errorCode,
    })
    if (!done) {
      await markScheduledAgentRunUnknown(supabase, ctx.runId)
      return { ...base, reason: "run completion was not confirmed — reconciliation required" }
    }
    return outcome
  }

  // Re-verify immediately before any effect would happen.
  const check = await assertGovernedRunCurrent(supabase, ctx)
  if (!check.current) return finish(`governed binding no longer current: ${check.reasons.join(", ")}`, "binding_not_current")
  if (!governedExecutorEnabled()) {
    return finish(
      `bound to revision ${claim.governed.definitionRevision}; governed execution is not enabled yet, nothing was run`,
      "governed_executor_disabled"
    )
  }
  const resolved = await resolveGovernedPlaybook({ db: supabase, shopId: claim.shopId, agentId: agent.id, definitionSnapshot: claim.definitionSnapshot })
  if (!resolved.ok) return finish(`No governed playbook ran: ${resolved.code}.`, resolved.code)
  const result = await runPlaybook({ db: supabase, checks: serviceEffectChecks(supabase) }, {
    lease: { runId: claim.runId, workerId, attempt: claim.attempt },
    shopId: claim.shopId,
    agentId: agent.id,
    definitionSnapshot: resolved.definition,
    policyRevision: claim.policyRevision,
  }, resolved.playbook)
  return governedOutcome(agent, result)
}

function governedOutcome(agent: CustomAgentRow, result: RunOutcome): AgentRunOutcome {
  if (result.state === "succeeded") return { agentId: agent.id, agentName: agent.name, fired: true }
  return { agentId: agent.id, agentName: agent.name, fired: false, reason: result.state === "failed" || result.state === "unknown" || result.state === "lease_lost" ? result.reason : `run ${result.state}` }
}

/**
 * Resume claims for governed runs that are ready to continue (approval decided, due, restart recovery).
 * While the governed executor is off nothing can have been run, so a resumable run is finished truthfully
 * rather than left open: `skipped` when it has no recorded commands, `failed` (evidence kept) when it does.
 * Enabling execution replaces the body with `runPlaybook` from `agent-os/run-executor.ts` and a playbook
 * registry; that is a separate, reviewed change.
 */
export async function drainResumableGovernedRuns(supabase: SupabaseClient, max = 10): Promise<number> {
  let handled = 0
  for (let i = 0; i < max; i++) {
    const workerId = randomUUID()
    const claim = await claimResumableRun(supabase, { workerId })
    if (claim.outcome === "none") break
    handled += 1
    if (governedExecutorEnabled()) {
      const resolved = await resolveGovernedPlaybook({ db: supabase, shopId: claim.shopId, agentId: claim.agentId, definitionSnapshot: claim.definitionSnapshot })
      if (resolved.ok) {
        await runPlaybook({ db: supabase, checks: serviceEffectChecks(supabase) }, {
          lease: claim.lease,
          shopId: claim.shopId,
          agentId: claim.agentId,
          definitionSnapshot: resolved.definition,
          policyRevision: claim.policyRevision,
        }, resolved.playbook)
        continue
      }
    }
    const commands = await supabase
      .from("agent_run_commands")
      .select("id", { count: "exact", head: true })
      .eq("run_id", claim.lease.runId)
      .eq("shop_id", claim.shopId)
    const hasCommands = commands.error ? true : (commands.count ?? 0) > 0
    const state = hasCommands ? "failed" : "skipped"
    const reason = governedExecutorEnabled()
      ? "this run has no supported governed playbook"
      : "governed execution is not enabled yet, nothing further was run"
    const done = await finishScheduledAgentRun(supabase, {
      runId: claim.lease.runId, workerId, attempt: claim.lease.attempt, state, fired: false, reason, errorCode: "governed_executor_disabled",
    })
    if (!done) await markScheduledAgentRunUnknown(supabase, claim.lease.runId)
  }
  return handled
}

/**
 * One-shot fire of a single agent. Used by the "Run now" button.
 * Bypasses the cadence check — the operator explicitly asked.
 */
export async function runCustomAgent(
  supabase: SupabaseClient,
  agent: CustomAgentRow
): Promise<AgentRunOutcome> {
  const triggerSource: TriggerSource = "manual"

  async function recordAndReturn(
    outcome: AgentRunOutcome
  ): Promise<AgentRunOutcome> {
    await recordAgentRun(supabase, {
      agentId: agent.id,
      shopId: agent.shop_id,
      triggerSource,
      outcome,
    })
    return outcome
  }

  try {
    if (await isGovernedAgent(supabase, agent.id)) {
      return recordAndReturn({ agentId: agent.id, agentName: agent.name, fired: false, reason: GOVERNED_ONLY_REASON })
    }
  } catch {
    return {
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "could not verify this agent's governance state — nothing was run",
    }
  }
  // Commercial lapse gate: no NEW paid work unless billing is active. Nothing is disabled.
  const billingGate = await assessCommercialExecution(supabase, agent.shop_id)
  if (!billingGate.allowed) {
    return recordAndReturn({ agentId: agent.id, agentName: agent.name, fired: false, reason: billingBlockedReason(billingGate) })
  }
  const handler = resolveScheduledHandler(agent)
  if (!handler) {
    return recordAndReturn({
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "no runnable recipe or free-form plan on this agent",
    })
  }
  const shop = await loadShop(supabase, agent.shop_id)
  if (!shop) {
    return recordAndReturn({
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "shop not found",
    })
  }
  if (FEATURES.paywall && !isPaid(shop)) {
    return recordAndReturn({
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "requires a paid plan",
    })
  }
  if (FEATURES.paywall && (await isOverCreditLimit(supabase, shop))) {
    return recordAndReturn({
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason:
        "credit allowance used up — add a credit pack in Billing or wait for the next period",
    })
  }
  if (shop.simulation_mode) {
    return recordAndReturn({
      agentId: agent.id,
      agentName: agent.name,
      fired: false,
      reason: "shadow mode — nothing staged",
    })
  }
  const outcome = await maybeAutoExecute(
    supabase,
    shop,
    agent,
    await handler(supabase, shop, agent)
  )
  if (outcome.fired) {
    await stampFired(supabase, agent.id, agent.shop_id)
    await meterDrafts(supabase, agent.shop_id, agent.id, outcome)
  }
  return recordAndReturn(outcome)
}

/**
 * Locked menu (GRADIA_PRICING.md): 1 credit per outreach draft staged.
 * The run itself is plumbing — never metered; a fired run that staged
 * nothing costs nothing.
 */
async function meterDrafts(
  supabase: SupabaseClient,
  shopId: string,
  agentId: string,
  outcome: AgentRunOutcome
): Promise<void> {
  const drafts = outcome.pendingActionIds?.length ?? 0
  if (drafts <= 0) return
  const priced = priceUsage(await getPricing(supabase), "outreach_draft", drafts)
  await recordUsage(supabase, shopId, "outreach_draft", {
    quantity: drafts,
    credits: priced.credits,
    wholesaleCost: priced.wholesale_cost,
    retailCost: priced.retail_cost,
    refId: agentId,
  })
}

/**
 * Cron tick. Iterates every enabled custom agent and fires the ones
 * whose schedule is open AND haven't fired within their minimum gap.
 * Errors per-agent are caught so one bad recipe can't poison the rest.
 */
export async function runScheduledAgents(
  supabase: SupabaseClient
): Promise<{ considered: number; fired: number; outcomes: AgentRunOutcome[] }> {
  const now = new Date()
  const { data, error } = await supabase
    .from("custom_agents")
    .select("*")
    .eq("enabled", true)
  if (error) {
    throw new Error(`runScheduledAgents query failed: ${error.message}`)
  }
  const agents = (data as CustomAgentRow[] | null) ?? []

  const outcomes: AgentRunOutcome[] = []
  let fired = 0

  // Restart recovery for governed runs: classify every run whose lease expired from its own evidence
  // (in-flight attempts become UNKNOWN, never retried), then hand any resumable run to the one
  // governed path. DB-only and legacy-neutral: it never touches a run without a definition binding, and a
  // failure here must not stop the other agents from running.
  try {
    await recoverStaleRuns(supabase)
    await drainResumableGovernedRuns(supabase)
  } catch (err) {
    console.error("[agent-runtime] governed run recovery failed:", err)
  }

  // Governed agents (a definition state row exists) run only through bound claims. If this cannot
  // be read, nothing runs: a governed agent must never be executed as a legacy one by mistake.
  const governedStates = await loadGovernedAgentStates(
    supabase,
    agents.map((a) => a.id)
  )

  // Cache shop loads — many shops may have multiple agents.
  const shopCache = new Map<string, ShopRow | null>()
  async function getShop(shopId: string): Promise<ShopRow | null> {
    if (!shopCache.has(shopId)) {
      shopCache.set(shopId, await loadShop(supabase, shopId))
    }
    return shopCache.get(shopId) ?? null
  }

  // Commercial lapse gate, once per shop per tick, BEFORE any claim or recipe work. A blocked
  // shop's agents are skipped for this tick only: nothing is disabled, edited or deleted.
  const gateCache = new Map<string, Awaited<ReturnType<typeof assessCommercialExecution>>>()
  async function billingGateFor(shopId: string) {
    if (!gateCache.has(shopId)) gateCache.set(shopId, await assessCommercialExecution(supabase, shopId))
    return gateCache.get(shopId)!
  }

  for (const agent of agents) {
    let claimContext:
      | { runId: string; attempt: number; workerId: string }
      | null = null
    try {
      const billingGate = await billingGateFor(agent.shop_id)
      if (!billingGate.allowed) {
        outcomes.push({ agentId: agent.id, agentName: agent.name, fired: false, reason: billingBlockedReason(billingGate) })
        continue
      }
      const governedState = governedStates.get(agent.id)
      if (governedState) {
        const governedOutcome = await runGovernedScheduledAgent(
          supabase,
          agent,
          governedState,
          now,
          (ctx) => {
            claimContext = ctx
          }
        )
        if (governedOutcome) outcomes.push(governedOutcome)
        continue
      }
      const selectedHandler = resolveScheduledHandler(agent)
      if (!selectedHandler) {
        const outcome: AgentRunOutcome = {
          agentId: agent.id,
          agentName: agent.name,
          fired: false,
          reason: "no runnable recipe or free-form plan",
        }
        outcomes.push(outcome)
        await recordAgentRun(supabase, {
          agentId: agent.id,
          shopId: agent.shop_id,
          triggerSource: "schedule",
          outcome,
        })
        continue
      }
      const decision = shouldFireOnSchedule(agent, now)
      if (!decision.fire) {
        const outcome: AgentRunOutcome = {
          agentId: agent.id,
          agentName: agent.name,
          fired: false,
          reason: decision.reason,
        }
        outcomes.push(outcome)
        // recordAgentRun filters out the noisy "schedule not open" /
        // "fired recently" cases via shouldRecordOutcome — no-op for
        // those, persists meaningful skips like "no schedule on config".
        await recordAgentRun(supabase, {
          agentId: agent.id,
          shopId: agent.shop_id,
          triggerSource: "schedule",
          outcome,
        })
        continue
      }

      const schedule = agent.config.schedule
      if (!schedule) {
        // shouldFireOnSchedule already rejects this; keep the explicit guard so
        // a future decision change cannot create an unkeyed scheduled claim.
        throw new Error("eligible scheduled agent has no schedule")
      }
      const workerId = randomUUID()
      const claim = await claimScheduledAgentRun(supabase, {
        agentId: agent.id,
        triggerKey: scheduledAgentTriggerKey(schedule, now),
        workerId,
      })
      if (claim.outcome !== "claimed") {
        const reason =
          claim.outcome === "active_duplicate"
            ? "already running for this schedule window"
            : claim.outcome === "unknown"
              ? "previous attempt outcome unknown — reconciliation required"
              : claim.outcome === "open_duplicate"
                ? "this schedule window already has open work that is waiting or paused"
                : claim.outcome === "terminal_duplicate"
                  ? "schedule window already handled"
                  : "agent disabled before its schedule claim"
        outcomes.push({
          agentId: agent.id,
          agentName: agent.name,
          fired: false,
          reason,
        })
        continue
      }
      claimContext = {
        runId: claim.runId,
        attempt: claim.attempt,
        workerId,
      }
      if (claim.shopId !== agent.shop_id) {
        throw new Error("scheduled claim returned a different shop")
      }
      // The agent became governed after this tick read its state, so the database answered with a
      // bound claim. This legacy path must never interpret or execute a governed definition: record
      // the window as skipped and let the next tick take the governed path.
      if (claim.governed) {
        const outcome: AgentRunOutcome = {
          agentId: agent.id,
          agentName: agent.name,
          fired: false,
          reason: "agent became governed during this run — nothing was run",
        }
        const done = await finishScheduledAgentRun(supabase, {
          runId: claim.runId,
          workerId,
          attempt: claim.attempt,
          state: "skipped",
          fired: false,
          reason: outcome.reason,
          errorCode: "governed_during_tick",
        })
        if (!done) await markScheduledAgentRunUnknown(supabase, claim.runId)
        outcomes.push(outcome)
        continue
      }

      const parsedDefinition = parseAgentConfig(claim.definitionSnapshot)
      if (!parsedDefinition.ok) {
        throw new Error("claimed agent definition is invalid")
      }
      const claimedAgent: CustomAgentRow = {
        ...agent,
        config: parsedDefinition.config,
      }
      const handler = resolveScheduledHandler(claimedAgent)

      const finish = async (
        outcome: AgentRunOutcome,
        state: "succeeded" | "skipped" | "failed",
        errorCode?: string
      ): Promise<boolean> => {
        if (!claimContext) return false
        return finishScheduledAgentRun(supabase, {
          runId: claimContext.runId,
          workerId: claimContext.workerId,
          attempt: claimContext.attempt,
          state,
          fired: state === "succeeded",
          reason: outcome.reason,
          stats: outcome.stats,
          pendingActionIds: outcome.pendingActionIds,
          errorCode,
        })
      }

      if (!handler) {
        const outcome: AgentRunOutcome = {
          agentId: agent.id,
          agentName: agent.name,
          fired: false,
          reason: "claimed definition has no runnable recipe or free-form plan",
        }
        if (!(await finish(outcome, "skipped"))) {
          await markScheduledAgentRunUnknown(supabase, claim.runId)
        }
        outcomes.push(outcome)
        continue
      }

      const shop = await getShop(claim.shopId)
      if (!shop) {
        const outcome: AgentRunOutcome = {
          agentId: agent.id,
          agentName: agent.name,
          fired: false,
          reason: "shop missing",
        }
        if (!(await finish(outcome, "skipped"))) {
          await markScheduledAgentRunUnknown(supabase, claim.runId)
        }
        outcomes.push(outcome)
        continue
      }
      // Scheduled (background) firing requires a paid plan — Core and
      // Package 2 both qualify; free/past_due get nothing (no free packages).
      // Whether a fired agent stages-only or auto-sends is decided downstream
      // by resolveAgentMode (autonomy = Package 2). This gate only governs
      // whether the scheduler runs the agent at all.
      if (FEATURES.paywall && !isPaid(shop)) {
        const outcome: AgentRunOutcome = {
          agentId: agent.id,
          agentName: agent.name,
          fired: false,
          reason: "requires a paid plan",
        }
        if (!(await finish(outcome, "skipped"))) {
          await markScheduledAgentRunUnknown(supabase, claim.runId)
        }
        outcomes.push(outcome)
        continue
      }
      if (FEATURES.paywall && (await isOverCreditLimit(supabase, shop))) {
        const outcome: AgentRunOutcome = {
          agentId: agent.id,
          agentName: agent.name,
          fired: false,
          reason: "credit limit reached",
        }
        if (!(await finish(outcome, "skipped"))) {
          await markScheduledAgentRunUnknown(supabase, claim.runId)
        }
        outcomes.push(outcome)
        continue
      }
      if (shop.simulation_mode) {
        const outcome: AgentRunOutcome = {
          agentId: agent.id,
          agentName: agent.name,
          fired: false,
          reason: "shadow mode — nothing staged",
        }
        if (!(await finish(outcome, "skipped"))) {
          await markScheduledAgentRunUnknown(supabase, claim.runId)
        }
        outcomes.push(outcome)
        continue
      }
      const outcome = await maybeAutoExecute(
        supabase,
        shop,
        claimedAgent,
        await handler(supabase, shop, claimedAgent)
      )
      if (outcome.fired) {
        await stampFired(supabase, claimedAgent.id, claimedAgent.shop_id)
        await meterDrafts(
          supabase,
          claimedAgent.shop_id,
          claimedAgent.id,
          outcome
        )
      }
      const state = outcome.fired ? "succeeded" : "skipped"
      if (!(await finish(outcome, state))) {
        await markScheduledAgentRunUnknown(supabase, claim.runId)
        outcomes.push({
          agentId: agent.id,
          agentName: agent.name,
          fired: false,
          reason: "run completion was not confirmed — reconciliation required",
        })
        continue
      }
      if (outcome.fired) fired += 1
      outcomes.push(outcome)
    } catch (err) {
      console.error("[agent-runtime] agent crashed:", agent.id, err)
      const message = (err instanceof Error ? err.message : String(err)).slice(
        0,
        1000
      )
      const outcome: AgentRunOutcome = {
        agentId: agent.id,
        agentName: agent.name,
        fired: false,
        reason: message,
      }
      outcomes.push(outcome)
      if (claimContext) {
        try {
          const completed = await finishScheduledAgentRun(supabase, {
            runId: claimContext.runId,
            workerId: claimContext.workerId,
            attempt: claimContext.attempt,
            state: "failed",
            fired: false,
            reason: message,
            errorCode: "runtime_error",
          })
          if (!completed) {
            await markScheduledAgentRunUnknown(supabase, claimContext.runId)
          }
        } catch (finishError) {
          console.error(
            "[agent-runtime] failed to persist crashed run:",
            agent.id,
            finishError
          )
        }
      } else {
        await recordAgentRun(supabase, {
          agentId: agent.id,
          shopId: agent.shop_id,
          triggerSource: "schedule",
          outcome,
        })
      }
    }
  }

  return { considered: agents.length, fired, outcomes }
}

