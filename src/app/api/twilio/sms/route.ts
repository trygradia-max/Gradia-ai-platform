/**
 * Twilio inbound SMS webhook.
 *
 * Twilio POSTs application/x-www-form-urlencoded payloads with fields
 * like From, To, Body, MessageSid, NumMedia, etc.
 *
 * Multi-tenancy: shop is resolved by matching the `To` number against
 * `shops.twilio_phone_number`. We use the service-role client to
 * bypass RLS during webhook processing.
 *
 * For every inbound message we:
 *   - record one durable intake envelope for this MessageSid
 *   - resolve the customer by phone (findOrCreateCustomer)
 *   - record the interaction in the shared memory layer (channel=sms)
 *   - classify with Claude; if it's a real new inquiry (not a short
 *     follow-up in an existing thread), propose a lead via the HITL
 *     approval engine (card lands in /approvals)
 *
 * The intake envelope stores the supplied text only. It does not resolve
 * a person, record consent, create a lead, or stage an approval. Those
 * existing steps stay on this route, after the envelope write.
 *
 * The response is always empty TwiML — per OPERATIONS.md, every
 * outbound message must go through HITL. Auto-replies are out of
 * scope.
 *
 * Replay protection (P0-006, ADR-001): after signature verification
 * succeeds, the handler claims (provider='twilio', event_id=MessageSid)
 * in `provider_events` BEFORE any write or LLM call. Duplicate and
 * concurrent deliveries of the same MessageSid lose the claim and return
 * the same empty TwiML with zero side effects (an unfinished opt-out answers
 * 503 instead, so it is never acknowledged early). Processing failures mark
 * the claim failed and return 5xx, so a provider retry can reclaim and
 * reprocess (reclaimed_failed / reclaimed_stale). Twilio only redelivers on
 * 5xx when the webhook is configured to, so an opt-out that could not be
 * recorded also pages (lib/sms-opt-out.ts). Ordering is locked by
 * ADR-001 C3: an unverified request must NEVER reach the claim — a forged
 * payload cannot reserve (poison) a legitimate MessageSid.
 */

import { servicePayload } from "@/lib/service-purpose"
import { revalidatePath } from "next/cache"
import { headers } from "next/headers"
import type { SupabaseClient } from "@supabase/supabase-js"

import {
  findCustomerByChannel,
  findOrCreateCustomer,
  normalizePhone,
} from "@/lib/customers"
import {
  formatKnowledgeForPrompt,
  searchShopKnowledge,
} from "@/lib/knowledge"
import { looksOptedIn } from "@/lib/agent-audience"
import { creditStop, recordUsage } from "@/lib/credits"
import { STRINGS } from "@/lib/strings"
import { FEATURES } from "@/lib/features"
import { inboundSmsIntakeInput, recordLeadIntake } from "@/lib/lead-intake"
import { recordInteraction } from "@/lib/memory"
import { continueConversation } from "@/lib/conversation-agent/run"
import { looksLikeConfirm } from "@/lib/no-show-ladder"
import { getPricing, priceUsage } from "@/lib/pricing"
import {
  claimProviderEvent,
  completeProviderEvent,
  failProviderEvent,
  type ProviderEventClaim,
} from "@/lib/provider-events"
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
import { alertOptOutNotRecorded, isInboundOptOut, recordSmsOptOut } from "@/lib/sms-opt-out"
import { classifySms, type SmsClassification } from "@/lib/sms-classifier"
import { draftSmsReply } from "@/lib/sms-drafter"
import { createServiceClient } from "@/lib/supabase/service"
import type { ShopRow } from "@/lib/types/database"
import {
  EMPTY_TWIML_RESPONSE,
  parseInboundSms,
  resolveTwilioCredentials,
  verifyTwilioSignature,
  type TwilioInboundSms,
} from "@/lib/twilio"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const TWIML_HEADERS = { "Content-Type": "text/xml; charset=utf-8" }

