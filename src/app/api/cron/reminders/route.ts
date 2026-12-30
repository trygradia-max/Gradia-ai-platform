/**
 * 24-hour appointment reminder cron.
 *
 * Text first. When the shop can't text yet (no number, or carriers haven't
 * approved it) or the customer has no phone, the reminder is an email from the
 * shop's connected Gmail instead. An email reminder always waits for approval:
 * the autopilot switch was offered for texts.
 *
 * Runs hourly (see vercel.json). Each invocation:
 *   1. Finds appointments scheduled 23-25h from now where no reminder
 *      has been staged yet (reminder_pending_action_id IS NULL).
 *   2. Drafts a short reminder SMS via Claude.
 *   3. Stages it as a send_sms pending_action (HITL — operator
 *      approves before send, same as every other Gradia outbound).
 *   4. Stamps appointments.reminder_pending_action_id so the next
 *      cron run skips it.
 *
 * Vercel cron auth: every request includes `Authorization: Bearer
 * <CRON_SECRET>` when CRON_SECRET is set in env. We fail closed if
 * the header doesn't match.
 */

import { eachLimit } from "@/lib/scale"
import { runCron } from "@/lib/cron-run"
import {
  afterCatalogStage,
  catalogGateFor,
  renderTemplate,
  type AutomationConfig,
} from "@/lib/automations"
import { hasMailCredential } from "@/lib/google-access"
import { servicePayload } from "@/lib/service-purpose"
import { bookingZone, formatDateTime } from "@/lib/shop-day"
import { creditStop, recordUsage } from "@/lib/credits"
import { getPricing, priceUsage } from "@/lib/pricing"
import { draftAppointmentReminderSms } from "@/lib/sms-drafter"
import { createServiceClient } from "@/lib/supabase/service"
import { smsGateForShop } from "@/lib/telephony-provider"
import type { AppointmentRow, CustomerRow, ShopRow } from "@/lib/types/database"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const WINDOW_LOWER_HOURS = 23
const WINDOW_UPPER_HOURS = 25

type JoinedAppointment = AppointmentRow & {
  shop: Pick<
    ShopRow,
    | "id" | "name" | "owner_id" | "twilio_phone_number" | "plan" | "voice_addon" | "tier" | "credit_period_start" | "timezone"
    | "gradia_number_e164" | "a2p_status" | "a2p_verified_at" | "byo_sms_verified" | "aurinko_access_token_enc" | "settings" | "run_mode" | "is_demo"
  > | null
  customer: Pick<CustomerRow, "id" | "name" | "phone" | "email"> | null
}

function unauthorized() {
  return new Response("Unauthorized", { status: 401 })
}

