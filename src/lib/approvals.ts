import { isDelegable } from "@/lib/delegated-approvals"
import { claimWhisperEmailTransport } from "@/lib/service-purpose"
import { isRecordAction, type RecordCommand } from "@/lib/control-center/record-command"
/**
 * Shared approval engine. The dashboard action (and, before CLEANUP-001, the Slack callback) and the
 * /approvals dashboard call into these helpers so the actual claim → execute
 * → finalize flow lives in one place. Helpers take any SupabaseClient — pass
 * a service-role client for server-side callers (no user session) or a
 * user-session client for the dashboard (RLS naturally limits scope).
 *
 * Two action types are supported:
 *   - create_lead: insert a row into `leads` (customer auto-resolved)
 *   - add_note:    insert a row into `interactions` (channel='note')
 */

import { followUpFooter, needsFooter } from "@/lib/email-footer"
import { canEmail, canText } from "@/lib/follow-up-route"
import { staleMessageReason } from "@/lib/message-freshness"
import { servicePayload, claimServiceExecution, completeServiceExecution, auditServiceActionRetry, serviceActionIsUnspent } from "@/lib/service-purpose"
import { validTenantReferences } from "@/lib/tenant-references"
import { recheckBeforeEffect } from "@/lib/approval-pre-effect"
import { readGoogleAccess } from "@/lib/google-access"
import { linkRefusalMessage, namesLead, readLinkedDraftOutcome, resolveNamedQuoteLead, type QuoteLeadLink } from "@/lib/quote-lead-link"
import type { SupabaseClient } from "@supabase/supabase-js"

import { dispatchAgentEvent } from "@/lib/agent-events"
import {
  blockingConflicts,
  checkAvailability,
  emitConflictEvent,
  internalFailureCode,
  resolveConflictPolicy,
  summarizeAvailability,
  unverifiedAvailabilitySummary,
  validateConflictOverride,
  type AvailabilitySummary,
  type ConflictOverride,
  type ConflictPolicyContext,
} from "@/lib/availability"
import {
  coveredAppointmentIds,
  writeAppointmentSerialized,
  type SerializedWriteResult,
} from "@/lib/appointment-write"
import {
  createCalendarEvent,
  deleteCalendarEvent,
  getAccessTokenForShop as getAurinkoAccessTokenForShop,
  sendEmailMessage,
  updateCalendarEventTime,
} from "@/lib/aurinko"
import { readCalendars } from "@/lib/shop-calendars"
import { recordActionDecision } from "@/lib/decision-log"
import { FEATURES } from "@/lib/features"
import { reportTenantScopeViolation } from "@/lib/monitoring"
import { creditStop, recordUsage } from "@/lib/credits"
import { getPricing, priceUsage, smsSegments } from "@/lib/pricing"
import { findCustomerByChannel, findOrCreateCustomer } from "@/lib/customers"
import { pushBookingToCrm, pushLeadToCrm } from "@/lib/crm-provider"
import { recordInteraction } from "@/lib/memory"
import { evaluateSmsSendPolicy, evaluateCustomerSendPolicy, type SendCategory } from "@/lib/send-policy"
import { capturedLeadSource } from "@/lib/lead-source"
import { moveLeadToStage, stageFromLegacyStatus } from "@/lib/pipeline"
import { buildQuoteLineItem, computeQuoteTotals, matchMenuServices } from "@/lib/quotes"
import { parseVehicle } from "@/lib/vehicle"
import { upsertCustomerVehicle, vehiclesByCustomerIds } from "@/lib/vehicles"
import { bookingZone, formatDateTime, resolveTimeZone } from "@/lib/shop-day"
import { draftBookingConfirmationSms } from "@/lib/sms-drafter"
import { bookingDurationHold, resolveBookingDuration } from "@/lib/booking-duration"
import { smsGateForShop } from "@/lib/telephony-provider"
import {
  defaultStatusCallbackUrl,
  resolveTwilioCredentials,
  sendOutboundSms,
} from "@/lib/twilio"
import type {
  AppointmentRow,
  CrmStage,
  LeadStatus,
  PendingActionStatus,
  PendingActionType,
  QuoteRow,
  ServiceRow,
  ShopRow,
} from "@/lib/types/database"

export type Decider = {
  slackUserId?: string
  userId?: string
}

export type LeadProposal = {
  customer_name: string
  phone: string
  car_info: string | null
  pin_notes: string | null
  status: LeadStatus
}

export type NoteProposal = {
  content: string
  customer_name: string | null
  phone: string | null
}

export type BookingProposal = {
  customer_id?: string | null
  customer_name: string
  phone: string
  car_info: string | null
  service: string | null
  iso_start_time: string
  duration_minutes: number
  timezone: string | null
  email: string | null
  pin_notes: string | null
  /** P0-009: set when the booking was staged from a quote acceptance. The
   *  executor RE-VALIDATES both against claimed.shop_id (never trusted as
   *  authorization) and reuses the quote's existing lead instead of creating
   *  a duplicate. Absent on voice-originated bookings and old in-flight
   *  payloads — those keep the create-lead behavior unchanged. */
  quote_id?: string | null
  lead_id?: string | null
  /** Call Copilot only: the create_lead action staged from the same reviewed
   *  call, substituted by the database (never by a caller). Resolved ONLY to
   *  that exact approved action's recorded result; when it does not resolve,
   *  no fallback lead is ever created. */
  lead_action_id?: string | null
}

export type SmsProposal = {
  to_phone: string
  body: string
  customer_name: string | null
  customer_id: string | null
  /** Source-side context — what prompted this draft (e.g. inbound message ID, agent name). */
  reason: string | null
  /** Safe-send classification (B2). Marketing needs explicit channel consent; unknown categories are held. */
  service_proof?: string | null
  category?: SendCategory
}

export type EmailProposal = {
  service_proof?: string | null
  category?: SendCategory
  to_email: string
  subject: string
  body: string
  customer_name: string | null
  customer_id: string | null
  reason: string | null
}

type ClaimedAction = {
  result_id?: string | null
  id: string
  shop_id: string
  action_type: PendingActionType
  payload: Record<string, unknown>
}

export type ApprovalSuccess =
  | { status: "executed"; actionType: RecordCommand["type"]; resultId: string; proposal: Record<string, unknown> }
  | {
      status: "executed"
      actionType: "create_lead"
      resultId: string
      proposal: LeadProposal
    }
  | {
      status: "executed"
      actionType: "add_note"
      resultId: string
      proposal: NoteProposal
    }
  | {
      status: "executed"
      actionType: "book_appointment"
      resultId: string
      proposal: BookingProposal
      calendarEventId: string | null
      /** The job stands in Gradia, but Google Calendar did not confirm it. */
      calendarUnconfirmed?: true
    }
  | {
      status: "executed"
      actionType: "reschedule_appointment"
      resultId: string
      proposal: Record<string, unknown>
      calendarUnconfirmed?: true
    }
  | {
      status: "executed"
      actionType: "cancel_appointment"
      resultId: string
      proposal: Record<string, unknown>
      calendarUnconfirmed?: true
    }
  | {
      status: "executed"
      actionType: "send_sms"
      resultId: string
      proposal: SmsProposal
      messageSid: string
    }
  | {
      status: "executed"
      actionType: "send_email"
      resultId: string
      proposal: EmailProposal
    }
  | {
      status: "executed"
      actionType: "create_quote"
      resultId: string
      proposal: Record<string, unknown>
      /** Whether the draft is linked to the lead the proposal named, and if not, why. */
      leadLink?: QuoteLeadLink
    }
  | { status: "already_decided" }

export type ApprovalResult =
  | ({ ok: true } & ApprovalSuccess)
  | {
      ok: false
      error: string
      /** Structured conflict info when an availability refusal caused the
       *  failure (P0-004) — the same summary written back onto the card. */
      availability?: AvailabilitySummary
    }

export type DecisionSuccess =
  | { status: "claimed"; actionType: RecordCommand["type"]; proposal: Record<string, unknown> }
  | { status: "claimed"; actionType: "create_lead"; proposal: LeadProposal }
  | { status: "claimed"; actionType: "add_note"; proposal: NoteProposal }
  | {
      status: "claimed"
      actionType: "book_appointment"
      proposal: BookingProposal
    }
  | { status: "claimed"; actionType: "send_sms"; proposal: SmsProposal }
  | {
      status: "claimed"
      actionType: "reschedule_appointment"
      proposal: Record<string, unknown>
    }
  | {
      status: "claimed"
      actionType: "cancel_appointment"
      proposal: Record<string, unknown>
    }
  | { status: "claimed"; actionType: "send_email"; proposal: EmailProposal }
  | {
      status: "claimed"
      actionType: "create_quote"
      proposal: Record<string, unknown>
    }
  | { status: "already_decided" }

export type DecisionResult =
  | ({ ok: true } & DecisionSuccess)
  | { ok: false; error: string }

/**
 * P0-011 (audit C-2): the claim is TENANT-BOUND. `shopId` must come from a
 * trusted server-side source (the caller's RLS-resolved session shop, a
 * cron-loaded shop row, or — historically, for Slack — the shop of the card WE posted),
 * never from request input. The `.eq("shop_id")` predicate makes a claim
 * against another tenant's action match zero rows, atomically, regardless of
 * which client (session or service-role) runs it.
 */
async function claimPendingAction(
  supabase: SupabaseClient,
  pendingId: string,
  shopId: string,
  nextStatus: PendingActionStatus,
  decider: Decider
): Promise<ClaimedAction | null> {
  const updates: Record<string, unknown> = {
    status: nextStatus,
    decided_at: new Date().toISOString(),
  }
  if (decider.slackUserId) updates.decided_by_slack = decider.slackUserId
  if (decider.userId) updates.decided_by_user = decider.userId

  const { data, error } = await supabase
    .from("pending_actions")
    .update(updates)
    .eq("id", pendingId)
    .eq("shop_id", shopId)
    .in("status", ["pending", "edit_requested"])
    .select("id, shop_id, action_type, payload")
    .maybeSingle()

  if (error) {
    throw error
  }
  const claimed = (data as ClaimedAction | null) ?? null

  // Observability (attack/bug signal, not noise): distinguish "already
  // decided" from "exists under ANOTHER shop". The probe is best-effort and
  // read-only — enforcement already happened atomically in the predicate
  // above. Under a session client, RLS hides foreign rows and the probe
  // stays silent (cross-tenant was impossible there to begin with).
  if (!claimed) {
    const { data: probe } = await supabase
      .from("pending_actions")
      .select("id, shop_id")
      .eq("id", pendingId)
      .maybeSingle()
    const row = probe as { id: string; shop_id: string } | null
    if (row && row.shop_id !== shopId) {
      reportTenantScopeViolation({
        surface: "approvals.claimPendingAction",
        notifyExternally: false,
        authorizedShopId: shopId,
        rowShopId: row.shop_id,
        rowId: pendingId,
        detail: `attempted status → ${nextStatus}`,
      })
    }
  }
  return claimed
}

async function rollbackClaim(
  supabase: SupabaseClient,
  claimed: ClaimedAction
): Promise<void> {
  await supabase
    .from("pending_actions")
    .update({
      status: "pending",
      decided_at: null,
      decided_by_slack: null,
      decided_by_user: null,
    })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)
}

/**
 * Call Copilot proposals: the claim re-verified consent, evidence, requester, definition and CRM identity, but a booking,
 * a draft quote and a text run AFTER that transaction committed. Ask the database again immediately before the effect;
 * anything but an explicit yes releases the claim and does nothing. Every other action answers yes unchanged.
 */
async function denyBeforeEffect(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  /** Optional: told whether the database confirmed this action is a Call Copilot proposal. */
  seen?: { callProposal: boolean }
): Promise<ApprovalResult | null> {
  const check = await recheckBeforeEffect(supabase, claimed)
  if (check.allowed && seen) seen.callProposal = check.callProposal
  if (check.allowed) return null
  await rollbackClaim(supabase, claimed)
  return { ok: false, error: check.message }
}

