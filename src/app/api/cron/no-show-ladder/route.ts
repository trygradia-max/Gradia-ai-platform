/**
 * No-show ladder — confirm step (NEXT-2). Runs hourly (see vercel.json). Stages
 * a confirm-by-text for appointments inside the confirm window that haven't been
 * asked yet, mirroring the 24h reminder cron: stage a send_sms pending_action
 * (HITL — the owner approves before it goes out) and stamp
 * confirm_pending_action_id so the next tick skips it.
 *
 * The backfill nudge (the no-confirm path) is surfaced live on Home via the
 * co-owner card, not here. Calendar writes stay ALWAYS_HITL — this only ever
 * stages a message.
 *
 * Vercel cron auth: `Authorization: Bearer <CRON_SECRET>`. Fails closed.
 */

import { eachLimit } from "@/lib/scale"
import { runCron } from "@/lib/cron-run"
import {
  afterCatalogStage,
  catalogGateFor,
  renderTemplate,
  type AutomationConfig,
} from "@/lib/automations"
import { FEATURES } from "@/lib/features"
import { servicePayload } from "@/lib/service-purpose"
import {
  BACKFILL_CUTOFF_HOURS,
  CONFIRM_LEAD_HOURS,
  buildConfirmSms,
} from "@/lib/no-show-ladder"
import { bookingZone, formatDateTime } from "@/lib/shop-day"
import { createServiceClient } from "@/lib/supabase/service"
import type { AppointmentRow, CustomerRow, ShopRow } from "@/lib/types/database"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const HOUR_MS = 60 * 60 * 1000

type JoinedAppointment = AppointmentRow & {
  shop: Pick<
    ShopRow,
    "id" | "name" | "owner_id" | "twilio_phone_number" | "plan" | "voice_addon" | "tier" | "credit_period_start" | "timezone" | "run_mode" | "is_demo"
  > | null
  customer: Pick<CustomerRow, "id" | "name" | "phone"> | null
}

function unauthorized() {
  return new Response("Unauthorized", { status: 401 })
}

async function handle(request: Request) {
  const expected = process.env.CRON_SECRET?.trim()
  if (!expected) {
    console.error("[cron/no-show-ladder] CRON_SECRET not configured")
    return unauthorized()
  }
  if (request.headers.get("authorization") !== `Bearer ${expected}`) {
    return unauthorized()
  }
  if (!FEATURES.noShowLadder) {
    return Response.json({ ok: true, skipped: "feature disabled" })
  }

  const supabase = createServiceClient()

  // The confirm window: from the backfill cutoff out to the confirm lead time.
  const now = Date.now()
  const lower = new Date(now + BACKFILL_CUTOFF_HOURS * HOUR_MS).toISOString()
  const upper = new Date(now + CONFIRM_LEAD_HOURS * HOUR_MS).toISOString()

  const { data, error } = await supabase
    .from("appointments")
    .select(
      `
        *,
        shop:shops!inner(id, name, owner_id, twilio_phone_number, plan, tier, voice_addon, credit_period_start, timezone, run_mode, is_demo),
        customer:customers(id, name, phone)
      `
    )
    .gte("scheduled_at", lower)
    .lt("scheduled_at", upper)
    .is("confirm_pending_action_id", null)
    .is("confirmed_at", null)
    // Booked in the shop's other software, which sends its own reminder.
    .is("external_id", null)

  if (error) {
    console.error("[cron/no-show-ladder] query failed:", error)
    return Response.json({ ok: false, error: error.message }, { status: 500 })
  }

  const appointments = (data as JoinedAppointment[] | null) ?? []
  let staged = 0
  let skipped = 0
  let failed = 0

  // C5 catalog gate (#5 appt_confirmation) — defaults are enabled +
  // approval, i.e. EXACTLY this cron's pre-catalog behavior.
  const gates = new Map<string, AutomationConfig>()
  const waiting = await eachLimit(appointments, 6, async (appt) => {
    if ((!appt.shop?.twilio_phone_number && !appt.shop?.is_demo) || !appt.shop || !appt.customer?.phone) {
      skipped += 1
      return
    }
    let gate = gates.get(appt.shop.id)
    if (!gate) {
      gate = await catalogGateFor(supabase, appt.shop.id, "appt_confirmation", appt.shop.run_mode)
      gates.set(appt.shop.id, gate)
    }
    if (!gate.enabled) {
      skipped += 1
      return
    }
    try {
      const ok = await stageConfirm(supabase, appt, gate)
      if (ok) staged += 1
      else skipped += 1
    } catch (err) {
      console.error("[cron/no-show-ladder] stage failed for", appt.id, err)
      failed += 1
    }
  }, 45_000)
  if (waiting > 0) console.warn(`[cron/no-show-ladder] ${waiting} of ${appointments.length} wait for the next run`)

  return Response.json({ ok: true, considered: appointments.length, staged, skipped, failed })
}

async function stageConfirm(
  supabase: ReturnType<typeof createServiceClient>,
  appt: JoinedAppointment,
  gate: AutomationConfig
): Promise<boolean> {
  if (!appt.shop || !appt.customer?.phone) return false
  const when = formatDateTime(appt.scheduled_at, bookingZone(appt.timezone, appt.shop.timezone), { withZone: true })

  // Owner template override wins; the empty default keeps the built-in
  // confirm copy with its Reply-YES contract (pre-catalog behavior).
  const body = gate.template.trim()
    ? renderTemplate(gate.template, {
        customer_name: (appt.customer.name ?? "there").split(/\s+/)[0],
        shop_name: appt.shop.name,
        when,
        services: appt.service_name ?? "appointment",
      })
    : buildConfirmSms({
        shopName: appt.shop.name,
        customerName: appt.customer.name,
        service: appt.service_name,
        whenText: `on ${when}`,
      })
  const reason = appt.service_name?.trim()
    ? `Confirm · ${appt.service_name.trim()}`
    : "Confirm · appointment"

  const payload = await servicePayload(supabase, appt.shop.id, {
    to_phone: appt.customer.phone,
    body,
    customer_name: appt.customer.name,
    customer_id: appt.customer.id,
    reason,
    // A confirmation is transactional, not marketing. Its proof is this appointment.
    category: "transactional",
    source: "appointment_confirm",
    appointment_id: appt.id,
    iso_start_time: appt.scheduled_at,
  })
  // Without proof the send step refuses it even after approval. Try again next hour.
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
    console.error("[cron/no-show-ladder] pending insert failed:", pendingErr)
    return false
  }

  // Stamp right after staging so a hiccup can't double-stage next tick.
  await supabase
    .from("appointments")
    .update({ confirm_pending_action_id: pending.id })
    .eq("id", appt.id)
    .eq("shop_id", appt.shop.id)

  // C5: run history + (owner-opted) autopilot. Approval mode = no-op here.
  await afterCatalogStage(supabase, appt.shop, gate, pending.id, {
    customerId: appt.customer.id,
    triggerRef: `confirm:${appt.id}`,
  })

  return true
}

/** P0-012: every cron runs through one wrapper — heartbeat stamps + one ops alert on failure. */
export const GET = (request: Request) => runCron("no-show-ladder", request, handle)