async function resolvePublicUrl(request: Request): Promise<string> {
  // Twilio signed the URL it actually called. Behind Vercel/proxies the
  // request.url isn't always that — prefer the forwarded host headers
  // (or GRADIA_DASHBOARD_URL origin) when present, fall back to request.url.
  const path = new URL(request.url).pathname
  const search = new URL(request.url).search

  const configured = process.env.GRADIA_DASHBOARD_URL?.trim()
  if (configured) {
    try {
      const origin = new URL(configured).origin
      return `${origin}${path}${search}`
    } catch {
      // fall through
    }
  }

  const h = await headers()
  const forwardedHost = h.get("x-forwarded-host")
  const forwardedProto = h.get("x-forwarded-proto")
  if (forwardedHost) {
    const proto = forwardedProto ?? "https"
    return `${proto}://${forwardedHost}${path}${search}`
  }

  return request.url
}

export async function POST(request: Request) {
  const rawBody = await request.text()
  const form = new URLSearchParams(rawBody)
  const url = await resolvePublicUrl(request)
  const signature = request.headers.get("x-twilio-signature")

  // BYO Twilio: each shop can sign with their own auth token. We
  // must resolve the shop *before* verifying so we use the right
  // token. The peek at the `To` field is unverified, but we re-
  // verify the full payload before doing anything; mismatched
  // signatures still reject.
  const { parsed: sms } = parseInboundSms(form)
  if (!sms.from || !sms.to) {
    return new Response(EMPTY_TWIML_RESPONSE, { headers: TWIML_HEADERS })
  }

  const supabase = createServiceClient()

  const normalizedTo = normalizePhone(sms.to) ?? sms.to
  const { data: shopRow, error: shopErr } = await supabase
    .from("shops")
    .select("*")
    .eq("twilio_phone_number", normalizedTo)
    .maybeSingle()

  if (shopErr) {
    console.error("[twilio sms] shop lookup failed:", shopErr)
    return new Response("Server error", { status: 500 })
  }

  const shop = (shopRow as ShopRow | null) ?? null
  if (!shop) {
    console.warn(
      "[twilio sms] no shop matched the To number — acknowledging anyway",
      { to: sms.to }
    )
    return new Response(EMPTY_TWIML_RESPONSE, { headers: TWIML_HEADERS })
  }

  // A shop with neither its own credentials nor a pilot-allowlisted number
  // has no signer: reject, never fall back to the master token (I1).
  const creds = resolveTwilioCredentials(shop)
  if (!creds) {
    console.warn("[twilio sms] verification rejected:", {
      shopId: shop.id,
      credentialSource: "none",
      reason: "no resolvable credentials",
    })
    return new Response("Invalid signature", { status: 401 })
  }
  if (!verifyTwilioSignature({ url, form, signature, creds })) {
    return new Response("Invalid signature", { status: 401 })
  }

  // ── Everything below runs only on an authenticated Twilio request. ──

  // MessageSid is the durable provider event id (ADR-001: globally unique
  // within the Twilio namespace). A genuine inbound message always carries
  // one; without it there is nothing to claim, and processing without a
  // claim is forbidden — acknowledge with zero side effects.
  const messageSid = sms.messageSid.trim()
  if (!messageSid) {
    console.warn(
      "[twilio sms] signed request missing MessageSid — acknowledging without processing",
      { shopId: shop.id }
    )
    return new Response(EMPTY_TWIML_RESPONSE, { headers: TWIML_HEADERS })
  }

  // Claim strictly AFTER signature verification (ADR-001 C3) and strictly
  // BEFORE any write or LLM call. A claim-storage outage fails closed:
  // 5xx, never process unguarded — Twilio retries later.
  let claim: ProviderEventClaim
  try {
    claim = await claimProviderEvent(supabase, {
      provider: "twilio",
      eventId: messageSid,
      shopId: shop.id,
      // staleAfterSeconds default (300s) intentionally exceeds this
      // route's maxDuration (60s) — a live claimer can never be
      // reclaimed while still running.
    })
  } catch (err) {
    console.error("[twilio sms] provider-event claim failed:", err)
    // Signed, but unprocessed: an opt-out lost here needs a person.
    if (isInboundOptOut(sms) && normalizePhone(sms.from)) {
      await alertOptOutNotRecorded(shop.id, messageSid)
    }
    return new Response("Server error", { status: 500 })
  }

  if (!claim.shouldProcess) {
    // Duplicate suppression is a normal outcome (the helper already emits
    // the [idempotency] info line P0-012 counts); this line adds the shop
    // for the duplicate-messaging runbook.
    console.info("[twilio sms] duplicate delivery suppressed", {
      messageSid,
      shopId: shop.id,
      outcome: claim.outcome,
    })
    // Another delivery owns this opt-out and has not finished, or it died. A
    // 200 would acknowledge a suppression nobody has confirmed, so stay
    // retryable: zero side effects either way.
    if (
      claim.outcome !== "duplicate_completed" &&
      isInboundOptOut(sms) &&
      normalizePhone(sms.from)
    ) {
      return new Response("Opt-out still processing", { status: 503 })
    }
    return new Response(EMPTY_TWIML_RESPONSE, { headers: TWIML_HEADERS })
  }

  try {
    await handleMessage(supabase, shop, sms, claim)
  } catch (err) {
    console.error("[twilio sms] handle failed:", safeErrorName(err))
    try {
      await failProviderEvent(supabase, "twilio", messageSid, err)
    } catch (markErr) {
      // Claim stays 'processing' — reclaimable as stale after the
      // threshold, so the event is never permanently stranded.
      console.error("[twilio sms] fail-mark failed:", markErr)
    }
    // 5xx keeps Twilio's retry path open: the failed claim is explicitly
    // reclaimable (reclaimed_failed), so a legitimate retry reprocesses.
    return new Response("Processing failed", { status: 500 })
  }

  try {
    await completeProviderEvent(supabase, "twilio", messageSid)
  } catch (err) {
    // Side effects already landed; return success so Twilio doesn't
    // retry into a duplicate. The claim stays 'processing' and is only
    // reachable again via a stale reclaim on an unusually late retry
    // (ADR-001-accepted at-least-once residue).
    console.error("[twilio sms] complete-mark failed:", err)
  }

  runAfterResponse(supabase, shop.id)
  return new Response(EMPTY_TWIML_RESPONSE, { headers: TWIML_HEADERS })
}