async function executeCreateLead(
  supabase: SupabaseClient,
  claimed: ClaimedAction
): Promise<ApprovalResult> {
  const proposal = claimed.payload as unknown as LeadProposal

  // Call Copilot proposals: re-verify immediately before the first domain write. Every other lead answers yes unchanged.
  {
    const denied = await denyBeforeEffect(supabase, claimed)
    if (denied) return denied
  }

  const customerResult = await findOrCreateCustomer(supabase, claimed.shop_id, {
    name: proposal.customer_name,
    phone: proposal.phone,
  })

  if (!customerResult.ok) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: `Customer resolution failed: ${customerResult.error}`,
    }
  }

  // Structured vehicle (L3/C1) — parse car_info once, land it in the
  // vehicles table on the customer (also write-through to the deprecated
  // flat columns), and link the lead to it after insert. vehicle_id lives
  // OUTSIDE the insert so a pre-C1-migration DB still creates the lead.
  const vehicle = parseVehicle(proposal.car_info)
  const vehicleId = await upsertCustomerVehicle(
    supabase,
    claimed.shop_id,
    customerResult.customer.id,
    vehicle
  )

  const { data: created, error: insertErr } = await supabase
    .from("leads")
    .insert({
      shop_id: claimed.shop_id,
      customer_id: customerResult.customer.id,
      customer_name: proposal.customer_name,
      phone: proposal.phone,
      car_info: proposal.car_info,
      vehicle_make: vehicle.make,
      vehicle_model: vehicle.model,
      vehicle_year: vehicle.year,
      vehicle_color: vehicle.color,
      pin_notes: proposal.pin_notes,
      status: proposal.status,
    })
    .select("id")
    .single()

  if (insertErr || !created) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: insertErr?.message ?? "Lead insert failed" }
  }

  const source = capturedLeadSource(claimed.payload)
  if (vehicleId || source) {
    // Best-effort — only reachable when the C1 migration is applied.
    await supabase
      .from("leads")
      .update({ ...(vehicleId ? { vehicle_id: vehicleId } : {}), ...(source ? { source } : {}) })
      .eq("id", created.id)
  }
  // Auto-move (C2, code): an agent-captured lead lands on the board.
  await moveLeadToStage(
    supabase,
    claimed.shop_id,
    created.id,
    stageFromLegacyStatus(proposal.status),
    { by: "system" }
  )

  await supabase
    .from("pending_actions")
    .update({ result_id: created.id })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)

  // Best-effort CRM push (Jobber, …). Never blocks the
  // approval; the seam pushes to every connected CRM independently.
  try {
    await pushLeadToCrm({
      supabase,
      shopId: claimed.shop_id,
      customerId: customerResult.customer.id,
      customerName: proposal.customer_name,
      phone: proposal.phone || null,
    })
  } catch (err) {
    console.warn("[approvals] CRM lead push failed:", err)
  }

  return {
    ok: true,
    status: "executed",
    actionType: "create_lead",
    resultId: created.id,
    proposal,
  }
}

async function executeAddNote(
  supabase: SupabaseClient,
  claimed: ClaimedAction
): Promise<ApprovalResult> {
  const proposal = claimed.payload as unknown as NoteProposal
  const content = (proposal.content ?? "").trim()

  if (!content) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: "Note content is empty" }
  }

  // Best-effort customer attachment — only if a phone was extracted.
  let customerId: string | null = null
  if (proposal.phone?.trim()) {
    const customer = await findCustomerByChannel(supabase, claimed.shop_id, {
      phone: proposal.phone,
    })
    if (customer) customerId = customer.id
  }

  const result = await recordInteraction(supabase, {
    shopId: claimed.shop_id,
    customerId,
    channel: "note",
    role: "gradia",
    content,
    metadata: {
      source: "whisper",
      pending_action_id: claimed.id,
      mentioned_name: proposal.customer_name ?? null,
      mentioned_phone: proposal.phone ?? null,
    },
  })

  if (!result.ok) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: `Note save failed: ${result.error}` }
  }

  await supabase
    .from("pending_actions")
    .update({ result_id: result.id })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)

  return {
    ok: true,
    status: "executed",
    actionType: "add_note",
    resultId: result.id,
    proposal,
  }
}

/**
 * Atomically claims a pending action and executes it. Idempotent — a second
 * call with the same id returns `already_decided`. On execution failure, the
 * row is rolled back to `pending` so the human can retry.
 */
export type ExecuteApprovalOptions = {
  /**
   * Which D-015/D-016 policy governs calendar writes in this call:
   * "hitl" (default — a human clicked approve) may override a conflict with
   * documented metadata; "automatic" (autopilot / maybeAutoExecute) hard-
   * blocks conflicts, and any override metadata on the payload is IGNORED.
   */
  context?: ConflictPolicyContext
  /**
   * Delegated manager approval of a queued message, quote or booking change. The claim runs on the
   * manager's own session, so SQL proves who is approving and binds the claim
   * to the exact content reviewed. Only after that claim succeeds is the
   * execution client used; the executors need shop credentials and owner-
   * only rows a manager session cannot read. It is never used to authorize.
   */
  delegated?: { expectedReview: string; executionClient: SupabaseClient }
}

export async function executeApproval(
  supabase: SupabaseClient,
  pendingId: string,
  shopId: string,
  decider: Decider,
  options?: ExecuteApprovalOptions
): Promise<ApprovalResult> {
  const context: ConflictPolicyContext = options?.context ?? "hitl"
  let claimed: ClaimedAction | null
  try {
    // Policy, current membership, audit and action claim share one transaction.
    // No read-then-update authorization window and no legacy fallback on errors.
    const { data, error } = options?.delegated
      ? await supabase.rpc("claim_delegated_message", {
          p_shop: shopId, p_action: pendingId, p_expected: options.delegated.expectedReview,
        })
      : await supabase.rpc("claim_control_action", {
          p_shop: shopId, p_action: pendingId, p_actor: decider.userId ?? null,
          p_context: context,
        })
    if (error) return { ok: false, error: "Execution status could not be verified. Review action history before retrying." }
    if (data?.denied) {
      const reasons: Record<string, string> = {
        actor_not_authorized: "Only the current shop owner can approve this action.",
        execution_not_permitted: "The active Control Center policy does not permit this action.",
        explicit_activation_required: "An owner must activate a policy before autonomous actions can run.",
        human_approval_required: "This action requires owner approval.",
        autonomy_entitlement_required: "Autonomous execution is not available for this shop.",
        location_unavailable: "The shop location could not be verified.",
        owner_approval_required: "Only the shop owner can approve this kind of action.",
        review_changed: "This changed or is being edited. Refresh and review it again before approving.",
        // Call Copilot proposals: the call evidence or CRM changed since the proposal was made.
        call_human_approval_required: "Call proposals always need a person to approve them. Nothing ran.",
        call_proposal_edited: "This call proposal was edited after it was created. Create a fresh proposal from the call.",
        call_consent_unavailable: "Consent for this call no longer permits using it. Nothing was changed.",
        call_evidence_changed: "The call evidence changed since this proposal was made. Review the call again.",
        call_requester_revoked: "The person who requested this proposal no longer has access. Create a fresh proposal.",
        call_definition_inactive: "The agent revision behind this proposal is no longer active.",
        call_crm_state_changed: "The customer record changed since this proposal was made. Review it again.",
        call_proposal_expired: "The proposed appointment time has passed. Create a fresh proposal from the call.",
        call_proposal_unknown: "This call proposal could not be found. Nothing ran.",
        // Call Copilot quotes that name a lead: the lead must be saved, this customer's, and not already quoted.
        call_lead_pending: "Approve the lead from this call first. The quote waits for it; nothing was created.",
        call_lead_unconfirmed: "The lead from this call has not been confirmed as saved. Nothing was created. Check the lead, then try again.",
        call_lead_unavailable: "The lead this quote is for was not saved or no longer matches this customer. Nothing was created.",
        call_lead_quoted: "The lead this quote is for already has a quote. Nothing was created.",
      }
      return { ok: false, error: reasons[String(data.denied)] ?? "Execution status could not be verified. Review action history before retrying." }
    }
    if (data?.already_decided === true) claimed = null
    else {
      if (!data || data.id !== pendingId || data.shop_id !== shopId || typeof data.action_type !== "string" || !data.payload || typeof data.payload !== "object" || Array.isArray(data.payload)) {
        return { ok: false, error: "The policy claim could not be verified. Review action history before retrying." }
      }
      claimed = data as ClaimedAction
    }
  } catch {
    return { ok: false, error: "Execution status could not be verified. Review action history before retrying." }
  }

  if (!claimed) {
    // Preserve the existing local-only cross-tenant attack signal. This probe
    // never authorizes execution; session RLS still hides foreign rows.
    try {
      const { data: probe } = await supabase.from("pending_actions").select("id, shop_id").eq("id", pendingId).maybeSingle()
      if (probe && probe.shop_id !== shopId) reportTenantScopeViolation({ surface: "approvals.claimPendingAction", notifyExternally: false, authorizedShopId: shopId, rowShopId: probe.shop_id, rowId: pendingId, detail: "policy claim rejected foreign action" })
    } catch { /* Already-decided/foreign actions never execute, even if telemetry fails. */ }
    await auditServiceActionRetry(supabase, shopId, pendingId)
    return { ok: true, status: "already_decided" }
  }

  if (options?.delegated) {
    // The claim above is the authorization; from here the shop-scoped executors
    // run exactly as they do for an owner. A kind no owner can hand over is released.
    supabase = options.delegated.executionClient
    if (!isDelegable(claimed.action_type)) {
      await rollbackClaim(supabase, claimed)
      return { ok: false, error: "Only the shop owner can approve this kind of action." }
    }
  }

  // Record commands commit validation, audit, domain write and claim atomically.
  // Never reopen an already-committed command after an application read failure.
  if (isRecordAction(claimed.action_type)) {
    if (!claimed.result_id) return { ok: false, error: "Record execution status is uncertain. Review history before retrying." }
    return { ok: true, status: "executed", actionType: claimed.action_type, resultId: claimed.result_id, proposal: claimed.payload }
  }
  if (!await validTenantReferences(supabase, shopId, claimed.payload)) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: "Action reference not found in this shop." }
  }

  switch (claimed.action_type) {
    case "create_lead":
      return executeCreateLead(supabase, claimed)
    case "add_note":
      return executeAddNote(supabase, claimed)
    case "book_appointment":
      return executeBookAppointment(supabase, claimed, { context, decider })
    case "reschedule_appointment":
      return executeRescheduleAppointment(supabase, claimed, {
        context,
        decider,
      })
    case "cancel_appointment":
      return executeCancelAppointment(supabase, claimed)
    case "send_sms":
    case "send_email": {
      const result = claimed.action_type === "send_sms"
        ? await executeSendSms(supabase, claimed)
        : await executeSendEmail(supabase, claimed)
      if (result.ok && result.status === "executed") {
        await markQuoteSent(supabase, claimed, claimed.action_type === "send_sms" ? "sms" : "email")
      }
      return result
    }
    case "create_quote":
      return executeCreateQuote(supabase, claimed)
    default:
      await rollbackClaim(supabase, claimed)
      return {
        ok: false,
        error: `Unsupported action_type: ${claimed.action_type}`,
      }
  }
}

// ---------------------------------------------------------------------------
// P0-004 — execution-time conflict gate (the authoritative check)
// ---------------------------------------------------------------------------

type CalendarExecutionContext = {
  context: ConflictPolicyContext
  decider: Decider
}

type ConflictGateResult =
  | {
      allowed: true
      summary: AvailabilitySummary | null
      override: ConflictOverride | null
      /** Jobs in the other bays at that time, which the write must not refuse for. */
      shared: string[]
    }
  | { allowed: false; error: string; summary: AvailabilitySummary }

/**
 * Re-checks availability at claim time and applies D-015/D-016:
 *   automatic → blocking conflicts hard-refuse; overrides are ignored.
 *   hitl      → blocking conflicts need a valid, authorized, covering
 *               override recorded on the payload (validateConflictOverride).
 * INTERNAL check failure (Gradia's own schedule data unreadable — shop
 * lookup, appointments query, capped fetch, invalid range) fails CLOSED for
 * BOTH contexts (founder policy): no execution, no override offered, the
 * card stays pending/retryable with a structured verification-failure
 * summary. This is distinct from EXTERNAL calendar degradation (timeout /
 * provider error / not connected), which stays advisory: the check itself
 * succeeds, the result carries `calendar: "unchecked"` with its reason, and
 * execution proceeds on Gradia's own data (D-013). Advisory conflicts
 * (hours/capacity) never refuse.
 */
async function evaluateConflictGate(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  exec: CalendarExecutionContext,
  range: { start: Date; end: Date; excludeAppointmentId?: string | null }
): Promise<ConflictGateResult> {
  // The setting is about people's own approvals. Nothing books by itself without this check.
  if (!FEATURES.conflictEnforcement && exec.context !== "automatic") {
    return { allowed: true, summary: null, override: null, shared: [] }
  }
  const checkedAt = new Date().toISOString()
  const policy = resolveConflictPolicy(exec.context)

  let summary: AvailabilitySummary
  let blocking: ReturnType<typeof blockingConflicts>
  let shared: string[]
  try {
    const result = await checkAvailability(supabase, claimed.shop_id, {
      start: range.start,
      end: range.end,
      excludeAppointmentId: range.excludeAppointmentId ?? null,
    })
    summary = summarizeAvailability(result, checkedAt)
    blocking = blockingConflicts(result)
    shared = result.shared ?? []
  } catch (err) {
    // Internal failure → fail closed for BOTH contexts (founder policy).
    // Without a completed Gradia-data check there is no honest "clear", and
    // an override cannot apply — there is no conflict list to override.
    const code = internalFailureCode(err)
    console.warn(
      `[availability] execution-time check failed for shop ${claimed.shop_id} action ${claimed.id} (code=${code}, context=${exec.context}) — refusing, card stays pending:`,
      err instanceof Error ? err.message : err
    )
    return {
      allowed: false,
      error:
        exec.context === "automatic"
          ? "Couldn't verify the slot is free (Gradia's schedule data wasn't readable), so the automatic booking was refused — the card is waiting in Approvals; try again shortly."
          : "Couldn't verify the schedule — Gradia's own availability data wasn't readable, so nothing was booked. This isn't a conflict and can't be overridden; the card stays in Approvals — try again shortly.",
      summary: unverifiedAvailabilitySummary(checkedAt, code),
    }
  }

  if (blocking.length === 0) {
    return { allowed: true, summary, override: null, shared }
  }

  const conflictKeys = summary.conflicts
    .filter((c) => c.severity === "blocking")
    .map((c) => c.key)
  emitConflictEvent("booking_conflict_detected", {
    shopId: claimed.shop_id,
    path: `execute:${claimed.action_type}`,
    actionId: claimed.id,
    conflictKeys,
  })

  if (policy === "hard_block") {
    emitConflictEvent("booking_conflict_blocked_automatic", {
      shopId: claimed.shop_id,
      path: `execute:${claimed.action_type}`,
      actionId: claimed.id,
      conflictKeys,
    })
    return {
      allowed: false,
      error: `That slot is already taken (${blocking[0].label}) — automatic booking refused; it's waiting in Approvals.`,
      summary,
    }
  }

  const overrideCheck = validateConflictOverride(
    (claimed.payload as { conflict_override?: unknown }).conflict_override,
    { approverUserId: exec.decider.userId ?? null, blocking }
  )
  if (!overrideCheck.ok) {
    return {
      allowed: false,
      error: `This time conflicts with ${blocking[0].label} — review the warning and use "Book it anyway" to override (${overrideCheck.reason}).`,
      summary,
    }
  }

  emitConflictEvent("booking_conflict_overridden", {
    shopId: claimed.shop_id,
    path: `execute:${claimed.action_type}`,
    actionId: claimed.id,
    conflictKeys,
  })
  return { allowed: true, summary, override: overrideCheck.override, shared }
}

