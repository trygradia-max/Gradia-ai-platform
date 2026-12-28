/**
 * Automation catalog cron (CRM C5) — every 5 minutes (vercel.json; the
 * 5-minute cadence exists for new_lead_instant, where speed is the point).
 * Runs the catalog sweeps per shop plus the C4 close sweep (paid → closed
 * after 48h). #5/#6 stay on their own existing crons.
 *
 * Everything downstream is idempotent (automation_runs trigger_ref), stages
 * through pending_actions, and sends only via the one send path with the
 * A2P / quiet-hours / opt-out / credit gates intact — so a 5-minute cadence
 * can never double-send or bypass anything.
 */

import { checkPlatformLimits } from "@/lib/platform-limits"
import { allRows, eachLimit, rotate } from "@/lib/scale"
import { runCron } from "@/lib/cron-run"
import { closeOldPaidJobs } from "@/lib/jobs"
import { indexMissedConversations } from "@/lib/memory-index"
import { runAutomationSweeps, type SweepStats } from "@/lib/automation-sweeps"
import { learnDueShops } from "@/lib/playbook-learn"
import { workShop } from "@/lib/run-new-leads"
import { RUN_SHOP_COLUMNS, type RunShop } from "@/lib/runs"
import { deliverLeadAlerts } from "@/lib/lead-alerts"
import { runWhisperSuggestionSweep } from "@/lib/whisper-suggestion-sweep"
import { createServiceClient } from "@/lib/supabase/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300

async function handle(request: Request) {
  const expected = process.env.CRON_SECRET?.trim()
  if (!expected) {
    console.error("[cron/automations] CRON_SECRET not configured")
    return new Response("Unauthorized", { status: 401 })
  }
  if (request.headers.get("authorization") !== `Bearer ${expected}`) {
    return new Response("Unauthorized", { status: 401 })
  }

  const supabase = createServiceClient()

  // The shared accounts, before any new spending. A failed check never stops the shops.
  const limits = await checkPlatformLimits(supabase).catch((err: unknown) => {
    console.error("[cron/automations] platform limits failed:", err)
    return null
  })

  // First, and for every shop: an owner shouldn't wait on the texting sweeps below.
  const leadAlerts = await deliverLeadAlerts(supabase)

  // Shops with something to send from: a texting number, or a connected mailbox.
  const { data, error } = await allRows((from, to) =>
    supabase
      .from("shops")
      .select(RUN_SHOP_COLUMNS)
      .or("twilio_phone_number.not.is.null,aurinko_access_token_enc.not.is.null,is_demo.is.true")
      .order("id")
      .range(from, to)
  )
  if (error) {
    return Response.json({ ok: false, error: error.message }, { status: 500 })
  }
  const shops =
    (data as unknown as RunShop[] | null) ?? []

  const perShop: Record<string, SweepStats> = {}
  let whisperStaged = 0
  let finished = 0
  // A few shops at once, each shop still one step at a time. Stops in time to finish cleanly.
  const waiting = await eachLimit(rotate(shops, Math.floor(Date.now() / 300_000)), 8, async (shop) => {
    try {
      perShop[shop.id] = await runAutomationSweeps(supabase, shop)
    } catch (err) {
      console.error("[cron/automations] sweeps failed for", shop.id, err)
    }
    try {
      // Where Gradia is on, it finishes what the steps above and everything else prepared.
      finished += (await workShop(supabase, shop)).done
    } catch (err) {
      console.error("[cron/automations] run failed for", shop.id, err)
    }
    if (!shop.twilio_phone_number) return // Suggested texts need a number to text from.
    try {
      // C6a Whisper suggestions — metered per draft with credit pre-check
      // (fail closed inside), idempotent per suggestion ref.
      const whisper = await runWhisperSuggestionSweep(supabase, shop)
      whisperStaged += whisper.staged
    } catch (err) {
      console.error("[cron/automations] whisper sweep failed for", shop.id, err)
    }
  }, 230_000)
  if (waiting > 0) console.warn(`[cron/automations] ${waiting} of ${shops.length} shops wait for the next run`)

  const closed = await closeOldPaidJobs(supabase)
  // Last, so reading calendars never holds up a customer. Each shop comes around once a week.
  const learned = waiting > 0 ? 0 : await learnDueShops(supabase)

  // Conversations that couldn't be made searchable when they were saved. A failure waits for the next run.
  const memory = waiting > 0 ? null : await indexMissedConversations(supabase).catch((err: unknown) => {
    console.error("[cron/automations] conversation index failed:", err)
    return null
  })

  return Response.json({
    ok: true,
    memory,
    shops: shops.length,
    waiting,
    limits: limits?.readings.map((r) => ({ kind: r.kind, percent: Math.round((r.used / r.limit) * 100) })) ?? "unread",
    closed: closed.closed,
    whisperStaged,
    finished,
    learned,
    leadAlerts,
    perShop,
  })
}

/** P0-012: every cron runs through one wrapper — heartbeat stamps + one ops alert on failure. */
export const GET = (request: Request) => runCron("automations", request, handle)
