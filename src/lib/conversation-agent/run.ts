/**
 * One conversation turn: a customer wrote, Gradia reads what it knows, and the owner gets
 * one card with the next message or booking. It stages and never sends. The card goes
 * through the same approval, consent, STOP, quiet-hours and booking checks as every other.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

import { stagingAvailability } from "@/lib/availability"
import { loadConversation, type ConversationContext, type ConversationShop } from "@/lib/conversation-agent/context"
import { writeTurn, type OwnerReason } from "@/lib/conversation-agent/write"
import { recordUsage } from "@/lib/credits"
import { recordActionDecision } from "@/lib/decision-log"
import { greetingName } from "@/lib/lead-answer"
import { signatureLine } from "@/lib/persona"
import { getPricing, priceUsage } from "@/lib/pricing"
import type { BoundaryModelClient, HoldReason } from "@/lib/provider-boundary"
import { servicePayload, verifyServiceProof } from "@/lib/service-purpose"

const AGENT = "conversation"
const FIRST_REPLY_SOURCES = ["sms_auto_draft", "email_auto_draft"]

export type ConversationInput = {
  customerId: string
  channel: "sms" | "email"
  /** The verified sender of the message being answered. Never taken from its text. */
  destination: string
  /** The provider's id for that message, kept on the card. */
  messageRef: string
  subject?: string | null
}
export type ConversationOutcome =
  | { status: "not_in_conversation" }
  | { status: "nothing_to_say"; invoked: true }
  | { status: "held"; reasons: readonly HoldReason[]; invoked: boolean }
  | { status: "staged"; kind: "reply" | "booking" | "needs_owner"; pendingId: string; invoked: true }

const OWNER_WHY: Record<OwnerReason, string> = {
  change_or_cancel: "They want to change or cancel their booking",
  complaint_or_damage: "They sound unhappy or reported a problem",
  discount_or_payment: "They asked about a discount or payment",
  asked_for_a_person: "They asked for a person",
  outside_the_facts: "They asked something Gradia has no answer for",
}

/** Fixed wording for the moments a person should handle. The owner edits or sends it as is. */
export function handoffReply(name: string | null, shopName: string): string {
  const first = greetingName(name)
  return `${first ? `Hi ${first}, thanks` : "Thanks"} for letting us know. We're checking on this and will get right back to you. ${signatureLine(shopName)}`
}

function replyReason(context: ConversationContext): string {
  const about = context.service?.name ?? "their message"
  switch (context.step) {
    case "answer_only": return "Answers a question about their booking"
    case "offer_times": return `They have your quote. Helps them pick a time`
    case "price_and_times": return `Gives your price for ${about} and ${context.openings.length > 0 ? "your next openings" : "asks what day works"}`
    case "ask_vehicle": return `Asks for their vehicle, so ${about} can be priced`
    case "ask_service": return "Asks what service they want"
  }
}

/** Still exactly what Gradia drafted. A message's proof covers its wording, so an edit breaks it. */
async function untouched(db: SupabaseClient, shopId: string, type: string, p: Record<string, unknown>): Promise<boolean> {
  if (p.purpose_review) return false
  if (type === "book_appointment") return p.duration_source !== "owner"
  const channel = type === "send_sms" ? "sms" : "email"
  return verifyServiceProof(db, {
    shopId, customerId: String(p.customer_id), channel, destination: String(p.to_phone ?? p.to_email ?? ""),
    body: String(p.body ?? ""), subject: typeof p.subject === "string" ? p.subject : undefined,
  }, p.service_proof)
}

/**
 * One card per person. A newer message replaces a draft the owner hasn't touched, because
 * that draft answers an older message. Anything edited or written by something else stays.
 */
async function stageCard(db: SupabaseClient, shop: ConversationShop, type: "send_sms" | "send_email" | "book_appointment", customerId: string, payload: Record<string, unknown>): Promise<string> {
  const open = await db.from("pending_actions").select("id, payload").eq("shop_id", shop.id).eq("action_type", type).eq("status", "pending").eq("payload->>customer_id", customerId).order("created_at", { ascending: false }).limit(5)
  if (open.error) throw new Error("open cards could not be read")
  let mine: { id: string; payload: Record<string, unknown> } | null = null
  for (const row of (open.data as { id: string; payload: Record<string, unknown> }[] | null) ?? []) {
    const ours = row.payload.agent === AGENT || FIRST_REPLY_SOURCES.includes(String(row.payload.source))
    if (ours && await untouched(db, shop.id, type, row.payload)) { mine = row; break }
  }
  if (mine) {
    // Exact match on what was read: an owner's edit or approval in between wins.
    const replaced = await db.from("pending_actions").update({ payload }).eq("id", mine.id).eq("shop_id", shop.id).eq("status", "pending").eq("payload", JSON.stringify(mine.payload)).select("id").maybeSingle()
    if (replaced.error) throw new Error("card could not be updated")
    if (replaced.data) return mine.id
  }
  const added = await db.from("pending_actions").insert({ shop_id: shop.id, action_type: type, payload, requested_by: shop.owner_id }).select("id").single()
  if (added.error || !added.data) throw new Error("card could not be added")
  return (added.data as { id: string }).id
}