/** Writes the refreshed availability summary onto the card so the returned-
 *  to-pending card shows current conflicts. Best-effort — a failed write
 *  never masks the refusal itself. */
async function recordAvailabilityOnCard(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  summary: AvailabilitySummary,
  override: ConflictOverride | null
): Promise<void> {
  const payload: Record<string, unknown> = {
    ...claimed.payload,
    availability: summary,
  }
  if (override) payload.conflict_override = override
  const { error } = await supabase
    .from("pending_actions")
    .update({ payload })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)
  if (error) {
    console.warn(
      `[availability] payload availability write failed for action ${claimed.id}: ${error.message}`
    )
  }
}

/**
 * Honest post-race summary: when the serialized write refuses (a conflicting
 * row landed between the gate's check and the write), re-run the central
 * service so the returned-to-pending card shows CURRENT, labeled conflicts.
 * A failed re-run degrades to the structured verification-failure summary —
 * never a fabricated "no conflicts".
 */
async function refreshConflictSummary(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  range: { start: Date; end: Date; excludeAppointmentId?: string | null }
): Promise<AvailabilitySummary> {
  const checkedAt = new Date().toISOString()
  try {
    const result = await checkAvailability(supabase, claimed.shop_id, {
      start: range.start,
      end: range.end,
      excludeAppointmentId: range.excludeAppointmentId ?? null,
    })
    return summarizeAvailability(result, checkedAt)
  } catch (err) {
    return unverifiedAvailabilitySummary(checkedAt, internalFailureCode(err))
  }
}

/**
 * Explicit reconciliation state (P0-004A): when a post-persistence step
 * fails (lead bookkeeping, external calendar sync), the condition is
 * recorded on the action payload so no contradicting state is silent.
 * Best-effort — a failed write never masks the outcome it describes.
 */
async function recordPayloadReconciliation(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  patch: Record<string, unknown>
): Promise<void> {
  const { data } = await supabase
    .from("pending_actions")
    .select("payload")
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)
    .maybeSingle()
  const current =
    ((data as { payload?: Record<string, unknown> } | null)?.payload ??
      claimed.payload) as Record<string, unknown>
  const { error } = await supabase
    .from("pending_actions")
    .update({ payload: { ...current, ...patch } })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)
  if (error) {
    console.warn(
      `[approvals] reconciliation payload write failed for action ${claimed.id}: ${error.message}`
    )
  }
}

/** Audit evidence for an executed override (D-016): one decision-log row
 *  recording who booked through which conflicts, and why. */
async function recordOverrideDecision(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  override: ConflictOverride,
  summary: AvailabilitySummary
): Promise<void> {
  await recordActionDecision(supabase, {
    shopId: claimed.shop_id,
    pendingActionId: claimed.id,
    source: "conflict_override",
    because: `Booked despite a schedule conflict because the owner explicitly overrode it — reason: ${override.reason ?? "(none)"}.`,
    inputs: {
      rule: "conflict_override",
      overridden_by: override.by,
      overridden_at: override.at,
      conflicts: override.conflicts,
      conflict_labels: summary.conflicts
        .filter((c) => c.severity === "blocking")
        .map((c) => c.label),
    },
  })
}