async function handleMessage(
  supabase: SupabaseClient,
  shop: ShopRow,
  sms: TwilioInboundSms,
  claim: ProviderEventClaim
): Promise<void> {
  const fromPhone = normalizePhone(sms.from) ?? sms.from

  // STOP first, before intake, the thread or any model work, so no later
  // failure can cost the opt-out. A sender with no canonical destination (a
  // short code) can never be texted, so there is nothing to suppress. A failure
  // is held until the evidence below is stored, then fails the claim.
  const optOut =
    isInboundOptOut(sms) && normalizePhone(sms.from)
      ? await recordSmsOptOut(supabase, shop.id, fromPhone)
      : null
  if (optOut && !optOut.recorded) {
    await alertOptOutNotRecorded(shop.id, sms.messageSid)
  }

  // First evidence write after the provider-event claim. A retry of the same
  // MessageSid reads the saved envelope; the sender phone is not a thread.
  await recordLeadIntake(
    supabase,
    inboundSmsIntakeInput({
      shopId: shop.id,
      messageSid: sms.messageSid,
      from: sms.from,
      body: sms.body,
      receivedAt: new Date().toISOString(),
    }),
  )

  // Provider boundary: deterministic preflight on the untrusted body, before any
  // CRM write or model call. A hold keeps the raw evidence (intake envelope +
  // interaction below) and stops there. STOP/START keyword handling is
  // compliance, not content: it still runs for a held message.
  const gate = preflightInbound({ channel: "sms", body: sms.body })
  const held = gate.verdict === "hold"
  const isKeyword = isInboundOptOut(sms) || looksOptedIn(sms.body)

  let customerId: string | null
  if (optOut) {
    customerId = optOut.customerId
  } else if (held && !isKeyword) {
    // Read-only: a suspicious message never creates a customer record.
    const existing = await findCustomerByChannel(supabase, shop.id, { phone: fromPhone })
    customerId = existing?.id ?? null
  } else {
    const customerResult = await findOrCreateCustomer(supabase, shop.id, {
      phone: fromPhone,
    })
    customerId = customerResult.ok ? customerResult.customer.id : null
  }

  // Retry-after-failure reprocesses the whole event (ADR-001), but the
  // first attempt may already have written the interaction row before it
  // failed. The claim serializes execution per MessageSid, so this
  // check-then-skip is race-free here — never re-insert the same inbound
  // message into the thread. First deliveries skip the lookup entirely.
  let interactionRecorded = false
  if (claim.outcome !== "claimed") {
    const { data: existing, error: existingErr } = await supabase
      .from("interactions")
      .select("id")
      .eq("shop_id", shop.id)
      .eq("channel", "sms")
      .eq("role", "customer")
      .eq("metadata->>twilio_message_sid", sms.messageSid)
      .limit(1)
    if (existingErr) {
      throw new Error(
        `[twilio sms] reprocess interaction lookup failed: ${existingErr.message}`
      )
    }
    interactionRecorded = (existing?.length ?? 0) > 0
  }

  if (!interactionRecorded) {
    const recorded = await recordInteraction(supabase, {
      shopId: shop.id,
      customerId,
      channel: "sms",
      role: "customer",
      content: sms.body.trim() || "(empty SMS body)",
      metadata: {
        twilio_message_sid: sms.messageSid,
        direction: "inbound",
        from_phone: fromPhone,
        from_city: sms.fromCity,
        from_state: sms.fromState,
        from_country: sms.fromCountry,
        num_media: sms.numMedia,
      },
    })
    if (!recorded.ok) {
      // Losing the inbound message silently would strand the event as a
      // false success. Fail the claim so Twilio's retry reprocesses.
      throw new Error(
        `[twilio sms] interaction insert failed: ${recorded.error}`
      )
    }
  }

  // Evidence is stored; now fail the claim so a redelivery reprocesses. Never
  // acknowledge an opt-out whose suppression did not land.
  if (optOut && !optOut.recorded) {
    throw new Error("SMS opt-out not recorded; retry required")
  }

  // Signature-verified webhook: explicit opt-in (START). STOP always wins.
  if (customerId && looksOptedIn(sms.body) && !isInboundOptOut(sms)) {
    const { error } = await supabase.rpc("record_sms_keyword", {
      p_shop: shop.id,
      p_customer: customerId,
      p_destination: fromPhone,
      p_opted_in: true,
    })
    if (error) throw new Error("SMS consent update failed; retry required")
  }

  // No-show ladder (NEXT-2): a YES-style reply confirms the customer's nearest
  // upcoming unconfirmed appointment, dropping it off the at-risk/backfill list.
  // STOP wins over a confirm; never treat an opt-out as a confirmation.
  if (
    FEATURES.noShowLadder &&
    customerId &&
    !held &&
    !isInboundOptOut(sms) &&
    looksLikeConfirm(sms.body)
  ) {
    const nowIso = new Date().toISOString()
    const { data: appt } = await supabase
      .from("appointments")
      .select("id")
      .eq("shop_id", shop.id)
      .eq("customer_id", customerId)
      .is("confirmed_at", null)
      .gt("scheduled_at", nowIso)
      .order("scheduled_at", { ascending: true })
      .limit(1)
      .maybeSingle()
    if (appt) {
      await supabase
        .from("appointments")
        .update({ confirmed_at: nowIso })
        .eq("id", (appt as { id: string }).id)
    }
  }

  if (gate.verdict === "hold") {
    // No model call, no metering, no lead/draft proposal, no CRM write.
    await holdOrThrow(supabase, shop.id, customerId, sms.messageSid, "classify", gate.reasons)
    return
  }

  // Inbound classification: rate-limited (spam ceiling) AND metered as
  // `inbound_classify` — wholesale cost in the ledger, retail 0 / credits 0
  // (shops aren't charged for receiving messages; 2026-07-13 audit fixed
  // this being invisible to the margin report).
  const classifyGate = await checkRateLimit(shop.id, "inbound_classify")
  if (!classifyGate.allowed) {
    console.warn(
      "[twilio sms] inbound-classify ceiling hit — captured without LLM:",
      shop.id
    )
    return
  }
  // Out of credits or no package: the message is saved and shows in Conversations, but nothing reads or answers it.
  const stop = await creditStop(supabase, shop.id)
  // A limit that can't be read is a fault, not an empty balance: fail the event so the provider's retry reads the lead.
  if (stop === STRINGS.packages.limitUnreadable) throw new Error("[twilio sms] credit limit unreadable")
  if (stop) return

  // The boundary reports provider/preflight/output problems as a typed hold and
  // never throws. A throw here is an unexpected crash: meter, then fail the
  // claim so the provider's retry reprocesses (unchanged P0-006 semantics).
  let result: Awaited<ReturnType<typeof classifySms>> | null = null
  let unexpectedErr: unknown = null
  try {
    result = await classifySms({ body: sms.body })
  } catch (err) {
    unexpectedErr = err
  }

  // Meter the LLM work whenever a model was actually invoked, regardless of
  // outcome — the cost was incurred. A preflight hold never reaches here.
  // Replay-safe: (shop_id, kind, vendor_ref) carries a DB unique, so a
  // failure-retry re-metering the same MessageSid is a clean duplicate
  // (idempotent success). This write is REQUIRED before any downstream
  // staging: a real DB failure here must fail the claim so the retry can
  // land the ledger row — completing with the row permanently missing is
  // exactly the silent-loss D-024 forbids.
  if (!result || result.invoked) {
    const pricing = await getPricing(supabase)
    const priced = priceUsage(pricing, "inbound_classify", 1)
    const metered = await recordUsage(supabase, shop.id, "inbound_classify", {
      quantity: 1,
      credits: 0, // cost-visibility SKU — never spends shop credits
      wholesaleCost: priced.wholesale_cost,
      retailCost: priced.retail_cost,
      vendorRef: sms.messageSid ?? null,
    })
    if (metered === "failed") {
      throw new Error(
        "[twilio sms] inbound_classify metering write failed — failing event for retry"
      )
    }
  }

  if (unexpectedErr || !result) throw unexpectedErr ?? new Error("[twilio sms] classifier returned nothing")

  if (result.status === "held") {
    // Provider outage, timeout, malformed or unsafe output: a truthful hold with
    // the evidence already stored — never a silent "not a lead". The marker
    // write is required; if it fails the claim fails and Twilio's retry runs.
    await holdOrThrow(supabase, shop.id, customerId, sms.messageSid, "classify", result.reasons)
    return
  }

  const classification: SmsClassification = result.value
  // Someone already talking to the shop gets the next message, written from their history.
  // A STOP, START or "YES" was handled above and needs no reply.
  const continued =
    FEATURES.conversationAgent && customerId && !isKeyword && !looksLikeConfirm(sms.body)
      ? await continueSmsConversation(supabase, shop, sms, fromPhone, customerId)
      : false
  if (!classification.is_lead) return

  await proposeLead(supabase, shop, sms, fromPhone, customerId, classification)
  if (continued) return
  // Best-effort auto-draft. A drafter failure must not block
  // the lead proposal we just staged.
  try {
    await proposeDraftReply(
      supabase,
      shop,
      sms,
      fromPhone,
      customerId,
      classification
    )
  } catch (err) {
    console.warn("[twilio sms] auto-draft failed:", safeErrorName(err))
  }
  revalidatePath("/approvals")
  revalidatePath("/dashboard")
}

