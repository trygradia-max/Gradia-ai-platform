/**
 * Inbound SMS opt-out recording. STOP is mandatory deterministic processing
 * (AUTONOMY_APPROVAL_MODES.md): an opt-out may never be acknowledged without a
 * recorded suppression, and never depends on intake, the thread or a model.
 *
 * Twilio does not redeliver an inbound message on a 5xx unless the webhook was
 * explicitly configured to, so the failed claim alone is not a recovery path.
 * Hence: bounded in-process attempts, then a page a person can act on.
 */

import type { SupabaseClient } from "@supabase/supabase-js"

import { sendOpsAlert } from "@/lib/alerts"
import { findOrCreateCustomer } from "@/lib/customers"

const ATTEMPTS = 3
const RETRY_DELAY_MS = 150

export type SmsOptOutResult = {
  recorded: boolean
  /** The resolved customer, even when the suppression write itself failed. */
  customerId: string | null
}

/**
 * Resolve the sender and write the suppression. `destination` must already be
 * canonical. Never throws. Safe to repeat: `record_sms_keyword` keeps the first
 * suppression time and source on the destination.
 */
export async function recordSmsOptOut(
  supabase: SupabaseClient,
  shopId: string,
  destination: string
): Promise<SmsOptOutResult> {
  let customerId: string | null = null
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * (attempt - 1)))
    try {
      if (!customerId) {
        const resolved = await findOrCreateCustomer(supabase, shopId, { phone: destination })
        if (!resolved.ok) continue
        customerId = resolved.customer.id
      }
      const { error } = await supabase.rpc("record_sms_keyword", {
        p_shop: shopId,
        p_customer: customerId,
        p_destination: destination,
        p_opted_in: false,
      })
      if (!error) return { recorded: true, customerId }
    } catch {
      // Transport error: same as a failed attempt. Nothing about the sender is logged.
    }
  }
  return { recorded: false, customerId }
}

/**
 * Page for an opt-out Gradia could not record. Provider ids only: no phone
 * number, name, message text or database error. The MessageSid is in the title
 * because the title is the burst-dedupe key, and each lost opt-out is a
 * different person.
 */
export async function alertOptOutNotRecorded(shopId: string, messageSid: string): Promise<void> {
  await sendOpsAlert({
    severity: "SEV-1",
    source: "twilio/sms-opt-out",
    title: `Inbound opt-out not recorded (${messageSid})`,
    detail:
      "A signed inbound text asked to stop and the suppression was not saved. Read the message in Twilio by its SID and mark that customer do not contact before anything else is sent to them.",
    refs: { shop_id: shopId, message_sid: messageSid, action: "suppress manually", retryable: true },
  })
}