async function loadShopWithToken(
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

/** A job's time as the owner reads it in the customer's file. */
const jobTime = (at: string | Date, shop: ShopRow | null) =>
  formatDateTime(at, resolveTimeZone(shop?.timezone).zone, { withZone: true })

type AppointmentChangeProposal = {
  appointment_id?: string | null
  current_scheduled_at?: string | null
  service?: string | null
  customer_name?: string | null
  phone?: string | null
  new_when?: string | null
  iso_new_start_time?: string | null
  reason?: string | null
}

async function loadAppointmentForChange(
  supabase: SupabaseClient,
  shopId: string,
  proposal: AppointmentChangeProposal
): Promise<AppointmentRow | null> {
  if (!proposal.appointment_id) return null
  const { data } = await supabase
    .from("appointments")
    .select("*")
    .eq("shop_id", shopId)
    .eq("id", proposal.appointment_id)
    .maybeSingle()
  return (data as AppointmentRow | null) ?? null
}

/**
 * Reschedule executor (ALWAYS_HITL — runs only on human approve). Moves
 * the calendar event when one is linked, then the appointments row. Needs
 * a parseable new time — without one the approver edits the card first.
 */
async function executeRescheduleAppointment(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  exec: CalendarExecutionContext
): Promise<ApprovalResult> {
  const proposal = claimed.payload as unknown as AppointmentChangeProposal

  const newStart = proposal.iso_new_start_time
    ? new Date(proposal.iso_new_start_time)
    : null
  if (!newStart || Number.isNaN(newStart.getTime())) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: `No exact new time on this request ("${proposal.new_when ?? "?"}") — edit it in before approving.`,
    }
  }

  const appointment = await loadAppointmentForChange(
    supabase,
    claimed.shop_id,
    proposal
  )
  if (!appointment) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: "Couldn't match this to a booking — find it in Schedule and move it there.",
    }
  }

  const durationMinutes = appointment.duration_minutes ?? 90
  const newEnd = new Date(newStart.getTime() + durationMinutes * 60_000)

  // P0-004: authoritative availability re-check at claim time. The moving
  // appointment excludes itself (and its mirrored calendar event).
  const gate = await evaluateConflictGate(supabase, claimed, exec, {
    start: newStart,
    end: newEnd,
    excludeAppointmentId: appointment.id,
  })
  if (!gate.allowed) {
    await recordAvailabilityOnCard(supabase, claimed, gate.summary, null)
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: gate.error, availability: gate.summary }
  }

  // P0-004A: Gradia durable state FIRST — the serialized move (ends_at rides
  // with scheduled_at, P0-004 gate 8; in-lock re-verify closes the TOCTOU
  // window between the gate above and this write).
  let write: SerializedWriteResult
  try {
    write = await writeAppointmentSerialized(supabase, claimed.shop_id, {
      mode: "move",
      appointmentId: appointment.id,
      start: newStart,
      end: newEnd,
      coveredIds: gate.override
        ? coveredAppointmentIds(gate.override.conflicts)
        : gate.shared,
      // Overlap refusal follows the rollout flag; lock + idempotency always on.
      enforceConflicts: FEATURES.conflictEnforcement,
    })
  } catch (err) {
    console.error(
      `[approvals] appointment move failed for action ${claimed.id} — nothing was moved:`,
      err instanceof Error ? err.message : err
    )
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: `Appointment update failed: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
  if (write.status === "conflict" || write.status === "not_found") {
    const summary = await refreshConflictSummary(supabase, claimed, {
      start: newStart,
      end: newEnd,
      excludeAppointmentId: appointment.id,
    })
    await recordAvailabilityOnCard(supabase, claimed, summary, null)
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error:
        write.status === "not_found"
          ? "Couldn't match this to a booking — find it in Schedule and move it there."
          : "That slot was taken while this card waited — nothing was moved. Review the refreshed conflict and approve again or pick a new time.",
      availability: summary,
    }
  }

  await supabase
    .from("pending_actions")
    .update({ result_id: appointment.id })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)

  // Audit trail — after authoritative persistence: an executed override is
  // recorded (D-016); a degraded check is recorded as "unverified" — never
  // rewritten as clear.
  if (gate.summary && (gate.override || gate.summary.error)) {
    await recordAvailabilityOnCard(supabase, claimed, gate.summary, gate.override)
  }
  if (gate.override && gate.summary) {
    await recordOverrideDecision(supabase, claimed, gate.override, gate.summary)
  }

  // External calendar sync SECOND: the mirror follows the truth. A provider
  // failure here never un-moves the Gradia booking; it is recorded as a
  // synchronization/reconciliation condition, and the owner is told.
  const shop = await loadShopWithToken(supabase, claimed.shop_id)
  let calendarUnconfirmed = false
  if (appointment.aurinko_event_id && appointment.aurinko_calendar_id) {
    try {
      const accessToken = shop
        ? await getAurinkoAccessTokenForShop(supabase, shop)
        : null
      if (!accessToken) {
        throw new Error("calendar not connected / token unavailable")
      }
      await updateCalendarEventTime(
        accessToken,
        appointment.aurinko_calendar_id,
        appointment.aurinko_event_id,
        {
          startIso: newStart.toISOString(),
          endIso: newEnd.toISOString(),
          timezone: appointment.timezone,
        }
      )
    } catch (err) {
      console.error(
        `[approvals] calendar sync failed for moved appointment ${appointment.id} (action ${claimed.id}) — move stands; sync needs reconciliation:`,
        err instanceof Error ? err.message : err
      )
      calendarUnconfirmed = true
      await recordPayloadReconciliation(supabase, claimed, {
        calendar_sync: {
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
          at: new Date().toISOString(),
        },
      })
    }
  }

  await recordInteraction(supabase, {
    shopId: claimed.shop_id,
    customerId: appointment.customer_id,
    channel: "voice",
    role: "system",
    content: `Rescheduled ${proposal.service ?? "appointment"} to ${jobTime(newStart, shop)} (was ${jobTime(appointment.scheduled_at, shop)}).`,
    metadata: { pending_action_id: claimed.id },
  })

  return {
    ok: true,
    status: "executed",
    actionType: "reschedule_appointment",
    resultId: appointment.id,
    proposal,
    ...(calendarUnconfirmed ? { calendarUnconfirmed } : {}),
  }
}

/** Cancel executor (ALWAYS_HITL). Deletes the linked calendar event when
 *  present, then removes the appointments row. */
async function executeCancelAppointment(
  supabase: SupabaseClient,
  claimed: ClaimedAction
): Promise<ApprovalResult> {
  const proposal = claimed.payload as unknown as AppointmentChangeProposal

  const appointment = await loadAppointmentForChange(
    supabase,
    claimed.shop_id,
    proposal
  )
  if (!appointment) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: "Couldn't match this to a booking — find it in Schedule and cancel it there.",
    }
  }

  const shop = await loadShopWithToken(supabase, claimed.shop_id)
  let calendarUnconfirmed = false
  if (appointment.aurinko_event_id && appointment.aurinko_calendar_id) {
    let accessToken: string | null = null
    if (shop) {
      try {
        accessToken = await getAurinkoAccessTokenForShop(supabase, shop)
      } catch (err) {
        console.warn("[approvals] Aurinko token refresh failed:", err)
      }
    }
    if (accessToken) {
      try {
        await deleteCalendarEvent(
          accessToken,
          appointment.aurinko_calendar_id,
          appointment.aurinko_event_id
        )
      } catch (err) {
        await rollbackClaim(supabase, claimed)
        return {
          ok: false,
          error: `Calendar delete failed: ${err instanceof Error ? err.message : String(err)}`,
        }
      }
    } else {
      // No working calendar connection: the job still goes, its event stays behind.
      calendarUnconfirmed = true
    }
  }

  const { error } = await supabase
    .from("appointments")
    .delete()
    .eq("id", appointment.id)
  if (error) {
    return { ok: false, error: `Appointment delete failed: ${error.message}` }
  }

  await supabase
    .from("pending_actions")
    .update({ result_id: appointment.id })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)
  if (calendarUnconfirmed) {
    await recordPayloadReconciliation(supabase, claimed, {
      calendar_sync: { status: "failed", error: "calendar not connected / token unavailable", at: new Date().toISOString() },
    })
  }

  await recordInteraction(supabase, {
    shopId: claimed.shop_id,
    customerId: appointment.customer_id,
    channel: "voice",
    role: "system",
    content: `Cancelled ${proposal.service ?? "appointment"} scheduled for ${jobTime(appointment.scheduled_at, shop)}${proposal.reason ? ` — reason: ${proposal.reason}` : ""}.`,
    metadata: { pending_action_id: claimed.id },
  })

  return {
    ok: true,
    status: "executed",
    actionType: "cancel_appointment",
    resultId: appointment.id,
    proposal,
    ...(calendarUnconfirmed ? { calendarUnconfirmed } : {}),
  }
}

// ---------------------------------------------------------------------------
// P0-009 — quote-backed booking: reuse the quote's existing lead, advance the
// quote to `booked` only after the appointment durably persisted.
// ---------------------------------------------------------------------------

type QuoteLeadRefs = {
  /** Constraints only. A contact lookup must still resolve the same customer. */
  customerIds: Set<string>
  quoteId: string | null
  leadId: string | null
  /** The payload carried refs at all (voice bookings don't). */
  hadRefs: boolean
  fallbackReason: "quote_not_found" | "lead_not_found" | "lead_action_unresolved" | null
  /** The payload named a create_lead action: a lead that does not resolve must
   *  never be replaced by a new one (it would duplicate that action's lead). */
  noFallback: boolean
  /** A quote/lead lookup returned a genuine ERROR (not a clean not-found).
   *  `.maybeSingle()` reports error:null for zero rows, so a non-null error
   *  is a real fault — the caller must FAIL CLOSED rather than create a
   *  replacement lead (that would resurrect the duplicate-card bug). */
  readError: boolean
}

/**
 * Resolve the payload's quote/lead references SERVER-SIDE, scoped to
 * claimed.shop_id. Payload ids are hints, never authorization: a forged or
 * foreign-shop id simply fails to resolve — no cross-tenant row is ever read
 * into the result. When the quote resolves, ITS lead link is the trusted anchor
 * and wins over the payload's lead_id.
 *
 * A clean not-found of a quote-only reference is a documented fallback-to-create.
 * A named lead (lead_id or lead_action_id) that does not resolve is never
 * replaced (`noFallback`): the caller records reconciliation instead.
 * A read ERROR is different: the reference may still be valid, so we surface
 * `readError` and let the caller fail closed instead of duplicating the lead.
 */
async function resolveQuoteLeadRefs(
  supabase: SupabaseClient,
  shopId: string,
  proposal: BookingProposal
): Promise<QuoteLeadRefs> {
  const customerIds = new Set<string>()
  if (proposal.customer_id) customerIds.add(proposal.customer_id)
  const rawQuoteId =
    typeof proposal.quote_id === "string" && proposal.quote_id ? proposal.quote_id : null
  const rawLeadId =
    typeof proposal.lead_id === "string" && proposal.lead_id ? proposal.lead_id : null
  const rawLeadActionId =
    typeof proposal.lead_action_id === "string" && proposal.lead_action_id ? proposal.lead_action_id : null
  if (!rawQuoteId && !rawLeadId && !rawLeadActionId) {
    return { quoteId: null, leadId: null, hadRefs: false, customerIds, fallbackReason: null, noFallback: false, readError: false }
  }
  // A card that names its lead (the exact create_lead action, or the lead itself:
  // the owner's "Book this job" and Call Copilot both name one exact lead) never
  // gets a replacement lead when that one no longer resolves. Only a quote-only
  // or reference-free payload keeps the historical create fallback.
  const noFallback = rawLeadActionId !== null || rawLeadId !== null
  // A lead is named one way only; two at once is never resolved (and never replaced).
  if (rawLeadActionId && (rawLeadId || rawQuoteId)) {
    return { quoteId: null, leadId: null, hadRefs: true, customerIds, fallbackReason: "lead_action_unresolved", noFallback, readError: false }
  }

  let quoteId: string | null = null
  let candidateLeadId = rawLeadId
  let fallbackReason: QuoteLeadRefs["fallbackReason"] = null
  let readError = false
  if (rawLeadActionId) {
    // Only that exact create_lead action, in this shop, approved, through its
    // recorded result. Never by name, phone, e-mail or recency.
    const { data, error } = await supabase
      .from("pending_actions")
      .select("result_id")
      .eq("id", rawLeadActionId)
      .eq("shop_id", shopId)
      .eq("action_type", "create_lead")
      .eq("status", "approved")
      .maybeSingle()
    const resultId = (data as { result_id: string | null } | null)?.result_id ?? null
    if (error) readError = true
    else if (resultId) candidateLeadId = resultId
    else fallbackReason = "lead_action_unresolved"
  }
  if (rawQuoteId) {
    const { data, error } = await supabase
      .from("quotes")
      .select("id, lead_id, customer_id")
      .eq("id", rawQuoteId)
      .eq("shop_id", shopId)
      .maybeSingle()
    const quote = data as { id: string; lead_id: string | null; customer_id: string | null } | null
    if (error) {
      readError = true
    } else if (quote) {
      quoteId = quote.id
      if (quote.customer_id) customerIds.add(quote.customer_id)
      if (quote.lead_id) candidateLeadId = quote.lead_id
    } else {
      fallbackReason = "quote_not_found"
    }
  }

  let leadId: string | null = null
  if (candidateLeadId) {
    const { data, error } = await supabase
      .from("leads")
      .select("id, customer_id")
      .eq("id", candidateLeadId)
      .eq("shop_id", shopId)
      .maybeSingle()
    if (error) {
      readError = true
    } else {
      const lead = data as { id: string; customer_id: string | null } | null
      leadId = lead?.id ?? null
      if (lead?.customer_id) customerIds.add(lead.customer_id)
      if (!leadId) fallbackReason = "lead_not_found"
    }
  } else if (!fallbackReason && !readError) {
    fallbackReason = "lead_not_found"
  }

  return { quoteId, leadId, hadRefs: true, customerIds, fallbackReason, noFallback, readError }
}

/** Outcome of quote/lead bookkeeping. `createFallback` tells the caller
 *  whether it is SAFE to create a fresh lead: true for no-refs (voice/old
 *  payloads) and clean not-founds (deleted/foreign row, per the ticket's
 *  documented fallback); false when a read error means resolution is
 *  uncertain — creating then would risk a duplicate pipeline card. */
type QuoteBookkeepingOutcome = { leadId: string | null; createFallback: boolean }

/**
 * Idempotent quote/lead bookkeeping for a DURABLY persisted quote-backed
 * booking. Runs on the success path AND on both replay fast-paths, so a
 * crash between the appointment write and these writes self-heals on the
 * next execution: the stage move no-ops when the lead is already `booked`,
 * and the guarded quote update matches zero rows once `booked` landed.
 * Never creates a lead itself — it tells the caller whether to.
 */
async function applyQuoteBookingBookkeeping(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  proposal: BookingProposal,
  appointmentId: string,
  opts: { customerId: string | null; vehicleId?: string | null; strictLead?: boolean }
): Promise<QuoteBookkeepingOutcome> {
  const refs = await resolveQuoteLeadRefs(supabase, claimed.shop_id, proposal)
  if (!refs.hadRefs) return { leadId: null, createFallback: true }

  // A lead can change hands while an approval is waiting or its write is in
  // flight. Recheck against the saved appointment, including during recovery.
  if (!opts.customerId || refs.customerIds.size > 1 ||
      (refs.customerIds.size === 1 && !refs.customerIds.has(opts.customerId))) {
    await recordPayloadReconciliation(supabase, claimed, {
      reconciliation: {
        kind: "booking_customer_unverified",
        appointment_id: appointmentId,
        at: new Date().toISOString(),
      },
    })
    return { leadId: null, createFallback: false }
  }

  // A named create_lead action (or a Call Copilot booking that names a lead)
  // never falls back to a fresh lead: that would be a second lead for the
  // same call. The appointment stands; record reconciliation instead.
  if (!refs.leadId && !refs.readError && (refs.noFallback || opts.strictLead)) {
    console.error(
      `[approvals] booking lead reference did not resolve (${refs.fallbackReason ?? "unknown"}) — action ${claimed.id} shop ${claimed.shop_id}; appointment ${appointmentId} stands, NOT creating a second lead`
    )
    await recordPayloadReconciliation(supabase, claimed, {
      reconciliation: {
        kind: "lead_reference_unresolved",
        appointment_id: appointmentId,
        at: new Date().toISOString(),
      },
    })
    return { leadId: null, createFallback: false }
  }

  // Fail closed on a genuine read error: the payload carried a quote/lead
  // reference that may still be valid, so DON'T create a replacement lead
  // (that resurrects the duplicate-card bug). The appointment already stands;
  // record reconciliation and let replay re-resolve once the read recovers.
  if (refs.readError) {
    console.error(
      `[approvals] quote booking lead resolution errored — action ${claimed.id} shop ${claimed.shop_id} quote ${refs.quoteId ?? proposal.quote_id ?? "(none)"}; appointment ${appointmentId} stands, lead linkage needs reconciliation (NOT creating a duplicate)`
    )
    await recordPayloadReconciliation(supabase, claimed, {
      reconciliation: {
        kind: "lead_resolve_error",
        appointment_id: appointmentId,
        quote_id: refs.quoteId ?? proposal.quote_id ?? null,
        at: new Date().toISOString(),
      },
    })
    return { leadId: null, createFallback: false }
  }

  if (refs.leadId) {
    console.warn(
      `[approvals] quote booking resolved existing lead — action ${claimed.id} shop ${claimed.shop_id} quote ${refs.quoteId ?? "(none)"} lead ${refs.leadId} appointment ${appointmentId}`
    )
    await supabase
      .from("appointments")
      .update({ lead_id: refs.leadId })
      .eq("id", appointmentId)
      .eq("shop_id", claimed.shop_id)
    if (opts.vehicleId) {
      // Best-effort — only reachable when the C1 migration is applied.
      await supabase
        .from("leads")
        .update({ vehicle_id: opts.vehicleId })
        .eq("id", refs.leadId)
        .eq("shop_id", claimed.shop_id)
    }
    // Auto-move (C2, code): idempotent — no duplicate stage-history entries.
    await moveLeadToStage(supabase, claimed.shop_id, refs.leadId, "booked", {
      by: "system",
    })
  } else {
    console.warn(
      `[approvals] quote booking falling back to create-lead (${refs.fallbackReason}) — action ${claimed.id} shop ${claimed.shop_id} quote ${refs.quoteId ?? proposal.quote_id ?? "(none)"}`
    )
  }

  if (refs.quoteId) {
    // Best-effort job link — appointments.quote_id exists post-C1-migration.
    await supabase
      .from("appointments")
      .update({ quote_id: refs.quoteId })
      .eq("id", appointmentId)
      .eq("shop_id", claimed.shop_id)

    // Quote status truth (P0-009): `booked` records DURABLE booking success
    // only — this runs strictly after the serialized appointment write
    // returned a persisted row. Guarded so declined/expired are never
    // overwritten and a replay matches zero rows.
    const { data: advanced, error: quoteErr } = await supabase
      .from("quotes")
      .update({ status: "booked", updated_at: new Date().toISOString() })
      .eq("id", refs.quoteId)
      .eq("shop_id", claimed.shop_id)
      .in("status", ["accepted", "viewed", "sent"])
      .select("id")
    if (quoteErr) {
      console.error(
        `[approvals] quote booked-status update failed — action ${claimed.id} quote ${refs.quoteId}; appointment ${appointmentId} stands, quote state needs reconciliation: ${quoteErr.message}`
      )
      await recordPayloadReconciliation(supabase, claimed, {
        reconciliation_quote: {
          kind: "quote_status_stale",
          quote_id: refs.quoteId,
          appointment_id: appointmentId,
          error: quoteErr.message,
          at: new Date().toISOString(),
        },
      })
    } else if ((advanced as { id: string }[] | null)?.length) {
      console.warn(
        `[approvals] quote advanced to booked — action ${claimed.id} shop ${claimed.shop_id} quote ${refs.quoteId} appointment ${appointmentId}`
      )
    }
  }

  // Clean not-found (deleted/foreign lead) falls back to create per the
  // ticket; a resolved lead does not.
  return { leadId: refs.leadId, createFallback: !refs.leadId }
}

/**
 * A booking's one canonical result is the lead it booked, or the appointment when
 * it kept no lead. A re-driven claim (the write committed but its response was
 * lost, so the card went back to pending) must land on that same result: keep one
 * already recorded, otherwise record it, or the card reads "unconfirmed" forever.
 */
async function settleReplayedBookingResult(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  leadId: string | null,
  appointmentId: string
): Promise<{ ok: true; resultId: string } | { ok: false; error: string }> {
  if (claimed.result_id) return { ok: true, resultId: claimed.result_id }
  const resultId = leadId ?? appointmentId
  const { error } = await supabase
    .from("pending_actions")
    .update({ result_id: resultId })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)
  if (error) {
    return {
      ok: false,
      error: `Booking result could not be recorded: ${error.message}`,
    }
  }
  return { ok: true, resultId }
}

const BOOKING_WRITE_UNCERTAIN =
  "We couldn’t verify whether this appointment was saved. Check Gradia’s calendar, then retry this same approval. Don’t create another booking."

type BookingLink = {
  id: string
  customer_id: string | null
  aurinko_calendar_id: string | null
  aurinko_event_id: string | null
}

async function readBookingLink(supabase: SupabaseClient, claimed: ClaimedAction) {
  try {
    const { data, error } = await supabase
      .from("appointments")
      .select("id, customer_id, aurinko_calendar_id, aurinko_event_id")
      .eq("shop_id", claimed.shop_id)
      .eq("pending_action_id", claimed.id)
      .maybeSingle()
    if (error) throw error
    return { ok: true as const, row: data as BookingLink | null }
  } catch {
    console.warn(`[approvals] could not read prior booking for action ${claimed.id}`)
    return { ok: false as const }
  }
}

// An event may already exist. Keep a durable warning without retrying a provider
// write or allowing a diagnostic failure to undo a confirmed appointment.
async function recordUnverifiedLink(supabase: SupabaseClient, claimed: ClaimedAction) {
  try {
    await recordPayloadReconciliation(supabase, claimed, {
      calendar_sync: { status: "unconfirmed", reason: "event_link_unverified", at: new Date().toISOString() },
    })
  } catch {
    console.warn(`[approvals] could not save calendar warning for action ${claimed.id}`)
  }
}

async function finishReplayedBooking(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  proposal: BookingProposal,
  appointmentId: string,
  link: BookingLink | null
): Promise<ApprovalResult> {
  // Both the early read and the serialized write can find a committed job.
  // Repair the same lead, quote and confirmation draft on either path.
  const { leadId } = await applyQuoteBookingBookkeeping(supabase, claimed, proposal, appointmentId, {
    customerId: link?.id === appointmentId ? link.customer_id : null,
  })
  const settled = await settleReplayedBookingResult(supabase, claimed, leadId, appointmentId)
  if (!settled.ok) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: settled.error }
  }
  await ensureBookingConfirmation(supabase, claimed, proposal, appointmentId)
  const calendarEventId = link?.id === appointmentId && link.aurinko_calendar_id?.trim()
    ? link.aurinko_event_id?.trim() || null
    : null
  if (!calendarEventId) await recordUnverifiedLink(supabase, claimed)
  return {
    ok: true,
    status: "executed",
    actionType: "book_appointment",
    resultId: settled.resultId,
    proposal,
    calendarEventId,
    ...(!calendarEventId ? { calendarUnconfirmed: true as const } : {}),
  }
}

async function executeBookAppointment(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  exec: CalendarExecutionContext
): Promise<ApprovalResult> {
  const proposal = claimed.payload as unknown as BookingProposal

  const start = new Date(proposal.iso_start_time)
  if (Number.isNaN(start.getTime())) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: "Booking start time is not a valid ISO date" }
  }

  // A saved appointment would conflict with its own replay. If the lookup
  // failed, keep the same approval pending instead of starting fresh work.
  const prior = await readBookingLink(supabase, claimed)
  if (!prior.ok) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: BOOKING_WRITE_UNCERTAIN }
  }
  if (prior.row?.id) {
    return finishReplayedBooking(supabase, claimed, proposal, prior.row.id, prior.row)
  }

  // Step 6: the booking's length comes from the menu (or the owner's own edit,
  // or a quote's server-computed duration), never from a model or API caller.
  // When the menu can't decide, hold for the owner rather than guess.
  const duration = await resolveBookingDuration(supabase, claimed.shop_id, proposal)
  if (!duration.ok) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: bookingDurationHold(duration.reason, proposal.service) }
  }
  const durationMinutes = duration.minutes
  // The confirmation and every later step describe the length actually booked.
  proposal.duration_minutes = durationMinutes
  const end = new Date(start.getTime() + durationMinutes * 60_000)

  // P0-004: authoritative availability re-check at claim time — data may
  // have changed since this card was staged.
  const gate = await evaluateConflictGate(supabase, claimed, exec, {
    start,
    end,
  })
  if (!gate.allowed) {
    await recordAvailabilityOnCard(supabase, claimed, gate.summary, null)
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: gate.error, availability: gate.summary }
  }

  const shop = await loadShopWithToken(supabase, claimed.shop_id)
  let accessToken: string | null = null
  if (shop) {
    try {
      accessToken = await getAurinkoAccessTokenForShop(supabase, shop)
    } catch (err) {
      console.warn("[approvals] Aurinko token refresh failed:", err)
    }
  }
  // A demo shop books in Gradia only. It has no outside calendar to write to.
  const demo = shop?.is_demo === true
  if (!shop || (!demo && !accessToken)) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error:
        "Connect Google Calendar in Settings, then approve this booking. Nothing was booked.",
    }
  }

  // Shop ownership alone does not prove the lead, quote and contact belong
  // together. Resolve the quote's actual lead before any customer writes.
  const refs = await resolveQuoteLeadRefs(supabase, claimed.shop_id, proposal)
  if (refs.readError || refs.customerIds.size > 1) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: refs.readError
        ? "We couldn’t verify the customer records. Retry this approval."
        : "The customer records on this booking don’t match. Review the lead and quote before approving.",
    }
  }
  const [expectedCustomerId] = refs.customerIds

  // Call Copilot proposals: re-verify immediately before the first domain write (customer resolution).
  const callCheck = { callProposal: false }
  {
    const denied = await denyBeforeEffect(supabase, claimed, callCheck)
    if (denied) return denied
  }

  const customerResult = await findOrCreateCustomer(supabase, claimed.shop_id, {
    name: proposal.customer_name,
    phone: proposal.phone,
    email: proposal.email,
  }, expectedCustomerId)
  if (!customerResult.ok) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: `Customer resolution failed: ${customerResult.error}`,
    }
  }

  // -------------------------------------------------------------------------
  // P0-004A (issue #13): Gradia durable booking state FIRST. The serialized,
  // idempotent appointment write is the authoritative transaction; external
  // calendar sync happens after it and can no longer abort, orphan, or
  // misreport a booking.
  // -------------------------------------------------------------------------
  const vehicle = parseVehicle(proposal.car_info)
  const vehicleId = await upsertCustomerVehicle(
    supabase,
    claimed.shop_id,
    customerResult.customer.id,
    vehicle
  )

  // ...and again immediately before the authoritative appointment write.
  {
    const denied = await denyBeforeEffect(supabase, claimed)
    if (denied) return denied
  }

  let write: SerializedWriteResult
  try {
    write = await writeAppointmentSerialized(supabase, claimed.shop_id, {
      mode: "insert",
      start,
      end,
      coveredIds: gate.override
        ? coveredAppointmentIds(gate.override.conflicts)
        : gate.shared,
      pendingActionId: claimed.id,
      customerId: customerResult.customer.id,
      durationMinutes,
      serviceName: proposal.service,
      timezone: proposal.timezone,
      // Overlap refusal follows the rollout flag; lock + idempotency always on.
      enforceConflicts: FEATURES.conflictEnforcement || exec.context === "automatic",
    })
  } catch (err) {
    // Persistence failure: never "executed" without a durable row.
    console.error(
      `[approvals] appointment write unconfirmed for action ${claimed.id}:`,
      err instanceof Error ? err.message : err
    )
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: BOOKING_WRITE_UNCERTAIN,
    }
  }

  if (write.status === "conflict" || write.status === "not_found") {
    // TOCTOU loser: a conflicting row landed between the gate's check and
    // the serialized write. Refuse with an honest refreshed summary; the
    // card returns to pending for a retry or a new override.
    const summary = await refreshConflictSummary(supabase, claimed, {
      start,
      end,
    })
    await recordAvailabilityOnCard(supabase, claimed, summary, null)
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error:
        "That slot was taken while this card waited — nothing was booked. Review the refreshed conflict and approve again or pick a new time.",
      availability: summary,
    }
  }

  const appointmentId = write.id
  if (write.status === "exists") {
    // The lock proves a job exists, but it doesn't return its customer. A
    // transient read failure must not permanently settle a named lead as a
    // bare appointment or advance the wrong customer's records.
    let saved = await readBookingLink(supabase, claimed)
    if (refs.hadRefs && (!saved.ok || saved.row?.id !== appointmentId)) {
      saved = await readBookingLink(supabase, claimed)
      if (!saved.ok || saved.row?.id !== appointmentId) {
        await rollbackClaim(supabase, claimed)
        return {
          ok: false,
          error: "This appointment was saved in Gradia. We couldn’t verify its customer. Retry this same approval instead of creating a new booking.",
        }
      }
    }
    return finishReplayedBooking(supabase, claimed, proposal, appointmentId, saved.ok ? saved.row : null)
  }

  // Audit trail — written only now, AFTER authoritative persistence (the
  // d43ce16 gating, preserved and strengthened: a failed or conflicting
  // write returns above, so a "booked despite a conflict" override can never
  // be recorded for a booking that did not persist).
  if (gate.summary && (gate.override || gate.summary.error)) {
    await recordAvailabilityOnCard(supabase, claimed, gate.summary, gate.override)
  }
  if (gate.override && gate.summary) {
    await recordOverrideDecision(supabase, claimed, gate.override, gate.summary)
  }

  // Lead + CRM bookkeeping. The appointment row is the booking truth — a
  // lead failure below is explicit reconciliation state, never a reason to
  // report the booking failed. Quote-backed bookings (P0-009) resolve the
  // quote's EXISTING lead server-side; the create path below runs only when
  // no reference resolves (voice bookings, old payloads, deleted leads).
  const bookkeeping = await applyQuoteBookingBookkeeping(
    supabase,
    claimed,
    proposal,
    appointmentId,
    { customerId: customerResult.customer.id, vehicleId, strictLead: callCheck.callProposal && namesLead(proposal as unknown as Record<string, unknown>) }
  )
  let leadId = bookkeeping.leadId
  if (!leadId && bookkeeping.createFallback) {
    const { data: lead, error: leadErr } = await supabase
      .from("leads")
      .insert({
        shop_id: claimed.shop_id,
        customer_id: customerResult.customer.id,
        customer_name: proposal.customer_name,
        phone: proposal.phone,
        car_info: proposal.car_info,
        vehicle_make: vehicle.make,
        vehicle_model: vehicle.model,
        vehicle_year: vehicle.year,
        vehicle_color: vehicle.color,
        pin_notes: proposal.pin_notes,
        status: "booked",
      })
      .select("id")
      .single()
    leadId = (lead as { id: string } | null)?.id ?? null

    if (leadErr || !leadId) {
      console.error(
        `[approvals] lead insert failed for action ${claimed.id} — appointment ${appointmentId} IS booked; lead bookkeeping needs reconciliation: ${leadErr?.message ?? "no row returned"}`
      )
      await recordPayloadReconciliation(supabase, claimed, {
        reconciliation: {
          kind: "lead_missing",
          appointment_id: appointmentId,
          error: leadErr?.message ?? "no row returned",
          at: new Date().toISOString(),
        },
      })
    } else {
      await supabase
        .from("appointments")
        .update({ lead_id: leadId })
        .eq("id", appointmentId)
        .eq("shop_id", claimed.shop_id)
      const source = capturedLeadSource(claimed.payload)
      if (vehicleId || source) {
        // Best-effort — only reachable when the C1 migration is applied.
        await supabase
          .from("leads")
          .update({ ...(vehicleId ? { vehicle_id: vehicleId } : {}), ...(source ? { source } : {}) })
          .eq("id", leadId)
          .eq("shop_id", claimed.shop_id)
      }
      // Auto-move (C2, code): booking approved → booked card + lifecycle flip.
      await moveLeadToStage(supabase, claimed.shop_id, leadId, "booked", {
        by: "system",
      })
    }
  }
  {
    const { error: lifecycleErr } = await supabase
      .from("customers")
      .update({ lifecycle: "active" })
      .eq("id", customerResult.customer.id)
      .eq("shop_id", claimed.shop_id)
    if (lifecycleErr) {
      console.warn("[approvals] lifecycle flip skipped (pre-C1?):", lifecycleErr.message)
    }
  }

  // L3: advance the customer's last-visit recency (excludes them from win-back
  // for a while). The parsed vehicle already landed in `vehicles` above.
  await supabase
    .from("customers")
    .update({ last_visit_at: start.toISOString() })
    .eq("id", customerResult.customer.id)
    .eq("shop_id", claimed.shop_id)
    .or(`last_visit_at.is.null,last_visit_at.lt.${start.toISOString()}`)

  if (vehicleId) {
    // Best-effort — appointments.vehicle_id exists only post-C1-migration.
    await supabase
      .from("appointments")
      .update({ vehicle_id: vehicleId })
      .eq("id", appointmentId)
  }

  await supabase
    .from("pending_actions")
    .update({ result_id: leadId ?? appointmentId })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)

  // External calendar sync SECOND (P0-004A ordering invariant): the event is
  // created only after the durable Gradia row exists — no orphan events. A
  // provider failure here never erases the booking; it is recorded as a
  // synchronization/reconciliation condition, not a failed Gradia booking.
  // The calendar the owner chose for Gradia's bookings. Moves and cancellations follow the one saved on the job.
  const calendarId = readCalendars(shop.settings).bookIn
  const subjectParts = [
    proposal.service?.trim() || "Detailing",
    proposal.customer_name?.trim() || "",
  ].filter(Boolean)
  const subject = subjectParts.join(" — ")

  let calendarEventId: string | null = null
  let calendarUnconfirmed = false
  if (!demo) try {
    const created = await createCalendarEvent(accessToken!, calendarId, {
      subject,
      startIso: start.toISOString(),
      endIso: end.toISOString(),
      timezone: proposal.timezone ?? "UTC",
      location: shop.location,
      attendeeEmail: proposal.email,
    })
    calendarEventId = created.id?.trim() || null
    if (!calendarEventId) throw new Error("calendar returned no event id")
    const { error: linkErr, count } = await supabase
      .from("appointments")
      .update({
        aurinko_calendar_id: calendarId,
        aurinko_event_id: calendarEventId,
      }, { count: "exact" })
      .eq("id", appointmentId)
      .eq("shop_id", claimed.shop_id)
    if (linkErr || count !== 1) {
      throw new Error(`Calendar event ${calendarEventId} link could not be verified`)
    }
  } catch (err) {
    console.error(
      `[approvals] calendar sync failed for appointment ${appointmentId} (action ${claimed.id}) — booking stands; sync needs reconciliation:`,
      err instanceof Error ? err.message : err
    )
    calendarUnconfirmed = true
    if (calendarEventId) {
      await recordUnverifiedLink(supabase, claimed)
    } else {
      await recordPayloadReconciliation(supabase, claimed, {
        calendar_sync: {
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
          at: new Date().toISOString(),
        },
      })
    }
  }

  // Best-effort confirmation draft. Always after a successful booking
  // landing — drafter failures must not roll back the booking.
  try {
    await queueBookingConfirmation(supabase, shop, proposal, customerResult.customer.id, appointmentId)
  } catch (err) {
    console.warn(
      "[approvals] booking confirmation draft failed (booking still succeeded):",
      err
    )
  }

  // Best-effort CRM push — find-or-create the customer + create a
  // job/request with the agreed time in every connected CRM. Failures
  // never roll back the booking; logs only.
  if (appointmentId) {
    try {
      await pushBookingToCrm({
        supabase,
        shopId: claimed.shop_id,
        appointmentId,
        customerId: customerResult.customer.id,
        customerName: proposal.customer_name,
        phone: proposal.phone || null,
        email: proposal.email ?? null,
        service: proposal.service,
        isoStartTime: start.toISOString(),
        carInfo: proposal.car_info,
      })
    } catch (err) {
      console.warn("[approvals] CRM booking push failed:", err)
    }
  }

  // Fan out booking_approved to any enabled event-driven custom agents
  // (e.g., the prep-email recipe). Best-effort — never blocks the
  // approval flow.
  try {
    await dispatchAgentEvent(
      {
        kind: "booking_approved",
        shopId: claimed.shop_id,
        customerName: proposal.customer_name,
        customerEmail: proposal.email,
        customerPhone: proposal.phone || null,
        customerId: customerResult.customer.id,
        serviceName: proposal.service,
        isoStartTime: start.toISOString(),
        timezone: proposal.timezone,
        appointmentId,
      },
      supabase
    )
  } catch (err) {
    console.warn("[approvals] booking_approved dispatch failed:", err)
  }

  return {
    ok: true,
    status: "executed",
    actionType: "book_appointment",
    resultId: leadId ?? appointmentId,
    proposal,
    calendarEventId,
    ...(calendarUnconfirmed ? { calendarUnconfirmed } : {}),
  }
}

/** Appointment fields a repaired confirmation is drafted from and re-checked against. */
type ConfirmationBasis = {
  customer_id: string | null
  scheduled_at: string
  duration_minutes: number | null
  service_name: string | null
  timezone: string | null
  status: string | null
}

async function readConfirmationBasis(
  supabase: SupabaseClient,
  shopId: string,
  appointmentId: string
): Promise<ConfirmationBasis | null> {
  const { data, error } = await supabase
    .from("appointments")
    .select("customer_id, scheduled_at, duration_minutes, service_name, timezone, status")
    .eq("id", appointmentId)
    .eq("shop_id", shopId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data as ConfirmationBasis | null
}

const sameConfirmationBasis = (a: ConfirmationBasis, b: ConfirmationBasis | null) =>
  b !== null && a.customer_id === b.customer_id && Date.parse(a.scheduled_at) === Date.parse(b.scheduled_at) &&
  a.duration_minutes === b.duration_minutes && a.service_name === b.service_name && a.timezone === b.timezone && a.status === b.status

/**
 * Replay repair: a crash or drafter outage between the appointment write and
 * the confirmation leaves the booking without one, and the replay paths return
 * before the normal staging step. Stage it now, at most once per appointment:
 * any existing confirmation (pending, approved, rejected or sent) counts.
 *
 * Freshness: the confirmation is drafted from the appointment and customer AS
 * THEY ARE NOW (time, length, service, timezone, phone), never from the
 * original proposal, and a closed appointment, one already started, or a
 * customer without a phone gets none. A cancelled appointment is deleted, so
 * there is nothing to confirm. If the appointment changes while the repair is
 * staging, the unsent confirmation this call just created is withdrawn; a
 * later replay drafts a fresh one.
 *
 * Scope: "at most once" relies on executions of one action being serialized by
 * its claim. There is no database uniqueness key per appointment. Best-effort,
 * like the original: it never fails the booking.
 */
async function ensureBookingConfirmation(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  proposal: BookingProposal,
  appointmentId: string
): Promise<void> {
  try {
    const { data: existing, error } = await supabase
      .from("pending_actions")
      .select("id")
      .eq("shop_id", claimed.shop_id)
      .eq("payload->>source", "booking_confirmation")
      .eq("payload->>appointment_id", appointmentId)
      .limit(1)
    if (error || (existing as { id: string }[] | null)?.length) return
    const basis = await readConfirmationBasis(supabase, claimed.shop_id, appointmentId)
    if (!basis?.customer_id || basis.status === "closed" || !(Date.parse(basis.scheduled_at) > Date.now())) return
    const { data: customer } = await supabase
      .from("customers")
      .select("name, phone, email")
      .eq("id", basis.customer_id)
      .eq("shop_id", claimed.shop_id)
      .maybeSingle()
    const current = customer as { name: string | null; phone: string | null; email: string | null } | null
    if (!current?.phone?.trim() && !current?.email?.trim()) return
    const shop = await loadShopWithToken(supabase, claimed.shop_id)
    if (!shop) return
    const staged = await queueBookingConfirmation(supabase, shop, {
      ...proposal,
      customer_name: current.name ?? proposal.customer_name,
      phone: current.phone ?? "",
      email: current.email,
      service: basis.service_name ?? proposal.service,
      iso_start_time: new Date(basis.scheduled_at).toISOString(),
      duration_minutes: basis.duration_minutes ?? proposal.duration_minutes,
      timezone: basis.timezone ?? proposal.timezone,
    }, basis.customer_id, appointmentId)
    if (!staged) return
    if (!sameConfirmationBasis(basis, await readConfirmationBasis(supabase, claimed.shop_id, appointmentId))) {
      // Moved, closed or cancelled while drafting: withdraw the unsent card.
      await supabase.from("pending_actions").delete().eq("id", staged).eq("shop_id", claimed.shop_id).eq("status", "pending")
      console.warn(`[approvals] booking confirmation for appointment ${appointmentId} withdrawn: the appointment changed during repair`)
    }
  } catch (err) {
    console.warn(
      `[approvals] booking confirmation repair failed for appointment ${appointmentId} (booking still stands):`,
      err
    )
  }
}

/** Text when this shop can text, else email from its own address. One or the other, never both. */
async function queueBookingConfirmation(
  supabase: SupabaseClient,
  shop: ShopRow,
  proposal: BookingProposal,
  customerId: string,
  appointmentId: string
): Promise<string | null> {
  const email = proposal.email?.trim()
  if (email && canEmail(shop) && !(proposal.phone?.trim() && canText(shop))) {
    return queueBookingConfirmationEmail(supabase, shop, proposal, email, customerId, appointmentId)
  }
  return queueBookingConfirmationSms(supabase, shop, proposal, customerId, appointmentId)
}

/** Fixed wording: the time and service come from the booking, never from a model. */
async function queueBookingConfirmationEmail(
  supabase: SupabaseClient,
  shop: ShopRow,
  proposal: BookingProposal,
  email: string,
  customerId: string,
  appointmentId: string
): Promise<string | null> {
  const when = formatDateTime(proposal.iso_start_time, bookingZone(proposal.timezone, shop.timezone), { withZone: true })
  const service = proposal.service?.trim() || "appointment"
  const first = (proposal.customer_name ?? "").trim().split(/\s+/)[0]
  const { data, error } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "send_email",
      payload: await servicePayload(supabase, shop.id, {
        category: "transactional",
        to_email: email,
        subject: `You're booked: ${service} ${when}`,
        body: `Hi ${first || "there"},\n\nYou're booked with ${shop.name}: ${service}, ${when}.\n\nNeed to change it? Reply to this email.\n\n${shop.name}`,
        customer_name: proposal.customer_name,
        customer_id: customerId,
        reason: `Confirm booking · ${service}`,
        source: "booking_confirmation",
        appointment_id: appointmentId,
        iso_start_time: proposal.iso_start_time,
      }),
      requested_by: shop.owner_id,
    })
    .select("id")
    .single()
  if (error || !data) {
    console.error("[approvals] booking confirmation email insert failed:", error?.message)
    return null
  }
  return (data as { id: string }).id
}

