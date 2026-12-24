/**
 * The one way a quote reaches a customer. Server-only: callers have already
 * authenticated the owner, whose click is the approval. The message is staged as
 * the same send_sms / send_email action as every other send and executed at once,
 * so consent, STOP, quiet hours and carrier approval all apply. A held message
 * stays in Approvals.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

import { executeApproval } from "@/lib/approvals"
import { recordInteraction } from "@/lib/memory"
import { quoteEmailBody, quotePath, quoteSmsBody } from "@/lib/quotes"
import { quoteSendState, readQuoteSends, SEND_ACTION, type QuoteSendState } from "@/lib/quote-send-state"
import { servicePayload } from "@/lib/service-purpose"
import { STRINGS } from "@/lib/strings"
import { recordApprovalResolution } from "@/lib/trust"
import { validQuoteReferences } from "@/lib/tenant-references"
import type { CustomerRow, QuoteRow } from "@/lib/types/database"

export type SendQuoteResult =
  | { ok: true; via: "sms" | "email" }
  /** `send`: where this quote's message stands now, when there is one. */
  | { ok: false; held: boolean; error: string; send?: QuoteSendState }

/** A quote priced from the shop's own menu that Gradia sent by itself. */
export const GRADIA_QUOTE_SOURCE = "gradia_quote"

const SEND = STRINGS.pages.customers.quoteSend

export async function sendQuoteMessage(
  supabase: SupabaseClient,
  shop: { id: string; name: string },
  user: { id: string },
  input: {
    quoteId: string
    via: "sms" | "email"
    baseUrl: string
    /** Wording the owner was shown. Built on the server, never taken from a request. */
    compose?: (url: string) => { subject: string; body: string }
    /** Gradia is sending this by itself. The database decides whether it may, and records it as automatic. */
    automatic?: boolean
  }
): Promise<SendQuoteResult> {
  const { quoteId, via } = input
  const { data: quoteData } = await supabase
    .from("quotes")
    .select("*")
    .eq("id", quoteId)
    .eq("shop_id", shop.id)
    .maybeSingle()
  const quote = quoteData as QuoteRow | null
  if (!quote || !await validQuoteReferences(supabase, shop.id, quote)) return { ok: false, held: false, error: "Quote references not found for this customer and shop." }
  if (!quote.public_token) {
    return { ok: false, held: false, error: "Quote has no public link yet." }
  }
  // A draft's text can already be waiting, or have gone out without the quote being marked.
  // A second one from here would reach the customer twice.
  if (quote.status === "draft") {
    const sends = await readQuoteSends(supabase, shop.id, [quoteId])
    if (!sends) return { ok: false, held: false, error: SEND.unreadable }
    const send = quoteSendState((sends.get(quoteId) ?? []).filter((r) => r.action_type === SEND_ACTION[via]))
    if (send) return { ok: false, held: false, error: SEND.state[send.state][send.via], send }
  }

  const { data: custData } = await supabase
    .from("customers")
    .select("id, name, phone, email")
    .eq("id", quote.customer_id)
    .eq("shop_id", shop.id)
    .maybeSingle()
  const customer = custData as Pick<CustomerRow, "id" | "name" | "phone" | "email"> | null
  if (!customer) return { ok: false, held: false, error: "Customer not found." }

  const url = `${input.baseUrl}${quotePath(quote.public_token)}`

  let pendingPayload: Record<string, unknown>
  let actionType: "send_sms" | "send_email"
  if (via === "sms") {
    if (!customer.phone) {
      return { ok: false, held: false, error: "No phone on file — try email." }
    }
    actionType = "send_sms"
    pendingPayload = {
      to_phone: customer.phone,
      body: input.compose?.(url).body ?? quoteSmsBody({
        shopName: shop.name,
        customerName: customer.name,
        totalCents: quote.total_cents,
        url,
      }),
      customer_name: customer.name,
      customer_id: customer.id,
      reason: `Quote ${quoteId}`,
      category: "transactional",
      quote_id: quoteId,
    }
  } else {
    if (!customer.email) {
      return { ok: false, held: false, error: "No email on file — try text." }
    }
    actionType = "send_email"
    const email = input.compose?.(url) ?? quoteEmailBody({
      shopName: shop.name,
      customerName: customer.name,
      totalCents: quote.total_cents,
      url,
      validUntil: quote.valid_until,
    })
    pendingPayload = {
      to_email: customer.email,
      subject: email.subject,
      body: email.body,
      customer_name: customer.name,
      customer_id: customer.id,
      reason: `Quote ${quoteId}`,
      category: "transactional",
      quote_id: quoteId,
    }
  }

  if (input.automatic) pendingPayload.source = GRADIA_QUOTE_SOURCE
  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: actionType,
      payload: await servicePayload(supabase, shop.id, pendingPayload),
      requested_by: user.id,
    })
    .select("id")
    .single()
  if (pendingErr || !pending) {
    return { ok: false, held: false, error: pendingErr?.message ?? "Couldn't stage the send." }
  }

  const result = await executeApproval(
    supabase,
    (pending as { id: string }).id,
    shop.id,
    { userId: user.id },
    input.automatic ? { context: "automatic" } : undefined
  )
  if (input.automatic && result.ok) await recordApprovalResolution(supabase, (pending as { id: string }).id, "auto")
  if (!result.ok) {
    // The send path held it (A2P / quiet hours / opt-out) — it's rolled back
    // to pending, visible in /approvals, and goes out when approvable.
    const sends = await readQuoteSends(supabase, shop.id, [quoteId])
    const send = sends ? quoteSendState(sends.get(quoteId) ?? []) : null
    return { ok: false, held: true, error: result.error, ...(send ? { send } : {}) }
  }

  // The executor marked the quote sent and moved its lead forward to
  // quote_sent, the same way it does when a held send is approved later.

  await recordInteraction(supabase, {
    shopId: shop.id,
    customerId: customer.id,
    channel: "note",
    role: "system",
    content: `Quote sent by ${via === "sms" ? "text" : "email"}.`,
    metadata: { kind: "quote", quote_id: quoteId, event: "sent", via },
  })

  return { ok: true, via }
}
