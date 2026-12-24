/**
 * Aurinko email webhook.
 *
 * Payload shape (per Aurinko docs):
 *   {
 *     subscription: number,
 *     resource: string,
 *     accountId: number,
 *     payloads: [{ id: string, changeType: "created" | "updated" | "deleted" }]
 *   }
 *
 * Subscription validation: when a subscription is created, Aurinko first
 * POSTs to the notificationUrl with `?validationToken=<random>` and expects
 * that token echoed back as text/plain 200 within 30s ("Notification URL
 * Verification" — docs.aurinko.io/unified-apis/webhooks-api). Any 4xx/5xx
 * fails subscription creation, so the echo is answered BEFORE signature
 * verification. It reads nothing and writes nothing.
 *
 * Multi-tenancy: shop is resolved by matching `accountId` against
 * `shops.aurinko_account_id`. We use the service-role client to bypass
 * RLS during webhook processing.
 *
 * For each "created" payload on /email/messages we:
 *   - fetch the full message via Aurinko
 *   - skip messages the shop's own connected mailbox sent (outbound copies)
 *   - record the interaction in the shared memory layer (channel=email)
 *   - classify with Claude; if it's a real inquiry, propose a lead
 *     through the HITL approval engine (card lands in /approvals)
 */

import { servicePayload } from "@/lib/service-purpose"
import { revalidatePath } from "next/cache"
import type { SupabaseClient } from "@supabase/supabase-js"

import {
  getAccessTokenForShop as getAurinkoAccessTokenForShop,
  getEmailMessage,
  verifyAurinkoSignature,
  type AurinkoMessage,
} from "@/lib/aurinko"
import { continueConversation } from "@/lib/conversation-agent/run"
import { creditStop, recordUsage } from "@/lib/credits"
import { findCustomerByChannel, findOrCreateCustomer } from "@/lib/customers"
import { classifyEmail, type EmailClassification } from "@/lib/email-classifier"
import { draftEmailReply } from "@/lib/email-drafter"
import { FEATURES } from "@/lib/features"
import { getPricing, priceUsage } from "@/lib/pricing"
import {
  formatKnowledgeForPrompt,
  searchShopKnowledge,
} from "@/lib/knowledge"
import { recordInteraction } from "@/lib/memory"
import {
  normalizeForProposal,
  preflightInbound,
  prepareForModel,
  recordBoundaryHold,
  safeErrorName,
  type HoldReason,
} from "@/lib/provider-boundary"
import { checkRateLimit } from "@/lib/rate-limit"
import { runAfterResponse } from "@/lib/runs"
import { createServiceClient } from "@/lib/supabase/service"
import type { ShopRow } from "@/lib/types/database"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

type Payload = {
  id?: string
  changeType?: string
}

type Notification = {
  subscription?: number | string
  resource?: string
  accountId?: number
  payloads?: Payload[]
}

export async function POST(request: Request) {
  // Subscription validation ping — echo the token and stop. This is the
  // only unsigned request the route ever answers, and it has no side
  // effects: no body parse, no DB, no vendor calls. Real notifications
  // (no validationToken) fall through to signature verification below.
  const validationToken = new URL(request.url).searchParams.get(
    "validationToken"
  )
  if (validationToken) {
    return new Response(validationToken, {
      status: 200,
      headers: { "content-type": "text/plain" },
    })
  }

  const rawBody = await request.text()
  const timestamp = request.headers.get("x-aurinko-request-timestamp")
  const signature = request.headers.get("x-aurinko-signature")

  if (!verifyAurinkoSignature({ rawBody, timestamp, signature })) {
    return new Response("Invalid signature", { status: 401 })
  }

  let notification: Notification
  try {
    notification = JSON.parse(rawBody) as Notification
  } catch {
    return new Response("Invalid JSON", { status: 400 })
  }

  const accountId = notification.accountId
  const payloads = notification.payloads ?? []
  if (typeof accountId !== "number" || payloads.length === 0) {
    return Response.json({ ok: true, skipped: "no payloads" })
  }

  const supabase = createServiceClient()
  const { data: shopRow, error: shopErr } = await supabase
    .from("shops")
    .select("*")
    .eq("aurinko_account_id", accountId)
    .maybeSingle()

  if (shopErr) {
    console.error("[aurinko webhook] shop lookup failed:", shopErr)
    return new Response("Server error", { status: 500 })
  }

  const shop = (shopRow as ShopRow | null) ?? null
  let accessToken: string | null = null
  if (shop) {
    try {
      accessToken = await getAurinkoAccessTokenForShop(supabase, shop)
    } catch (err) {
      console.warn("[aurinko webhook] token refresh failed:", err)
    }
  }
  if (!shop || !accessToken) {
    console.warn(
      "[aurinko webhook] no shop matched accountId, token missing, or decryption failed",
      { accountId }
    )
    // Ack so Aurinko doesn't retry forever — we can't process it anyway.
    return Response.json({ ok: true, skipped: "no shop" })
  }

  const isEmail = (notification.resource ?? "").includes("/email/messages")

  let proposed = 0
  for (const payload of payloads) {
    if (!isEmail) continue
    if (payload.changeType !== "created") continue
    if (!payload.id) continue

    try {
      const handled = await handleMessage(supabase, shop, accessToken, payload.id)
      if (handled) proposed += 1
    } catch (err) {
      console.error("[aurinko webhook] message handle failed:", safeErrorName(err))
    }
  }

  if (proposed > 0) {
    revalidatePath("/approvals")
    revalidatePath("/dashboard")
  }

  if (proposed > 0) runAfterResponse(supabase, shop.id)
  return Response.json({ ok: true, proposed })
}