async function queueBookingConfirmationSms(
  supabase: SupabaseClient,
  shop: ShopRow,
  proposal: BookingProposal,
  customerId: string,
  appointmentId: string
): Promise<string | null> {
  // Skip if the shop hasn't connected SMS — without a Twilio number
  // there's nothing for the operator to eventually approve & send.
  if (!canText(shop) && !shop.twilio_phone_number) return null
  if (!proposal.phone?.trim()) return null

  // Out of credits: the booking still stands, it just gets no drafted text.
  if (await creditStop(supabase, shop.id)) return null

  const draft = await draftBookingConfirmationSms({
    shopName: shop.name,
    customerName: proposal.customer_name,
    service: proposal.service,
    isoStartTime: proposal.iso_start_time,
    durationMinutes: proposal.duration_minutes,
    timezone: bookingZone(proposal.timezone, shop.timezone),
    vehicle: proposal.car_info,
  })
  if (!draft) return null

  const reason = proposal.service?.trim()
    ? `Confirm booking · ${proposal.service.trim()}`
    : "Confirm booking"

  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "send_sms",
      payload: await servicePayload(supabase, shop.id, {
        category: "transactional",
        to_phone: proposal.phone,
        body: draft,
        customer_name: proposal.customer_name,
        customer_id: customerId,
        reason,
        source: "booking_confirmation",
        appointment_id: appointmentId,
        iso_start_time: proposal.iso_start_time,
      }),
      requested_by: shop.owner_id,
    })
    .select("id")
    .single()

  if (pendingErr || !pending) {
    console.error(
      "[approvals] booking confirmation pending_action insert failed:",
      pendingErr
    )
    return null
  }
  return (pending as { id: string }).id
}

