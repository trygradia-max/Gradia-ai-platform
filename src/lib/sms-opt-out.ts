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

import { looksOptedOut } from "@/lib/agent-audience"
import { sendOpsAlert } from "@/lib/alerts"
import { findOrCreateCustomer } from "@/lib/customers"

const ATTEMPTS = 3
const RETRY_DELAY_MS = 150
/** Per attempt. A hung connection must not outlive the route with nobody paged. */
const ATTEMPT_TIMEOUT_MS = 4_000
/** Delivery only: the page is already logged, and the evidence write waits on this. */
const ALERT_TIMEOUT_MS = 6_000

export type SmsOptOutResult = {
  recorded: boolean
  /** The resolved customer, even when the suppression write itself failed. */
  customerId: string | null
}

/**
 * The customer's words, or Twilio's own signed Advanced Opt-Out verdict (a shop's
 * Messaging Service may define keywords Gradia does not know). Only STOP is read
 * from the verdict: START still requires an explicit keyword.
 */
export function isInboundOptOut(sms: { body: string; optOutType: string | null }): boolean {
  return sms.optOutType === "STOP" || looksOptedOut(sms.body)
}

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), ms)
  })
  try {
    return await Promise.race([work, expired])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Resolve the sender and write the suppression. `destination` must already be
 * canonical. Never throws. Safe to repeat, including an attempt that lands after
 * its timeout: `record_sms_keyword` keeps the first suppression time and source
 * on the destination. The sender is resolved again each time because a customer
 * merge can retire the first id.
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
      const recorded = await within(ATTEMPT_TIMEOUT_MS, (async () => {
        const resolved = await findOrCreateCustomer(supabase, shopId, { phone: destination })
        if (!resolved.ok) return false
        customerId = resolved.customer.id
        const { error } = await supabase.rpc("record_sms_keyword", {
          p_shop: shopId,
          p_customer: customerId,
          p_destination: destination,
          p_opted_in: false,
        })
        return !error
      })())
      if (recorded) return { recorded: true, customerId }
    } catch {
      // Transport error or timeout: same as a failed attempt. Nothing about the sender is logged.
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
  const page = sendOpsAlert({
    severity: "SEV-1",
    source: "twilio/sms-opt-out",
    title: `Inbound opt-out not recorded (${messageSid})`,
    detail:
      "A signed inbound text asked to stop and the suppression was not saved. Read the message in Twilio by its SID and mark that customer do not contact before anything else is sent to them.",
    refs: { shop_id: shopId, message_sid: messageSid, action: "suppress manually", retryable: true },
  })
  try {
    await within(ALERT_TIMEOUT_MS, page)
  } catch {
    console.error("[twilio sms] opt-out page delivery timed out")
  }
}
