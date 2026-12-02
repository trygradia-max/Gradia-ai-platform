import type { SupabaseClient } from "@supabase/supabase-js"
import { STRINGS } from "@/lib/strings"

/**
 * Lead-to-draft-quote continuity for the create_quote executor.
 *
 * A quote proposal may name the lead it is for, one way only:
 *   lead_id         an existing lead in this shop. The generic tenant guard
 *                   refuses the approval when it is not a lead in this shop.
 *   lead_action_id  the create_lead proposal that saved the lead. It links only
 *                   through that proposal's approved, recorded result.
 * Nothing is inferred from a name, a phone number or the customer's other leads.
 *
 * This module only reads. The link itself is written by the
 * create_agent_lead_quote database function, which checks everything again
 * under row locks and writes the draft and both links in one transaction.
 */

const R = STRINGS.pages.approvals.quoteLeadRefused

export type QuoteLeadReason =
  keyof typeof STRINGS.pages.approvals.decided.quoteLead.reason

export const QUOTE_LEAD_REASONS = Object.keys(
  STRINGS.pages.approvals.decided.quoteLead.reason
) as QuoteLeadReason[]

/** What the executor reports about the draft's lead. */
export type QuoteLeadLink =
  | { status: "linked"; leadId: string }
  | { status: "not_linked"; reason: QuoteLeadReason }

export type QuoteLeadResolution =
  /** Link this draft to this lead, if the customer matches at write time. */
  | { kind: "lead"; leadId: string; customerId: string | null }
  /** Create the draft as today, unlinked, and say why. */
  | { kind: "not_linked"; reason: QuoteLeadReason }
  /** Create nothing; the approval goes back to waiting. */
  | { kind: "refuse"; error: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const present = (value: unknown) => value !== undefined && value !== null

/** Does this proposal name a lead at all? (No reference keeps today's behavior.) */
export function namesLead(payload: Record<string, unknown>): boolean {
  return present(payload.lead_id) || present(payload.lead_action_id)
}

/**
 * Read-only: which lead, if any, this approved quote proposal is explicitly for.
 * The executor reports a replayed approval before calling this, so any quote
 * already on the lead belongs to someone else's decision.
 */
export async function resolveNamedQuoteLead(
  db: SupabaseClient,
  shopId: string,
  payload: Record<string, unknown>
): Promise<QuoteLeadResolution> {
  const byLead = present(payload.lead_id)
  const byAction = present(payload.lead_action_id)
  if (!byLead && !byAction) return { kind: "not_linked", reason: "no_reference" }
  if (byLead && byAction) return { kind: "not_linked", reason: "ambiguous" }

  let leadId: string
  if (byLead) {
    // Already proven to be a lead in this shop by the tenant guard; re-read for its state.
    if (typeof payload.lead_id !== "string") return { kind: "refuse", error: R.notFound }
    leadId = payload.lead_id
  } else {
    const ref = payload.lead_action_id
    if (typeof ref !== "string" || !UUID.test(ref)) {
      return { kind: "not_linked", reason: "reference_not_found" }
    }
    const { data, error } = await db
      .from("pending_actions")
      .select("id, shop_id, action_type, status, result_id")
      .eq("shop_id", shopId)
      .eq("id", ref)
      .maybeSingle()
    if (error) return { kind: "refuse", error: R.unreadable }
    const action = data as {
      id: string
      shop_id: string
      action_type: string
      status: string
      result_id: string | null
    } | null
    // Check the returned identity too: a service-role client bypasses RLS.
    if (!action || action.id !== ref || action.shop_id !== shopId || action.action_type !== "create_lead") {
      return { kind: "not_linked", reason: "reference_not_found" }
    }
    if (action.status === "pending" || action.status === "edit_requested") {
      return { kind: "refuse", error: R.waiting }
    }
    if (action.status !== "approved") return { kind: "not_linked", reason: "lead_not_saved" }
    if (!action.result_id) return { kind: "not_linked", reason: "lead_unconfirmed" }
    leadId = action.result_id
  }

  const { data, error } = await db
    .from("leads")
    .select("id, shop_id, customer_id, quote_id")
    .eq("shop_id", shopId)
    .eq("id", leadId)
    .maybeSingle()
  if (error) return { kind: "refuse", error: R.unreadable }
  const lead = data as {
    id: string
    shop_id: string
    customer_id: string | null
    quote_id: string | null
  } | null
  if (!lead || lead.id !== leadId || lead.shop_id !== shopId) {
    return byLead ? { kind: "refuse", error: R.notFound } : { kind: "not_linked", reason: "lead_gone" }
  }
  // One lead, one quote: a second draft for a lead that already has one is not created.
  if (lead.quote_id) return { kind: "refuse", error: R.quoted }
  return { kind: "lead", leadId: lead.id, customerId: lead.customer_id }
}

/** What create_agent_lead_quote answered. Anything unrecognised is treated as a failure. */
export type LinkedDraftOutcome =
  | { status: "linked"; quoteId: string }
  | { status: "replayed"; quoteId: string; linked: boolean }
  | { status: "refused"; reason: string }

export function readLinkedDraftOutcome(data: unknown): LinkedDraftOutcome | null {
  if (!data || typeof data !== "object") return null
  const d = data as Record<string, unknown>
  if (d.status === "linked" && typeof d.quote_id === "string") return { status: "linked", quoteId: d.quote_id }
  if (d.status === "replayed" && typeof d.quote_id === "string") {
    return { status: "replayed", quoteId: d.quote_id, linked: d.linked === true }
  }
  if (d.status === "refused" && typeof d.reason === "string") return { status: "refused", reason: d.reason }
  return null
}

/** Owner-facing message for a refusal from the database function. */
export function linkRefusalMessage(reason: string): string {
  if (reason === "lead_quoted") return R.quoted
  if (reason === "action") return R.approvalChanged
  return R.changed
}

/** The reason recorded on the action when a named lead could not be linked. */
export function recordedLeadLinkReason(payload: Record<string, unknown> | null | undefined): QuoteLeadReason | null {
  const reason = payload?.lead_link_reason
  return typeof reason === "string" && (QUOTE_LEAD_REASONS as string[]).includes(reason)
    ? (reason as QuoteLeadReason)
    : null
}