export type QuoteProposal = {
  customer_name: string
  phone: string
  car_info: string | null
  /** Service names heard on the call, matched against the menu on approve. */
  services: string[]
  notes: string | null
  /** Optional, one of: the lead this quote is for, or the create_lead proposal that saved it. */
  lead_id?: string | null
  lead_action_id?: string | null
}

/**
 * create_quote executor (ALWAYS_HITL — runs only on human approve, C3).
 * Creates a DRAFT quote priced through lib/service-pricing at approve time
 * (so a menu edit between call and approve prices correctly). NEVER sends —
 * sending is a separate explicit owner action from the quote surface.
 *
 * Lead continuity: when the proposal explicitly names its lead (lib/quote-lead-link)
 * and the lead is this customer's, the draft is created already linked both ways by
 * create_agent_lead_quote, in one transaction. Otherwise the draft is created as
 * before, unlinked, and the reason is recorded. A lead that already has a quote, or
 * a lead proposal still waiting on the owner, creates nothing. No stage moves.
 */
async function executeCreateQuote(
  supabase: SupabaseClient,
  claimed: ClaimedAction
): Promise<ApprovalResult> {
  const proposal = claimed.payload as unknown as QuoteProposal
  if (!proposal.customer_name?.trim() || !proposal.phone?.trim()) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: "Quote proposal is missing the customer." }
  }

  // Replay of an approval whose draft is already on record: report it, write nothing.
  if (claimed.result_id) {
    return {
      ok: true,
      status: "executed",
      actionType: "create_quote",
      resultId: claimed.result_id,
      proposal: proposal as unknown as Record<string, unknown>,
    }
  }

  // Read-only: which lead, if any, the proposal explicitly names. Checked before any write.
  const lead = await resolveNamedQuoteLead(supabase, claimed.shop_id, claimed.payload)
  if (lead.kind === "refuse") {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: lead.error }
  }

  // Call Copilot proposals: re-verify immediately before the first domain write (customer resolution, then the draft).
  const check = { callProposal: false }
  {
    const denied = await denyBeforeEffect(supabase, claimed, check)
    if (denied) return denied
  }

  const customerResult = await findOrCreateCustomer(supabase, claimed.shop_id, {
    name: proposal.customer_name,
    phone: proposal.phone,
  })
  if (!customerResult.ok) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: `Customer resolution failed: ${customerResult.error}` }
  }

  // A Call Copilot quote that names a lead links to exactly that lead or creates nothing: it never falls back to an
  // unlinked draft (the database rechecks above already refused a waiting, dismissed, unconfirmed or quoted lead).
  if (
    check.callProposal &&
    namesLead(claimed.payload) &&
    !(lead.kind === "lead" && lead.customerId === customerResult.customer.id)
  ) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: linkRefusalMessage("changed") }
  }

  const vehicle = parseVehicle(proposal.car_info)
  const vehicleId = await upsertCustomerVehicle(
    supabase,
    claimed.shop_id,
    customerResult.customer.id,
    vehicle
  )
  const vehicles = await vehiclesByCustomerIds(supabase, claimed.shop_id, [
    customerResult.customer.id,
  ])
  const sizeClass =
    vehicles
      .get(customerResult.customer.id)
      ?.find((v) => v.id === vehicleId)?.size_class ?? null

  const { data: svcData } = await supabase
    .from("services")
    .select("*")
    .eq("shop_id", claimed.shop_id)
  const menu = (svcData as ServiceRow[] | null) ?? []
  const { matched, wanted } = matchMenuServices(menu, proposal.services)

  const lineItems = matched.map((s) => buildQuoteLineItem(s, sizeClass))
  const totals = computeQuoteTotals(lineItems)
  // Only a proposal the receptionist staged from a call is recorded as one.
  const fromCall = claimed.payload.source === "voice"
  const internalNote =
    [
      proposal.notes,
      wanted.length > matched.length
        ? `Unmatched services${fromCall ? " from the call" : ""}: ${proposal.services.join(", ")}`
        : null,
    ]
      .filter(Boolean)
      .join(" — ") || null

  let quoteId: string
  let leadLink: QuoteLeadLink | undefined
  if (lead.kind === "lead" && lead.customerId === customerResult.customer.id) {
    // Draft, lead link, quote link and result in one transaction. The function checks the
    // approval, the named lead, the customer and the lead's quote again under row locks.
    const { data, error } = await supabase.rpc("create_agent_lead_quote", {
      p_shop: claimed.shop_id,
      p_action: claimed.id,
      p_lead: lead.leadId,
      p_quote: {
        customer_id: customerResult.customer.id,
        vehicle_id: vehicleId,
        line_items: lineItems,
        ...totals,
        internal_note: internalNote,
      },
    })
    const outcome = error ? null : readLinkedDraftOutcome(data)
    if (!outcome || outcome.status === "refused") {
      // Nothing was written. An approval someone else already moved is left as it is.
      if (outcome?.reason !== "action") await rollbackClaim(supabase, claimed)
      return {
        ok: false,
        error: outcome ? linkRefusalMessage(outcome.reason) : (error?.message ?? "Quote insert failed."),
      }
    }
    if (outcome.status === "replayed") {
      // Another run of this approval already created the draft: report it, write nothing more.
      return {
        ok: true,
        status: "executed",
        actionType: "create_quote",
        resultId: outcome.quoteId,
        proposal: proposal as unknown as Record<string, unknown>,
        ...(outcome.linked ? { leadLink: { status: "linked", leadId: lead.leadId } as const } : {}),
      }
    }
    quoteId = outcome.quoteId
    leadLink = { status: "linked", leadId: lead.leadId }
  } else {
    const { data: quote, error: quoteErr } = await supabase
      .from("quotes")
      .insert({
        shop_id: claimed.shop_id,
        customer_id: customerResult.customer.id,
        vehicle_id: vehicleId,
        status: "draft", // locked: agent quotes are ALWAYS draft
        line_items: lineItems,
        ...totals,
        internal_note: internalNote,
        created_by: "agent",
      })
      .select("id")
      .single()

    if (quoteErr || !quote) {
      await rollbackClaim(supabase, claimed)
      return {
        ok: false,
        error: quoteErr?.message ?? "Quote insert failed (is the C1 migration applied?)",
      }
    }
    quoteId = (quote as { id: string }).id

    await supabase
      .from("pending_actions")
      .update({ result_id: quoteId })
      .eq("id", claimed.id)
      .eq("shop_id", claimed.shop_id)

    leadLink = {
      status: "not_linked",
      reason: lead.kind === "not_linked" ? lead.reason : "customer_mismatch",
    }
    // A proposal that named a lead says on the record why this draft is not linked to it.
    if (leadLink.reason !== "no_reference") {
      await recordPayloadReconciliation(supabase, claimed, {
        lead_link: "not_linked",
        lead_link_reason: leadLink.reason,
      })
    }
  }

  await recordInteraction(supabase, {
    shopId: claimed.shop_id,
    customerId: customerResult.customer.id,
    channel: "note",
    role: "system",
    content: `Draft quote created${fromCall ? " from a call" : ""} — ${lineItems.length} item${lineItems.length === 1 ? "" : "s"}.`,
    metadata: {
      kind: "quote",
      quote_id: quoteId,
      event: "drafted",
      source: fromCall ? "voice" : "proposal",
      ...(leadLink?.status === "linked" ? { lead_id: leadLink.leadId } : {}),
    },
  })

  return {
    ok: true,
    status: "executed",
    actionType: "create_quote",
    resultId: quoteId,
    proposal: proposal as unknown as Record<string, unknown>,
    ...(leadLink ? { leadLink } : {}),
  }
}