async function holdOrThrow(
  supabase: SupabaseClient,
  shopId: string,
  customerId: string | null,
  messageSid: string,
  stage: "classify" | "draft",
  reasons: readonly HoldReason[]
): Promise<void> {
  const res = await recordBoundaryHold(supabase, {
    shopId,
    customerId,
    channel: "sms",
    stage,
    sourceRef: messageSid,
    reasons,
  })
  if (!res.ok) throw new Error("[twilio sms] hold marker write failed — failing event for retry")
}

/** True when the conversation agent handled the message, including by holding it for the owner. */
async function continueSmsConversation(
  supabase: SupabaseClient,
  shop: ShopRow,
  sms: TwilioInboundSms,
  fromPhone: string,
  customerId: string
): Promise<boolean> {
  try {
    const outcome = await continueConversation(supabase, shop, { customerId, channel: "sms", destination: fromPhone, messageRef: sms.messageSid })
    if (outcome.status === "not_in_conversation") return false
    if (outcome.invoked) await meterConversation(supabase, shop.id, sms.messageSid)
    if (outcome.status === "held") await holdOrThrow(supabase, shop.id, customerId, sms.messageSid, "draft", outcome.reasons)
    revalidatePath("/approvals")
    revalidatePath("/dashboard")
    return true
  } catch (err) {
    // The message is stored and visible. A failed draft never loses it.
    console.warn("[twilio sms] conversation agent failed:", safeErrorName(err))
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

async function proposeDraftReply(
  supabase: SupabaseClient,
  shop: ShopRow,
  sms: TwilioInboundSms,
  fromPhone: string,
  customerId: string | null,
  classification: SmsClassification
): Promise<void> {
  // A sender who opted out never gets an automatic draft (the send gate would
  // refuse it anyway; do not even stage one).
  if (isInboundOptOut(sms)) return

  // Ground the draft in any shop knowledge that overlaps with the
  // inquiry. Best-effort — RAG failures fall through to a generic
  // draft instead of blocking the auto-reply. The retrieval query carries a
  // redacted, bounded excerpt, never the raw message.
  const knowledgeQuery = [
    classification.summary,
    classification.service,
    prepareForModel(sms.body, { maxLength: 300, singleLine: true }),
  ]
    .filter((s): s is string => Boolean(s?.trim()))
    .join(" ")
  const matches = knowledgeQuery
    ? await searchShopKnowledge(supabase, shop.id, knowledgeQuery, {
        limit: 3,
      })
    : []
  const knowledge = formatKnowledgeForPrompt(matches)

  const drafted = await draftSmsReply({
    shopName: shop.name,
    body: sms.body,
    summary: classification.summary,
    service: classification.service,
    vehicle: classification.vehicle,
    knowledge,
  })
  if (drafted.status === "held") {
    // No draft is staged. The lead card (clean message) is already visible.
    await holdOrThrow(supabase, shop.id, customerId, sms.messageSid, "draft", drafted.reasons)
    return
  }
  const draft = drafted.value

  const customerName = classification.customer_name?.trim() || null
  const reason = classification.service?.trim()
    ? `Reply to inquiry about ${classification.service.trim()}`
    : "Reply to new inquiry"

  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "send_sms",
      payload: await servicePayload(supabase, shop.id, {
        category: "transactional",
        to_phone: fromPhone,
        body: draft,
        customer_name: customerName,
        customer_id: customerId,
        reason,
        source: "sms_auto_draft",
        twilio_message_sid: sms.messageSid,
      }),
      requested_by: shop.owner_id,
    })
    .select("id")
    .single()

  if (pendingErr || !pending) {
    console.error(
      "[twilio sms] send_sms pending_action insert failed:",
      pendingErr
    )
    return
  }
}