async function handleMessage(
  supabase: SupabaseClient,
  shop: ShopRow,
  accessToken: string,
  messageId: string
): Promise<boolean> {
  const message = await getEmailMessage(accessToken, messageId)

  // Skip messages the connected mailbox sent (outbound copies show up
  // on the same subscription stream).
  const senderEmail = (message.fromEmail ?? "").trim().toLowerCase()
  const ownEmail = (shop.aurinko_account_email ?? "").trim().toLowerCase()
  if (senderEmail && ownEmail && senderEmail === ownEmail) {
    return false
  }

  // Provider boundary: deterministic preflight on the untrusted subject, body
  // and sender display name, before any CRM write or model call. A hold keeps
  // the raw evidence (the interaction below) and stops there.
  const gate = preflightInbound({
    channel: "email",
    body: message.bodyPlain ?? "",
    subject: message.subject ?? "",
    displayName: message.fromName ?? "",
  })
  const held = gate.verdict === "hold"

  // Best-effort customer resolution. Emails without a usable From address
  // still get logged as an interaction but skipped for lead capture. A held
  // message never creates a customer (read-only lookup); a clean one stores a
  // normalized display name, not the raw sender-controlled string.
  let customerId: string | null = null
  if (senderEmail) {
    if (held) {
      const existing = await findCustomerByChannel(supabase, shop.id, { email: senderEmail })
      customerId = existing?.id ?? null
    } else {
      const result = await findOrCreateCustomer(supabase, shop.id, {
        email: senderEmail,
        name: normalizeForProposal(message.fromName, 120, { singleLine: true }) || null,
      })
      if (result.ok) customerId = result.customer.id
    }
  }

  const inbound = await recordInteraction(supabase, {
    shopId: shop.id,
    customerId,
    channel: "email",
    role: "customer",
    content: interactionContent(message),
    metadata: {
      aurinko_message_id: message.id,
      direction: "inbound",
      from_email: senderEmail || null,
      from_name: message.fromName,
      subject: message.subject,
      received_at: message.receivedAt,
    },
  })

  if (inbound.ok && customerId && shop.aurinko_account_id) {
    const evidence=await supabase.from("email_reply_evidence").insert({shop_id:shop.id,interaction_id:inbound.id,account_id:shop.aurinko_account_id,message_id:message.id,thread_id:message.threadId ?? null})
    if(evidence.error) console.warn("[aurinko webhook] reply evidence unavailable; threaded replies will stay held")
  }
  if (!senderEmail) return false

  if (gate.verdict === "hold") {
    // No model call, no metering, no lead/draft proposal, no CRM write.
    await holdOrThrow(supabase, shop.id, customerId, message.id, "classify", gate.reasons)
    return false
  }

  // Inbound classification: rate-limited (inbox-flood ceiling) AND metered
  // as `inbound_classify` — wholesale cost in the ledger, retail 0 /
  // credits 0 (shops aren't charged for receiving mail; 2026-07-13 audit
  // fixed this being invisible to the margin report).
  const classifyGate = await checkRateLimit(shop.id, "inbound_classify")
  if (!classifyGate.allowed) {
    console.warn(
      "[aurinko webhook] inbound-classify ceiling hit — captured without LLM:",
      shop.id
    )
    return false
  }
  // Out of credits or no package: the message is saved and shows in Conversations, but nothing reads or answers it.
  if (await creditStop(supabase, shop.id)) return false

  // The boundary never throws; an unexpected crash is also a hold, never an
  // inquiry (the old catch-and-treat-as-inquiry path is gone).
  let result: Awaited<ReturnType<typeof classifyEmail>>
  try {
    result = await classifyEmail({
      displayName: message.fromName ?? "",
      subject: message.subject ?? "",
      body: message.bodyPlain ?? "",
    })
  } catch {
    result = { status: "held", reason: "provider_failure", reasons: ["provider_failure"], invoked: true, durationMs: 0 }
  }

  // Meter the LLM work whenever a model was actually invoked — the cost was incurred.
  if (result.invoked) {
    const pricing = await getPricing(supabase)
    const priced = priceUsage(pricing, "inbound_classify", 1)
    await recordUsage(supabase, shop.id, "inbound_classify", {
      quantity: 1,
      credits: 0, // cost-visibility SKU — never spends shop credits
      wholesaleCost: priced.wholesale_cost,
      retailCost: priced.retail_cost,
      vendorRef: message.id ?? null,
    })
  }

  if (result.status === "held") {
    // Provider outage, timeout, malformed or unsafe output. This used to fall
    // through as "treat as an inquiry" (propose + draft): that is the fail-open
    // path the boundary closes. Truthful hold; evidence already stored.
    await holdOrThrow(supabase, shop.id, customerId, message.id, "classify", result.reasons)
    return false
  }

  const classification: EmailClassification = result.value
  const continued = FEATURES.conversationAgent && customerId ? await continueEmailConversation(supabase, shop, message, senderEmail, customerId) : false
  if (!classification.is_lead) return continued

  const proposed = await proposeLead(
    supabase,
    shop,
    message,
    senderEmail,
    customerId,
    classification
  )
  if (continued) return proposed
  // Best-effort auto-draft reply. Failures here must not block the
  // lead proposal that just landed.
  try {
    await proposeDraftEmailReply(
      supabase,
      shop,
      message,
      senderEmail,
      customerId,
      classification
    )
  } catch (err) {
    console.warn("[aurinko webhook] auto-draft email reply failed:", safeErrorName(err))
  }
  return proposed
}