/** Pipeline stages a sent quote may advance from; later stages never move back. */
export const QUOTE_SENT_FROM_STAGES: readonly (CrmStage | null)[] = [null, "new", "needs_quote"]
/** Compare-and-swap attempts before the quote update is left for reconciliation. */
const QUOTE_SENT_ATTEMPTS = 5

/**
 * Quote bookkeeping for a message that carried a quote link, run after the
 * provider accepted it — however it was approved (the owner's Send click, a
 * later owner approval of a held send, or a delegated manager approval). The
 * quote is marked sent so the customer's link can be answered, and its lead
 * moves forward to quote_sent.
 *
 * Concurrency: the quote write is a compare-and-swap on the status, channel
 * and sent time this call read, retried on a fresh read, so a customer's
 * acceptance or a concurrent send on the other channel that lands in between
 * is kept (a decided quote keeps its status; SMS + email become `both`). The
 * lead moves only from new/needs_quote, checked atomically by
 * moveLeadToStage, so a concurrent booking or loss is never regressed.
 *
 * The message already went out: a failure here never fails or resends it. It
 * is logged and recorded on the action as `quote_sent_reconciliation` for an
 * owner to repair by hand; replaying the action is already_decided.
 */
async function markQuoteSent(
  supabase: SupabaseClient,
  claimed: ClaimedAction,
  via: "sms" | "email",
  /** When the message went out, if that was earlier than now. */
  sentAt: string | null = null
): Promise<void> {
  const quoteId = (claimed.payload as { quote_id?: unknown }).quote_id
  if (typeof quoteId !== "string" || !quoteId) return
  try {
    let leadId: string | null = null
    let written = false
    for (let attempt = 0; attempt < QUOTE_SENT_ATTEMPTS && !written; attempt++) {
      const { data, error: readError } = await supabase
        .from("quotes")
        .select("id, status, sent_via, sent_at, lead_id")
        .eq("id", quoteId)
        .eq("shop_id", claimed.shop_id)
        .maybeSingle()
      if (readError) throw new Error(readError.message)
      const quote = data as Pick<QuoteRow, "id" | "status" | "sent_via" | "sent_at" | "lead_id"> | null
      if (!quote) return
      leadId = quote.lead_id
      const now = new Date().toISOString()
      let update = supabase
        .from("quotes")
        .update({
          status: quote.status === "draft" ? "sent" : quote.status,
          sent_via: quote.sent_via && quote.sent_via !== via ? "both" : via,
          sent_at: quote.sent_at ?? sentAt ?? now,
          updated_at: now,
        })
        .eq("id", quote.id)
        .eq("shop_id", claimed.shop_id)
        .eq("status", quote.status)
      update = quote.sent_via === null ? update.is("sent_via", null) : update.eq("sent_via", quote.sent_via)
      update = quote.sent_at === null ? update.is("sent_at", null) : update.eq("sent_at", quote.sent_at)
      const { data: rows, error } = await update.select("id")
      if (error) throw new Error(error.message)
      written = Boolean((rows as { id: string }[] | null)?.length)
    }
    if (!written) throw new Error(`quote changed on each of ${QUOTE_SENT_ATTEMPTS} attempts`)
    if (leadId) {
      await moveLeadToStage(supabase, claimed.shop_id, leadId, "quote_sent", { from: QUOTE_SENT_FROM_STAGES })
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(
      `[approvals] quote ${quoteId} was sent by action ${claimed.id} but not marked sent — reconcile by hand, do not resend: ${message}`
    )
    await recordPayloadReconciliation(supabase, claimed, {
      quote_sent_reconciliation: { status: "failed", via, error: message, at: new Date().toISOString() },
    })
  }
}

/**
 * Owner repair for a quote whose message went out but which is still a draft, so its link
 * refuses the customer's answer. Repeats only the guarded bookkeeping above, for a send with
 * a recorded result. It sends nothing. True only when the quote reads back as no longer a draft.
 */
export async function finishQuoteSent(supabase: SupabaseClient, shopId: string, actionId: string): Promise<boolean> {
  const { data } = await supabase
    .from("pending_actions")
    .select("id, shop_id, action_type, status, result_id, decided_at, payload")
    .eq("id", actionId)
    .eq("shop_id", shopId)
    .maybeSingle()
  const action = data as (ClaimedAction & { status: string; decided_at: string | null }) | null
  if (!action || action.status !== "approved" || !action.result_id) return false
  if (action.action_type !== "send_sms" && action.action_type !== "send_email") return false
  const quoteId = action.payload.quote_id
  if (typeof quoteId !== "string" || !quoteId) return false
  await markQuoteSent(supabase, action, action.action_type === "send_sms" ? "sms" : "email", action.decided_at)
  const { data: quote } = await supabase.from("quotes").select("status").eq("id", quoteId).eq("shop_id", shopId).maybeSingle()
  const status = (quote as { status: string } | null)?.status
  return Boolean(status) && status !== "draft"
}

/** Why a queued qualification question is held at send (see LEAD_QUALIFICATION.md). */
const STALE_QUESTION_HOLDS: Record<string, string> = {
  qualification_changed: "Held — this lead's qualification changed after the question was queued. Re-propose the question from the lead's intake page.",
  review_required: "Held — this lead needs identity or evidence review before a question can be sent.",
  question_resolved: "Held — this is no longer the lead's next question (it was answered, closed, or another question comes first). Re-propose from the lead's intake page.",
}

/**
 * Send-time hold for a qualification question whose record moved on after it
 * was queued. Runs before any transport, token refresh or proof consumption, so
 * a hold has zero external effects. Messages that are not qualification
 * questions pass unchanged. A check that cannot run fails closed.
 */
async function staleQualificationQuestionHold(
  supabase: SupabaseClient,
  claimed: ClaimedAction
): Promise<string | null> {
  const binding = (claimed.payload as { qualification?: unknown }).qualification
  if (!binding || typeof binding !== "object") return null
  const { data, error } = await supabase.rpc("qualification_question_currency", {
    p_shop: claimed.shop_id,
    p_action: claimed.id,
  })
  if (error) return "Held — couldn't confirm this question is still current. Nothing was sent; try again shortly."
  if (data === null) return null
  return STALE_QUESTION_HOLDS[String(data)] ?? "Held — couldn't confirm this question is still current. Nothing was sent."
}

/** Stored on a demo shop's messages so nothing can mistake them for delivered ones. */
const DEMO_DELIVERY = "demo"

async function executeSendSms(
  supabase: SupabaseClient,
  claimed: ClaimedAction
): Promise<ApprovalResult> {
  const proposal = claimed.payload as unknown as SmsProposal

  const staleQuestion = await staleQualificationQuestionHold(supabase, claimed)
  if (staleQuestion) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: staleQuestion }
  }

  if (!proposal.to_phone?.trim() || !proposal.body?.trim()) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: "SMS proposal is missing recipient or body." }
  }

  const stale = await staleMessageReason(supabase, claimed.shop_id, claimed.payload)
  if (stale) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: stale }
  }

  const shop = await loadShopWithToken(supabase, claimed.shop_id)
  const demo = shop?.is_demo === true
  if (!shop || (!demo && !shop.twilio_phone_number)) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: "Connect SMS in /settings before approving outbound messages.",
    }
  }

  // A2P gate — a Gradia-provisioned number can't text until carriers
  // approve its campaign. Enforced here at the send boundary, in code.
  const smsGate = demo ? ({ allowed: true } as const) : smsGateForShop(shop, shop.twilio_phone_number!)
  if (!smsGate.allowed) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: smsGate.reason }
  }

  // Safe-send policy (B2): quiet hours + opt-out + marketing consent. A held
  // send is rolled back to staged so it can go out in-window later.
  const policy = await evaluateSmsSendPolicy(supabase, shop, {
    toPhone: proposal.to_phone,
    customerId: proposal.customer_id ?? null,
    category: proposal.category, body: proposal.body, serviceProof: proposal.service_proof, actionId:claimed.id,
  })
  if (!policy.allowed) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: policy.reason }
  }

  const price = priceUsage(await getPricing(supabase), "sms_segment", smsSegments(proposal.body)).credits
  const stopped = await creditStop(supabase, claimed.shop_id, price)
  if (stopped) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: stopped }
  }

  // Call Copilot proposals: re-verify immediately before the provider is asked (before any proof is consumed).
  {
    const denied = await denyBeforeEffect(supabase, claimed)
    if (denied) return denied
  }

  if (proposal.category !== "transactional" && !await serviceActionIsUnspent(supabase,claimed.shop_id,claimed.id)) {
    await rollbackClaim(supabase,claimed)
    return {ok:false,error:"Held for review — This action was already used or its execution history could not be verified. Reconcile delivery before creating a new action."}
  }
  const execution = proposal.category === "transactional" ? await claimServiceExecution(supabase,{shopId:claimed.shop_id,customerId:policy.customerId,channel:"sms" as const,destination:policy.destination,body:proposal.body,actionId:claimed.id},proposal.service_proof) : null
  if (execution && !execution.ok) {
    await rollbackClaim(supabase, claimed)
    return {ok:false,error:execution.reason}
  }
  let sendResult
  try {
    // The one difference in a demo shop: every check above still ran, and nothing leaves the building.
    sendResult = demo ? { messageSid: `demo-${claimed.id}`, status: DEMO_DELIVERY } : await sendOutboundSms({
      from: shop.twilio_phone_number!,
      to: policy.destination,
      body: proposal.body,
      statusCallback: defaultStatusCallbackUrl(claimed.shop_id),
      creds: resolveTwilioCredentials(shop),
    })
  } catch (err) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: `Twilio send failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    }
  }

  // Best-effort attachment — proposal may already carry customer_id.
  await completeServiceExecution(supabase, claimed.shop_id, execution)
  const customerId = policy.customerId

  const interaction = await recordInteraction(supabase, {
    shopId: claimed.shop_id,
    customerId,
    channel: "sms",
    role: "gradia",
    content: proposal.body,
    metadata: {
      direction: "outbound",
      twilio_message_sid: sendResult.messageSid,
      twilio_status: sendResult.status,
      to_phone: proposal.to_phone,
      from_phone: shop.twilio_phone_number,
      pending_action_id: claimed.id,
      reason: proposal.reason ?? null,
    },
  })

  const resultId = interaction.ok ? interaction.id : sendResult.messageSid

  await supabase
    .from("pending_actions")
    .update({ result_id: resultId })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)

  // Locked menu: 4 credits per SMS segment, metered on send. A demo text cost nothing.
  if (!demo) {
    const segments = smsSegments(proposal.body)
    const priced = priceUsage(await getPricing(supabase), "sms_segment", segments)
    await recordUsage(supabase, claimed.shop_id, "sms_segment", {
      quantity: segments,
      credits: priced.credits,
      wholesaleCost: priced.wholesale_cost,
      retailCost: priced.retail_cost,
      vendorRef: sendResult.messageSid,
      refId: claimed.id,
    })
  }

  return {
    ok: true,
    status: "executed",
    actionType: "send_sms",
    resultId,
    proposal,
    messageSid: sendResult.messageSid,
  }
}

async function executeSendEmail(
  supabase: SupabaseClient,
  claimed: ClaimedAction
): Promise<ApprovalResult> {
  const proposal = claimed.payload as unknown as EmailProposal

  const staleQuestion = await staleQualificationQuestionHold(supabase, claimed)
  if (staleQuestion) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: staleQuestion }
  }

  if (
    !proposal.to_email?.trim() ||
    !proposal.subject?.trim() ||
    !proposal.body?.trim()
  ) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: "Email needs a recipient, subject, and body.",
    }
  }

  const stale = await staleMessageReason(supabase, claimed.shop_id, claimed.payload)
  if (stale) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: stale }
  }

  const shop = await loadShopWithToken(supabase, claimed.shop_id)
  if (!shop) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: "Shop not found." }
  }
  const demo = shop.is_demo === true
  if (!demo && readGoogleAccess(shop.settings) === "calendar") {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: "Only the calendar is connected. Connect Gmail in Settings before approving emails." }
  }
  const policy = await evaluateCustomerSendPolicy(supabase, shop, {
    channel: "email", destination: proposal.to_email,
    customerId: proposal.customer_id ?? null, category: proposal.category, body: proposal.body, subject: proposal.subject, serviceProof: proposal.service_proof, actionId:claimed.id,
  })
  if (!policy.allowed) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: policy.reason }
  }
  const stopped = await creditStop(supabase, claimed.shop_id, priceUsage(await getPricing(supabase), "email_send", 1).credits)
  if (stopped) {
    await rollbackClaim(supabase, claimed)
    return { ok: false, error: stopped }
  }
  let replyToMessageId: string | undefined
  try {
    const context=await supabase.rpc("whisper_reply_context",{p_shop:claimed.shop_id,p_action:claimed.id})
    if(context.error) throw new Error("Reply context unavailable")
    if(context.data) {
      const reply=context.data.email_reply
      if(context.data.customer_id!==proposal.customer_id || context.data.channel!=="email" || context.data.destination!==policy.destination || !reply || String(shop.aurinko_account_id)!==reply.account_id || typeof reply.message_id!=="string") throw new Error("Reply binding changed")
      replyToMessageId=reply.message_id
    }
  } catch {
    await rollbackClaim(supabase,claimed)
    return {ok:false,error:"Held for review — verified mailbox reply context is unavailable. No standalone fallback was sent."}
  }
  // An offer or an unasked check-in carries the shop's address and an unsubscribe link, added
  // here so an edited draft can't lose them. An answer in the customer's own verified thread
  // is neither. Without an address, or once they unsubscribed, nothing is sent.
  let footer = ""
  if (needsFooter(claimed.payload, Boolean(replyToMessageId))) {
    const built = await followUpFooter(supabase, shop, claimed.id, policy.destination)
    if (!built.ok) {
      await rollbackClaim(supabase, claimed)
      return { ok: false, error: built.error }
    }
    footer = built.footer
  }
  if (proposal.category !== "transactional" && !await serviceActionIsUnspent(supabase,claimed.shop_id,claimed.id)) {
    await rollbackClaim(supabase,claimed)
    return {ok:false,error:"Held for review — This action was already used or its execution history could not be verified. Reconcile delivery before creating a new action."}
  }
  const execution = proposal.category === "transactional" ? await claimServiceExecution(supabase,{shopId:claimed.shop_id,customerId:policy.customerId,channel:"email" as const,destination:policy.destination,body:proposal.body,subject:proposal.subject,actionId:claimed.id},proposal.service_proof) : replyToMessageId ? await claimWhisperEmailTransport(supabase,{shopId:claimed.shop_id,customerId:policy.customerId,channel:"email",destination:policy.destination,body:proposal.body,subject:proposal.subject,actionId:claimed.id}) : null
  if (execution && !execution.ok) {
    await rollbackClaim(supabase, claimed)
    return {ok:false,error:execution.reason}
  }
  let accessToken: string | null = null
  if (!demo) {
    try {
      accessToken = await getAurinkoAccessTokenForShop(supabase, shop)
    } catch (err) {
      console.warn("[approvals] Aurinko token refresh failed:", err)
    }
  }
  if (!demo && !accessToken) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error: "Connect Gmail via Aurinko (in /settings) before approving emails.",
    }
  }

  let sentId: string
  try {
    const sent = demo ? { id: `demo-${claimed.id}` } : await sendEmailMessage(accessToken!, {
      subject: proposal.subject,
      body: `${proposal.body.trimEnd()}${footer}`,
      to: policy.destination,
      ...(replyToMessageId ? {replyToMessageId} : {}),
    })
    sentId = sent.id
  } catch (err) {
    await rollbackClaim(supabase, claimed)
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Aurinko: ${err.message}`
          : "Email send failed.",
    }
  }

  await completeServiceExecution(supabase, claimed.shop_id, execution)
  const customerId = policy.customerId

  const interaction = await recordInteraction(supabase, {
    shopId: claimed.shop_id,
    customerId,
    channel: "email",
    role: "gradia",
    content: `Subject: ${proposal.subject}\n\n${proposal.body}`,
    metadata: {
      direction: "outbound",
      aurinko_message_id: sentId || null,
      aurinko_reply_to_message_id: replyToMessageId ?? null,
      to_email: proposal.to_email,
      subject: proposal.subject,
      ...(demo ? { delivery: DEMO_DELIVERY } : {}),
      pending_action_id: claimed.id,
      reason: proposal.reason ?? null,
    },
  })

  const resultId = interaction.ok ? interaction.id : sentId

  await supabase
    .from("pending_actions")
    .update({ result_id: resultId })
    .eq("id", claimed.id)
    .eq("shop_id", claimed.shop_id)

  // Locked menu: 1 credit per email send.
  if (!demo) {
    const priced = priceUsage(await getPricing(supabase), "email_send", 1)
    await recordUsage(supabase, claimed.shop_id, "email_send", {
      credits: priced.credits,
      wholesaleCost: priced.wholesale_cost,
      retailCost: priced.retail_cost,
      refId: claimed.id,
    })
  }

  return {
    ok: true,
    status: "executed",
    actionType: "send_email",
    resultId,
    proposal,
  }
}