async function handle(request: Request) {
  const expected = process.env.CRON_SECRET?.trim()
  if (!expected) {
    console.error("[cron/reminders] CRON_SECRET not configured")
    return unauthorized()
  }
  const provided = request.headers.get("authorization")
  if (provided !== `Bearer ${expected}`) {
    return unauthorized()
  }

  const supabase = createServiceClient()

  const now = Date.now()
  const lower = new Date(now + WINDOW_LOWER_HOURS * 60 * 60 * 1000).toISOString()
  const upper = new Date(now + WINDOW_UPPER_HOURS * 60 * 60 * 1000).toISOString()

  const { data, error } = await supabase
    .from("appointments")
    .select(
      `
        *,
        shop:shops!inner(id, name, owner_id, twilio_phone_number, plan, tier, voice_addon, credit_period_start, timezone,
          gradia_number_e164, a2p_status, a2p_verified_at, byo_sms_verified, aurinko_access_token_enc, settings, run_mode, is_demo),
        customer:customers(id, name, phone, email)
      `
    )
    .gte("scheduled_at", lower)
    .lt("scheduled_at", upper)
    .is("reminder_pending_action_id", null)
    // Booked in the shop's other software, which sends its own reminder.
    .is("external_id", null)

  if (error) {
    console.error("[cron/reminders] query failed:", error)
    return Response.json({ ok: false, error: error.message }, { status: 500 })
  }

  const appointments = (data as JoinedAppointment[] | null) ?? []

  let staged = 0
  let skipped = 0
  let failed = 0

  // C5 catalog gate (#6 appt_reminder) — cached per shop. Defaults are
  // enabled + approval, i.e. EXACTLY the pre-catalog behavior of this cron.
  const gates = new Map<string, AutomationConfig>()
  const waiting = await eachLimit(appointments, 6, async (appt) => {
    const channel = reminderChannel(appt)
    if (!channel || !appt.shop) {
      skipped += 1
      return
    }
    let gate = gates.get(appt.shop.id)
    if (!gate) {
      gate = await catalogGateFor(supabase, appt.shop.id, "appt_reminder", appt.shop.run_mode)
      gates.set(appt.shop.id, gate)
    }
    if (!gate.enabled) {
      skipped += 1
      return
    }
    try {
      const ok = channel === "email"
        ? await stageEmailReminder(supabase, appt, gate)
        : await stageReminder(supabase, appt, gate)
      if (ok) staged += 1
      else skipped += 1
    } catch (err) {
      console.error("[cron/reminders] stage failed for", appt.id, err)
      failed += 1
    }
  }, 45_000)
  if (waiting > 0) console.warn(`[cron/reminders] ${waiting} of ${appointments.length} wait for the next run`)

  return Response.json({
    ok: true,
    considered: appointments.length,
    staged,
    skipped,
    failed,
  })
}

/** Which channel can carry this reminder, or null when neither can. */
function reminderChannel({ shop, customer }: JoinedAppointment): "sms" | "email" | null {
  if (!shop || !customer) return null
  if (shop.is_demo) return customer.phone ? "sms" : customer.email ? "email" : null
  const number = shop.twilio_phone_number
  const canText = Boolean(number && customer.phone)
  if (number && customer.phone && smsGateForShop(shop, number).allowed) return "sms"
  if (hasMailCredential(shop) && customer.email?.trim()) return "email"
  return canText ? "sms" : null // Staged and held, as before: Approvals says why.
}

async function stageEmailReminder(
  supabase: ReturnType<typeof createServiceClient>,
  appt: JoinedAppointment,
  gate: AutomationConfig
): Promise<boolean> {
  const { shop, customer } = appt
  const email = customer?.email?.trim()
  if (!shop || !customer || !email) return false

  // An email reminder agent may already have staged one for this appointment.
  const { data: existing, error: existingErr } = await supabase
    .from("pending_actions")
    .select("id")
    .eq("shop_id", shop.id)
    .eq("action_type", "send_email")
    .eq("payload->>appointment_id", appt.id)
    .eq("payload->>iso_start_time", appt.scheduled_at)
    .limit(1)
  if (existingErr) throw new Error("existing reminder check failed")
  if (existing && existing.length > 0) return false

  const when = formatDateTime(appt.scheduled_at, bookingZone(appt.timezone, shop.timezone), { withZone: true })
  const service = appt.service_name?.trim() || "appointment"
  const firstName = (customer.name ?? "").trim().split(/\s+/)[0] || "there"
  // Fixed wording: the time comes from the booking, never from a model.
  const body = gate.template.trim()
    ? renderTemplate(gate.template, { customer_name: firstName, shop_name: shop.name, services: service })
    : `Hi ${firstName},\n\nA quick reminder from ${shop.name}: your ${service} is ${when}.\n\nNeed to change it? Reply to this email.\n\n${shop.name}`

  const { data: pending, error } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: "send_email",
      payload: await servicePayload(supabase, shop.id, {
        category: "transactional",
        to_email: email,
        subject: `Reminder: ${service} ${when}`,
        body,
        customer_name: customer.name,
        customer_id: customer.id,
        reason: `Reminder · ${service} tomorrow`,
        source: "appointment_reminder",
        appointment_id: appt.id,
        iso_start_time: appt.scheduled_at,
      }),
      requested_by: shop.owner_id,
    })
    .select("id")
    .single()
  if (error || !pending) {
    console.error("[cron/reminders] email reminder insert failed:", error?.message)
    return false
  }

  await supabase
    .from("appointments")
    .update({ reminder_pending_action_id: pending.id })
    .eq("id", appt.id)
    .eq("shop_id", shop.id)
  await afterCatalogStage(supabase, shop, { ...gate, mode: "approval" }, pending.id, {
    customerId: customer.id,
    triggerRef: `reminder:${appt.id}`,
  })
  return true
}