/** True when the conversation agent handled the email, including by holding it for the owner. */
async function continueEmailConversation(
  supabase: SupabaseClient,
  shop: ShopRow,
  message: AurinkoMessage,
  senderEmail: string,
  customerId: string
): Promise<boolean> {
  try {
    const outcome = await continueConversation(supabase, shop, { customerId, channel: "email", destination: senderEmail, messageRef: message.id, subject: message.subject })
    if (outcome.status === "not_in_conversation") return false
    if (outcome.invoked) await meterConversation(supabase, shop.id, message.id)
    if (outcome.status === "held") await holdOrThrow(supabase, shop.id, customerId, message.id, "draft", outcome.reasons)
    return true
  } catch (err) {
    console.warn("[aurinko webhook] conversation agent failed:", safeErrorName(err))
    return false
  }
}

/** Cost visibility for the extra model call. Shops aren't charged for receiving messages. */
async function meterConversation(supabase: SupabaseClient, shopId: string, messageId: string): Promise<void> {
  const priced = priceUsage(await getPricing(supabase), "inbound_classify", 1)
  await recordUsage(supabase, shopId, "inbound_classify", {
    quantity: 1, credits: 0, wholesaleCost: priced.wholesale_cost, retailCost: priced.retail_cost, vendorRef: `${messageId}:conversation`,
  })
}