function decisionFromClaim(claimed: ClaimedAction): DecisionResult {
  if (isRecordAction(claimed.action_type)) return { ok: true, status: "claimed", actionType: claimed.action_type, proposal: claimed.payload }
  switch (claimed.action_type) {
    case "create_lead":
      return {
        ok: true,
        status: "claimed",
        actionType: "create_lead",
        proposal: claimed.payload as unknown as LeadProposal,
      }
    case "add_note":
      return {
        ok: true,
        status: "claimed",
        actionType: "add_note",
        proposal: claimed.payload as unknown as NoteProposal,
      }
    case "book_appointment":
      return {
        ok: true,
        status: "claimed",
        actionType: "book_appointment",
        proposal: claimed.payload as unknown as BookingProposal,
      }
    case "send_sms":
      return {
        ok: true,
        status: "claimed",
        actionType: "send_sms",
        proposal: claimed.payload as unknown as SmsProposal,
      }
    case "reschedule_appointment":
      return {
        ok: true,
        status: "claimed",
        actionType: "reschedule_appointment",
        proposal: claimed.payload as unknown as Record<string, unknown>,
      }
    case "cancel_appointment":
      return {
        ok: true,
        status: "claimed",
        actionType: "cancel_appointment",
        proposal: claimed.payload as unknown as Record<string, unknown>,
      }
    case "send_email":
      return {
        ok: true,
        status: "claimed",
        actionType: "send_email",
        proposal: claimed.payload as unknown as EmailProposal,
      }
    case "create_quote":
      // Dropping a quote proposal: the claim above is the whole decision. No draft, no lead link.
      return {
        ok: true,
        status: "claimed",
        actionType: "create_quote",
        proposal: claimed.payload,
      }
    default:
      return {
        ok: false,
        error: `Unsupported action_type: ${claimed.action_type}`,
      }
  }
}

/** Marks the proposal for revision (Edit & approve flow). No DB writes besides the claim. */
export async function markEditRequested(
  supabase: SupabaseClient,
  pendingId: string,
  shopId: string,
  decider: Decider
): Promise<DecisionResult> {
  let claimed: ClaimedAction | null
  try {
    claimed = await claimPendingAction(
      supabase,
      pendingId,
      shopId,
      "edit_requested",
      decider
    )
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }

  if (!claimed) {
    // Preserve the existing local-only cross-tenant attack signal. This probe
    // never authorizes execution; session RLS still hides foreign rows.
    try {
      const { data: probe } = await supabase.from("pending_actions").select("id, shop_id").eq("id", pendingId).maybeSingle()
      if (probe && probe.shop_id !== shopId) reportTenantScopeViolation({ surface: "approvals.claimPendingAction", notifyExternally: false, authorizedShopId: shopId, rowShopId: probe.shop_id, rowId: pendingId, detail: "policy claim rejected foreign action" })
    } catch { /* Already-decided/foreign actions never execute, even if telemetry fails. */ }
    await auditServiceActionRetry(supabase, shopId, pendingId)
    return { ok: true, status: "already_decided" }
  }

  return decisionFromClaim(claimed)
}

/** Drops the proposal permanently (dashboard Reject button). */
export async function executeRejection(
  supabase: SupabaseClient,
  pendingId: string,
  shopId: string,
  decider: Decider
): Promise<DecisionResult> {
  let claimed: ClaimedAction | null
  try {
    claimed = await claimPendingAction(
      supabase,
      pendingId,
      shopId,
      "rejected",
      decider
    )
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }

  if (!claimed) {
    // Preserve the existing local-only cross-tenant attack signal. This probe
    // never authorizes execution; session RLS still hides foreign rows.
    try {
      const { data: probe } = await supabase.from("pending_actions").select("id, shop_id").eq("id", pendingId).maybeSingle()
      if (probe && probe.shop_id !== shopId) reportTenantScopeViolation({ surface: "approvals.claimPendingAction", notifyExternally: false, authorizedShopId: shopId, rowShopId: probe.shop_id, rowId: pendingId, detail: "policy claim rejected foreign action" })
    } catch { /* Already-decided/foreign actions never execute, even if telemetry fails. */ }
    await auditServiceActionRetry(supabase, shopId, pendingId)
    return { ok: true, status: "already_decided" }
  }

  return decisionFromClaim(claimed)
}