async function proposeLead(
  supabase: SupabaseClient,
  shop: ShopRow,
  sms: TwilioInboundSms,
  fromPhone: string,
  customerId: string | null,
  classification: SmsClassification
): Promise<void> {
  const customerName = classification.customer_name?.trim() || fromPhone
  const vehicle = classification.vehicle?.trim() || null
  const service = classification.service?.trim() || null
  const summary = classification.summary?.trim() || null
  const bodyPreview = normalizeForProposal(sms.body, 280, { singleLine: true })

  const pinNotesParts = [
    summary ? summary : null,
    service ? `Requested: ${service}` : null,
    bodyPreview ? `Said: "${bodyPreview}"` : null,
  ].filter((s): s is string => Boolean(s))
  const pinNotes = pinNotesParts.join(" — ") || null

  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "create_lead",
      payload: {
        customer_name: customerName,
        phone: fromPhone,
        car_info: vehicle,
        pin_notes: pinNotes,
        status: "new",
        source: "sms",
        twilio_message_sid: sms.messageSid,
        from_phone: fromPhone,
      },
      requested_by: shop.owner_id,
    })
    .select("id")
    .single()

  if (pendingErr || !pending) {
    // Staging is the user-visible outcome of the whole pipeline — a lost
    // card is not a success. Fail the claim so a provider retry can
    // restage (the interaction re-insert is deduped on reprocess).
    throw new Error(
      `[twilio sms] pending_action insert failed: ${pendingErr?.message ?? "no row"}`
    )
  }
}