export async function continueConversation(
  db: SupabaseClient,
  shop: ConversationShop,
  input: ConversationInput,
  deps: { client?: BoundaryModelClient; now?: Date } = {}
): Promise<ConversationOutcome> {
  const context = await loadConversation(db, shop, input.customerId, deps.now)
  if (!context || context.messages.at(-1)?.role !== "customer") return { status: "not_in_conversation" }
  const turn = await writeTurn(context, { client: deps.client })
  // Counted like every other draft, once per customer message, whenever the model ran.
  if (turn.invoked) {
    const priced = priceUsage(await getPricing(db), "outreach_draft", 1)
    await recordUsage(db, shop.id, "outreach_draft", { credits: priced.credits, wholesaleCost: priced.wholesale_cost, retailCost: priced.retail_cost, vendorRef: `conversation:${input.messageRef}` })
  }
  if (turn.status === "held") return { status: "held", reasons: turn.reasons, invoked: turn.invoked }
  const choice = turn.value
  if (choice.action === "no_reply") return { status: "nothing_to_say", invoked: true }

  const { customer } = context
  if (choice.action === "book_time" && context.service && customer.phone && context.minutes > 0) {
    const start = new Date(context.openings[choice.opening].iso)
    const availability = await stagingAvailability(db, shop.id, { start, end: new Date(start.getTime() + context.minutes * 60_000), path: "stage:conversation_agent" })
    const why = `They picked ${context.openings[choice.opening].label} for ${context.service.name}`
    const v = context.vehicle
    const pendingId = await stageCard(db, shop, "book_appointment", customer.id, {
      agent: AGENT, source: "conversation_agent", reason: why,
      customer_id: customer.id, customer_name: customer.name ?? customer.phone, phone: customer.phone, email: customer.email,
      car_info: v ? [v.year, v.make, v.model].filter(Boolean).join(" ") || null : null,
      service: context.service.name, iso_start_time: start.toISOString(), duration_minutes: context.minutes, timezone: shop.timezone ?? null, pin_notes: null,
      ...(context.quote ? { quote_id: context.quote.id } : {}), ...(context.leadId ? { lead_id: context.leadId } : {}),
      ...(availability.summary ? { availability: availability.summary } : {}),
    })
    await recordActionDecision(db, { shopId: shop.id, pendingActionId: pendingId, source: "conversation_agent", because: `Prepared a booking because ${why[0].toLowerCase()}${why.slice(1)}.`, inputs: { step: context.step } })
    return { status: "staged", kind: "booking", pendingId, invoked: true }
  }

  // They chose a time, but there is no phone or service to book with: a person finishes it.
  const needsOwner = choice.action !== "reply"
  const why = choice.action === "reply" ? replyReason(context) : `Needs you. ${choice.action === "ask_owner" ? OWNER_WHY[choice.reason] : "They picked a time, but the booking is missing details"}`
  const body = choice.action === "reply" ? choice.text : handoffReply(customer.name, shop.name)
  const sms = input.channel === "sms"
  const payload = await servicePayload(db, shop.id, {
    agent: AGENT, ...(needsOwner ? { needs_owner: true } : {}), category: "transactional", reason: why, customer_id: customer.id, customer_name: customer.name, body,
    ...(sms
      ? { to_phone: input.destination, source: "sms_auto_draft", twilio_message_sid: input.messageRef }
      : { to_email: input.destination, source: "email_auto_draft", aurinko_inbound_message_id: input.messageRef, subject: replySubject(input.subject, shop.name) }),
  })
  const pendingId = await stageCard(db, shop, sms ? "send_sms" : "send_email", customer.id, payload)
  await recordActionDecision(db, { shopId: shop.id, pendingActionId: pendingId, source: "conversation_agent", because: `Drafted a reply because they wrote back. ${why}.`, inputs: { step: context.step, needs_owner: needsOwner } })
  return { status: "staged", kind: needsOwner ? "needs_owner" : "reply", pendingId, invoked: true }
}

function replySubject(subject: string | null | undefined, shopName: string): string {
  const clean = (subject ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 180)
  return clean ? (/^re:/i.test(clean) ? clean : `Re: ${clean}`) : `Your message to ${shopName}`
}