async function stageReminder(
  supabase: ReturnType<typeof createServiceClient>,
  appt: JoinedAppointment,
  gate: AutomationConfig
): Promise<boolean> {
  if (!appt.shop || !appt.customer?.phone) return false
  if (await creditStop(supabase, appt.shop.id)) return false

  // Owner template override wins; the empty default keeps the drafted copy
  // (pre-catalog behavior, unchanged).
  const draft = gate.template.trim()
    ? renderTemplate(gate.template, {
        customer_name: (appt.customer.name ?? "there").split(/\s+/)[0],
        shop_name: appt.shop.name,
        services: appt.service_name ?? "appointment",
      })
    : await draftAppointmentReminderSms({
        shopName: appt.shop.name,
        customerName: appt.customer.name ?? "there",
        service: appt.service_name,
        isoStartTime: appt.scheduled_at,
        timezone: bookingZone(appt.timezone, appt.shop.timezone),
        vehicle: null,
      })
  if (!draft) return false
  if (!gate.template.trim()) {
    const priced = priceUsage(await getPricing(supabase), "outreach_draft", 1)
    await recordUsage(supabase, appt.shop.id, "outreach_draft", { credits: priced.credits, wholesaleCost: priced.wholesale_cost, retailCost: priced.retail_cost, vendorRef: `reminder:${appt.id}:${appt.scheduled_at}` })
  }

  const reason = appt.service_name?.trim()
    ? `Reminder · ${appt.service_name.trim()} tomorrow`
    : "Reminder · appointment tomorrow"

  // Transactional, with this appointment as its proof. Without both, the send step refuses
  // the text even after the owner approves it.
  const payload = await servicePayload(supabase, appt.shop.id, {
        category: "transactional",
        to_phone: appt.customer.phone,
        body: draft,
        customer_name: appt.customer.name,
        customer_id: appt.customer.id,
        reason,
        source: "appointment_reminder",
        appointment_id: appt.id,
        iso_start_time: appt.scheduled_at,
  })
  // Try again next hour rather than show a card that can't be sent.
  if (!payload.service_proof) return false

  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: appt.shop.id,
      action_type: "send_sms",
      payload,
      requested_by: appt.shop.owner_id,
    })
    .select("id")
    .single()

  if (pendingErr || !pending) {
    console.error(
      "[cron/reminders] pending_action insert failed:",
      pendingErr
    )
    return false
  }

  // Stamp the appointment so subsequent runs skip it — before anything
  // else can fail, so a hiccup can't cause duplicate pending_actions on
  // the next cron tick.
  await supabase
    .from("appointments")
    .update({ reminder_pending_action_id: pending.id })
    .eq("id", appt.id)
    .eq("shop_id", appt.shop.id)

  // C5: run history + (owner-opted) autopilot. Approval mode = no-op here.
  await afterCatalogStage(supabase, appt.shop, gate, pending.id, {
    customerId: appt.customer.id,
    triggerRef: `reminder:${appt.id}`,
  })

  return true
}

/** P0-012: every cron runs through one wrapper — heartbeat stamps + one ops alert on failure. */
export const GET = (request: Request) => runCron("reminders", request, handle)