async function proposeDraftEmailReply(
  supabase: SupabaseClient,
  shop: ShopRow,
  message: AurinkoMessage,
  senderEmail: string,
  customerId: string | null,
  classification: EmailClassification
): Promise<void> {
  // Best-effort RAG against shop knowledge so drafted replies cite
  // real policies. Empty / failed search degrades to generic drafting.
  // The retrieval query carries redacted, bounded excerpts, never the raw message.
  const knowledgeQuery = [
    classification.summary,
    classification.service,
    prepareForModel(message.subject, { maxLength: 120, singleLine: true }),
    prepareForModel(message.bodyPlain, { maxLength: 300, singleLine: true, stripQuoted: true }),
  ]
    .filter((s): s is string => Boolean(s?.trim()))
    .join(" ")
  const matches = knowledgeQuery
    ? await searchShopKnowledge(supabase, shop.id, knowledgeQuery, {
        limit: 3,
      })
    : []
  const knowledge = formatKnowledgeForPrompt(matches)

  const drafted = await draftEmailReply({
    shopName: shop.name,
    displayName: message.fromName ?? "",
    subject: message.subject ?? "",
    body: message.bodyPlain ?? "",
    summary: classification.summary,
    service: classification.service,
    vehicle: classification.vehicle,
    knowledge,
  })
  if (drafted.status === "held") {
    // No draft is staged. The lead card (clean message) is already visible.
    await holdOrThrow(supabase, shop.id, customerId, message.id, "draft", drafted.reasons)
    return
  }
  const draft = drafted.value

  const customerName =
    classification.customer_name.trim() ||
    normalizeForProposal(message.fromName, 120, { singleLine: true }) ||
    null
  const reason = classification.service.trim()
    ? `Reply to inquiry about ${classification.service.trim()}`
    : "Reply to new email inquiry"

  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "send_email",
      payload: await servicePayload(supabase, shop.id, {
        category: "transactional",
        to_email: senderEmail,
        subject: draft.subject,
        body: draft.body,
        customer_name: customerName,
        customer_id: customerId,
        reason,
        source: "email_auto_draft",
        aurinko_inbound_message_id: message.id,
      }),
      requested_by: shop.owner_id,
    })
    .select("id")
    .single()

  if (pendingErr || !pending) {
    console.error(
      "[aurinko webhook] send_email pending_action insert failed:",
      pendingErr
    )
    return
  }
}

function interactionContent(m: AurinkoMessage): string {
  const subject = m.subject?.trim() || "(no subject)"
  const body = (m.bodyPlain ?? "").trim()
  return body ? `Subject: ${subject}\n\n${body}` : `Subject: ${subject}`
}

async function holdOrThrow(
  supabase: SupabaseClient,
  shopId: string,
  customerId: string | null,
  messageId: string,
  stage: "classify" | "draft",
  reasons: readonly HoldReason[]
): Promise<void> {
  const res = await recordBoundaryHold(supabase, {
    shopId,
    customerId,
    channel: "email",
    stage,
    sourceRef: messageId,
    reasons,
  })
  if (!res.ok) throw new Error("[aurinko webhook] hold marker write failed")
}

async function proposeLead(
  supabase: SupabaseClient,
  shop: ShopRow,
  message: AurinkoMessage,
  senderEmail: string,
  customerId: string | null,
  classification: EmailClassification
): Promise<boolean> {
  const customerName =
    classification.customer_name.trim() ||
    normalizeForProposal(message.fromName, 120, { singleLine: true }) ||
    senderEmail

  const phone = classification.phone.trim()
  const vehicle = classification.vehicle.trim() || null
  const service = classification.service.trim() || null
  const summary = classification.summary.trim() || null
  const subject = normalizeForProposal(message.subject, 200, { singleLine: true })

  const pinNotesParts = [
    summary ? summary : null,
    service ? `Requested: ${service}` : null,
    `From: ${senderEmail}`,
    subject ? `Subject: ${subject}` : null,
  ].filter((s): s is string => Boolean(s))
  const pinNotes = pinNotesParts.join(" — ") || null

  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "create_lead",
      payload: {
        customer_name: customerName,
        phone,
        car_info: vehicle,
        pin_notes: pinNotes,
        status: "new",
        source: "email",
        aurinko_message_id: message.id,
        from_email: senderEmail,
      },
      requested_by: shop.owner_id,
    })
    .select("id")
    .single()

  if (pendingErr || !pending) {
    console.error("[aurinko webhook] pending_action insert failed:", pendingErr)
    return false
  }

  return true
}
