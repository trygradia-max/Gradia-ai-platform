/**
 * Automation catalog (CRM C5) — TOGGLES, NOT A BUILDER. Nine pre-built
 * automations; owners flip them on, pick approval|autopilot, and edit the
 * message template. Triggers are CODE on real events (sweeps + the existing
 * confirm/reminder crons routed through here) — no agent loops.
 *
 * Send discipline: everything stages the standard send_sms pending action, or
 * send_email when the shop can't text yet or this person may not be texted
 * (lib/follow-up-route.ts). An email always waits for approval.
 * approval → it waits in /approvals. autopilot → it executes through
 * executeApproval immediately (the same A2P / quiet-hours / opt-out /
 * metering gate as every outbound), with a credit pre-check first (fail
 * closed) and a Package-2 entitlement gate — without the entitlement an
 * "autopilot" entry degrades to staging, never to silence.
 *
 * HARD FLOOR: entries flagged touches_money_or_calendar can never be
 * autopilot — enforced in autonomy.ts (isAutomationAutopilotAllowed) and
 * locked by guardrails tests. None of the entries carry the flag; the
 * floor exists so a future entry can't quietly cross it.
 */

import { servicePayload } from "@/lib/service-purpose"
import type { SupabaseClient } from "@supabase/supabase-js"

import { isAutomationAutopilotAllowed } from "@/lib/autonomy"
import { hasAutopilot } from "@/lib/entitlements"
import { precheckCredits, type ShopCreditFields } from "@/lib/credits"
import { recordInteraction } from "@/lib/memory"
import { isUniqueViolation } from "@/lib/provider-events"
import type { AutomationMode, ShopRow } from "@/lib/types/database"

export type AutomationCatalogKey =
  | "new_lead_instant"
  | "missed_call_textback"
  | "lead_chase"
  | "quote_followup"
  | "lead_revival"
  | "appt_confirmation"
  | "appt_reminder"
  | "job_completed"
  | "review_request"
  | "service_due"

export type AutomationCatalogEntry = {
  key: AutomationCatalogKey
  /** Plain-English sentence the Settings toggle shows (no vendor names). */
  sentence: string
  /** Only where Gradia runs the follow-ups. Never offered as a switch. */
  runOnly?: true
  detail: string
  /** Spec default mode. Existing shops only ever see behavior change by
   *  opting in: everything defaults OFF except the two that already run
   *  today (#5/#6), which default ON + approval — their exact current
   *  behavior (zero-behavior-change rail). */
  defaultEnabled: boolean
  defaultMode: AutomationMode
  /** Money/calendar floor — such entries can never be autopilot. */
  touchesMoneyOrCalendar: boolean
  /** Default SMS template. {tokens} fill from code, never a model. */
  defaultTemplate: string
  /** Subject line when this goes by email. */
  emailSubject?: string
}

export const AUTOMATION_CATALOG: AutomationCatalogEntry[] = [
  {
    key: "new_lead_instant",
    sentence: "Text a new lead if nobody's reached out within 5 minutes.",
    detail: "Speed wins the job — an instant reply while they're still shopping.",
    defaultEnabled: false,
    defaultMode: "autopilot",
    touchesMoneyOrCalendar: false,
    defaultTemplate:
      "Hi {customer_name}, it's {shop_name} — thanks for reaching out! What are you looking to get done? Happy to get you a price. — {shop_name}",
  },
  {
    key: "lead_chase",
    runOnly: true,
    sentence: "Check in with a new lead who hasn't answered, on days 1, 3 and 7.",
    detail: "Stops the moment they reply, book or get a quote.",
    defaultEnabled: false,
    defaultMode: "approval",
    touchesMoneyOrCalendar: false,
    defaultTemplate: "Hi {customer_name}, it's {shop_name}. Still want a hand with your car? Reply here and we'll get you a price and a time. — {shop_name}",
    emailSubject: "Still want a hand with your car?",
  },
  {
    key: "missed_call_textback",
    sentence: "Text back anyone whose call we couldn't take.",
    detail: "A missed call becomes a text thread instead of a lost job.",
    defaultEnabled: false,
    defaultMode: "autopilot",
    touchesMoneyOrCalendar: false,
    defaultTemplate:
      "Hi, it's {shop_name} — sorry we missed your call! Text us here and we'll get you sorted. — {shop_name}",
  },
  {
    key: "quote_followup",
    sentence: "Follow up on quotes that haven't been answered (3 gentle touches).",
    detail: "2, 5, and 12 days after sending — escalating from nudge to last call.",
    defaultEnabled: false,
    defaultMode: "approval",
    touchesMoneyOrCalendar: false,
    defaultTemplate:
      "Hi {customer_name}, just checking you saw the quote we sent over: {quote_link}. Any questions, we're right here. — {shop_name}",
    emailSubject: "Your quote from {shop_name}",
  },
  {
    key: "lead_revival",
    sentence: "Revive leads that went quiet for 3 weeks.",
    detail: "Only leads who actually engaged once — never cold spam.",
    defaultEnabled: false,
    defaultMode: "approval",
    touchesMoneyOrCalendar: false,
    defaultTemplate:
      "Hi {customer_name}, it's {shop_name} — still thinking about getting the car done? We'd love to fit you in this week. — {shop_name}",
    emailSubject: "Still thinking about it?",
  },
  {
    key: "appt_confirmation",
    sentence: "Ask customers to confirm their appointment by text.",
    detail: "Runs today: the confirm-by-text goes out ahead of the visit.",
    defaultEnabled: true, // pre-catalog behavior — do not change
    defaultMode: "approval", // pre-catalog behavior: staged for approval
    touchesMoneyOrCalendar: false,
    defaultTemplate: "", // empty = keep the built-in confirm copy (unchanged)
  },
  {
    key: "appt_reminder",
    sentence: "Send a reminder the day before every appointment.",
    detail: "Runs today: the 24-hour reminder, drafted in our voice.",
    defaultEnabled: true, // pre-catalog behavior — do not change
    defaultMode: "approval", // pre-catalog behavior: staged for approval
    touchesMoneyOrCalendar: false,
    defaultTemplate: "", // empty = keep the drafted reminder copy (unchanged)
  },
  {
    key: "job_completed",
    sentence: "Thank customers when their job wraps, with care instructions.",
    detail: "Lands right after you tap Complete — thanks plus aftercare.",
    defaultEnabled: false,
    defaultMode: "autopilot",
    touchesMoneyOrCalendar: false,
    defaultTemplate:
      "Hi {customer_name}, thanks for trusting {shop_name} with the {services}! Quick care tip: skip washes for 48 hours and rinse gently the first week. Anything looks off, let us know. — {shop_name}",
    emailSubject: "Thanks from {shop_name}",
  },
  {
    key: "review_request",
    sentence: "Ask for a review a few hours after a job completes.",
    detail: "Same neutral ask for everyone, with your public review link.",
    defaultEnabled: false,
    defaultMode: "approval",
    touchesMoneyOrCalendar: false,
    defaultTemplate:
      "Hi {customer_name}, thanks again from {shop_name}! If you have a minute, a quick review means the world to a small shop: {review_link} — {shop_name}",
    emailSubject: "How did we do?",
  },
  {
    key: "service_due",
    sentence: "Invite customers back when their next service is due.",
    detail: "Uses the date set when their last job was completed. Only people who said yes to offers.",
    defaultEnabled: false,
    defaultMode: "approval",
    touchesMoneyOrCalendar: false,
    defaultTemplate:
      "Hi {customer_name}, it's {shop_name}. Your {services} is due for its next visit. Want us to find you a time? Just reply here. — {shop_name}",
    emailSubject: "Your {services} is due",
  },
]

/** The follow-ups an owner can switch themselves. */
export const SWITCHABLE_AUTOMATIONS = AUTOMATION_CATALOG.filter((e) => !e.runOnly)
export const AUTOMATION_KEYS = SWITCHABLE_AUTOMATIONS.map((e) => e.key)

export function catalogEntry(key: AutomationCatalogKey): AutomationCatalogEntry {
  const entry = AUTOMATION_CATALOG.find((e) => e.key === key)
  if (!entry) throw new Error(`Unknown automation: ${key}`)
  return entry
}

/** {token} fill — code only, unknown tokens collapse to nothing. */
export function renderTemplate(
  template: string,
  vars: Record<string, string | null | undefined>
): string {
  return template
    .replace(/\{([a-z_]+)\}/g, (_, token: string) => (vars[token] ?? "").trim())
    .replace(/[ \t]{2,}/g, " ")
    .trim()
}

export type AutomationConfig = {
  key: AutomationCatalogKey
  automationId: string | null
  enabled: boolean
  mode: AutomationMode
  template: string
  config: Record<string, unknown>
}

type AutomationRowLite = {
  id: string
  catalog_key: string
  enabled: boolean
  mode: AutomationMode
  template_overrides: Record<string, unknown>
  config: Record<string, unknown>
}

/** Merged view: DB row when the owner touched it, catalog defaults otherwise.
 *  Pre-C1 DBs (no automations table) fall back to pure defaults. */
export async function loadAutomationConfigs(
  supabase: SupabaseClient,
  shopId: string,
  runMode: ShopRow["run_mode"] | undefined = null
): Promise<Map<AutomationCatalogKey, AutomationConfig>> {
  const out = new Map<AutomationCatalogKey, AutomationConfig>()
  for (const entry of AUTOMATION_CATALOG) {
    out.set(entry.key, {
      key: entry.key,
      automationId: null,
      enabled: entry.defaultEnabled,
      mode: entry.defaultMode,
      template: entry.defaultTemplate,
      config: {},
    })
  }
  const { data, error } = await supabase
    .from("automations")
    .select("id, catalog_key, enabled, mode, template_overrides, config")
    .eq("shop_id", shopId)
  if (error) {
    console.warn("[automations] config load skipped (pre-C1?):", error.message)
    return runMode ? allOn(out) : out
  }
  for (const row of (data as AutomationRowLite[] | null) ?? []) {
    const key = row.catalog_key as AutomationCatalogKey
    const entry = AUTOMATION_CATALOG.find((e) => e.key === key)
    if (!entry) continue
    const template =
      typeof row.template_overrides?.sms === "string" && row.template_overrides.sms.trim()
        ? (row.template_overrides.sms as string)
        : entry.defaultTemplate
    out.set(key, {
      key,
      automationId: row.id,
      enabled: row.enabled,
      // The floor is enforced on write AND on read — a stale autopilot row
      // for a flagged entry degrades to approval.
      mode: isAutomationAutopilotAllowed(key) ? row.mode : "approval",
      template,
      config: row.config ?? {},
    })
  }
  return runMode ? allOn(out) : out
}

/**
 * Where Gradia runs the follow-ups there is nothing to switch on: all of them are, in the owner's own wording if
 * they wrote some. Each one is prepared here and finished in one place, `runs.ts`, which is where Pause works.
 */
function allOn(configs: Map<AutomationCatalogKey, AutomationConfig>): Map<AutomationCatalogKey, AutomationConfig> {
  for (const [key, config] of configs) configs.set(key, { ...config, enabled: true, mode: "approval" })
  return configs
}

/** Find-or-create the automations row (runs need the FK). */
export async function ensureAutomationRow(
  supabase: SupabaseClient,
  shopId: string,
  key: AutomationCatalogKey,
  desired?: { enabled?: boolean; mode?: AutomationMode }
): Promise<string | null> {
  const entry = catalogEntry(key)
  const { data: existing } = await supabase
    .from("automations")
    .select("id")
    .eq("shop_id", shopId)
    .eq("catalog_key", key)
    .maybeSingle()
  if (existing) return (existing as { id: string }).id
  const { data, error } = await supabase
    .from("automations")
    .insert({
      shop_id: shopId,
      catalog_key: key,
      enabled: desired?.enabled ?? entry.defaultEnabled,
      mode: desired?.mode ?? entry.defaultMode,
    })
    .select("id")
    .single()
  if (error || !data) {
    console.warn("[automations] row create skipped (pre-C1?):", error?.message)
    return null
  }
  return (data as { id: string }).id
}

/**
 * Switch follow-ups on, approval first. A row the owner already has on keeps its own mode;
 * nothing here can make a message send by itself.
 */
export async function turnOnFollowUps(supabase: SupabaseClient, shopId: string, opts: { onlyNew: boolean }): Promise<boolean> {
  const rows = SWITCHABLE_AUTOMATIONS.map((e) => ({ shop_id: shopId, catalog_key: e.key, enabled: true, mode: "approval" }))
  const { error } = await supabase.from("automations").upsert(rows, { onConflict: "shop_id,catalog_key", ignoreDuplicates: true })
  if (error) return false
  if (opts.onlyNew) return true
  const { error: offError } = await supabase
    .from("automations").update({ enabled: true, mode: "approval", updated_at: new Date().toISOString() })
    .eq("shop_id", shopId).eq("enabled", false).in("catalog_key", AUTOMATION_KEYS)
  return !offError
}

/**
 * Catalog consult for the PRE-EXISTING confirm/reminder crons (#5/#6).
 * Their staging machinery is untouched; they ask two questions here:
 * "is this still on?" and "which copy/mode?". The defaults reproduce
 * today's behavior exactly (enabled + approval + built-in copy), so a shop
 * that never opens the catalog sees zero change — locked by tests.
 */
export async function catalogGateFor(
  supabase: SupabaseClient,
  shopId: string,
  key: AutomationCatalogKey,
  runMode: ShopRow["run_mode"] | undefined = null
): Promise<AutomationConfig> {
  const configs = await loadAutomationConfigs(supabase, shopId, runMode)
  return configs.get(key)!
}

/**
 * Post-stage hook for #5/#6: record the run for history, and when the owner
 * flipped the entry to autopilot (never the default), execute the already-
 * staged pending action through the one send path — same entitlement +
 * credit + policy gates as every autopilot automation.
 */
export async function afterCatalogStage(
  supabase: SupabaseClient,
  shop: Pick<ShopRow, "id" | "owner_id" | "plan" | "voice_addon" | "tier" | "credit_period_start">,
  config: AutomationConfig,
  pendingId: string,
  ref: { customerId: string | null; triggerRef: string }
): Promise<"staged" | "sent"> {
  const automationId =
    config.automationId ?? (await ensureAutomationRow(supabase, shop.id, config.key))

  // Claim the run row BEFORE any execution (P0-005 / D-023: insert-first,
  // constraint-backed). Under overlapping crons only one invocation wins the
  // (automation_id, trigger_ref) unique — the loser exits before it can
  // execute, killing the double-send race. A duplicate is a normal outcome.
  let claimId: string | null = null
  if (automationId) {
    const { data: claimed, error: claimErr } = await supabase
      .from("automation_runs")
      .insert({
        shop_id: shop.id,
        automation_id: automationId,
        customer_id: ref.customerId,
        trigger_ref: ref.triggerRef,
        status: "staged",
        pending_action_id: pendingId,
        result: {},
      })
      .select("id")
      .single()
    if (claimErr) {
      if (isUniqueViolation(claimErr)) {
        console.info(
          `[idempotency] duplicate automation ${config.key}:${ref.triggerRef} ignored`
        )
        return "staged"
      }
      console.error("[automations] run claim failed:", claimErr)
      return "staged"
    }
    claimId = (claimed as { id: string }).id
  }

  let autopilot = config.mode === "autopilot" && isAutomationAutopilotAllowed(config.key)
  if (autopilot && !hasAutopilot(shop)) autopilot = false
  if (autopilot) {
    const credit = await precheckCredits(supabase, shop as ShopCreditFields, 1)
    if (!credit.ok) autopilot = false
  }

  let status: "staged" | "sent" = "staged"
  let held: string | null = null
  if (autopilot) {
    const { executeApproval } = await import("@/lib/approvals")
    const result = await executeApproval(supabase, pendingId, shop.id, {
      userId: shop.owner_id,
    }, { context: "automatic" })
    if (result.ok && result.status === "executed") status = "sent"
    else if (!result.ok) held = result.error
  }

  // Lifecycle transition on the claim row (staged → sent / held note). The
  // row itself is never deleted; financial ledgers stay append-only.
  if (claimId && (status !== "staged" || held)) {
    await supabase
      .from("automation_runs")
      .update({ status, result: held ? { held } : {} })
      .eq("id", claimId)
  }
  return status
}

export type AutomationTarget = {
  customerId: string | null
  leadId?: string | null
  /** Where it goes: exactly one of the two. */
  toPhone?: string
  toEmail?: string
  subject?: string
  customerName: string | null
  body: string
  /** Idempotency key — one run per (automation, trigger_ref), ever. */
  triggerRef: string
  reason: string
  category?: "marketing" | "transactional"
  /** What a transactional text is about. Checked against the record, never taken on trust. */
  appointmentId?: string
  callRecordId?: string
  quoteId?: string
  /** A check-in they didn't ask for. By email it carries the address and unsubscribe link. */
  followUp?: boolean
}

export type AutomationRunOutcome =
  /** skipped_unverified: nothing on record shows this person asked, so no draft was made. */
  | { ok: true; status: "sent" | "staged" | "skipped_duplicate" | "skipped_unverified" }
  | { ok: false; error: string }

/**
 * Stage-or-send for one target. Approval stages; autopilot executes through
 * the ONE send path (executeApproval → A2P/quiet-hours/opt-out/metering).
 * Fail-closed: credit pre-check before autopilot; missing Package 2
 * degrades autopilot to staging. Every attempt lands in automation_runs.
 */
export async function runAutomationForTarget(
  supabase: SupabaseClient,
  shop: Pick<ShopRow, "id" | "owner_id" | "name" | "plan" | "voice_addon" | "tier" | "credit_period_start">,
  config: AutomationConfig,
  target: AutomationTarget
): Promise<AutomationRunOutcome> {
  if (!config.enabled) return { ok: true, status: "skipped_duplicate" }

  const automationId =
    config.automationId ??
    (await ensureAutomationRow(supabase, shop.id, config.key, {
      enabled: config.enabled,
      mode: config.mode,
    }))
  if (!automationId) return { ok: false, error: "automations table unavailable (pre-C1?)" }

  // Idempotency — never touch the same trigger twice. Fast-path read kept
  // for cheap skips (and graceful degradation without the constraint); the
  // real guard is the claim insert below, backed by the DB unique
  // (P0-005 / D-023: insert-first, never check-then-insert alone).
  const { data: priorRun } = await supabase
    .from("automation_runs")
    .select("id, status")
    .eq("automation_id", automationId)
    .eq("trigger_ref", target.triggerRef)
    .neq("status", "failed")
    .limit(1)
    .maybeSingle()
  if (priorRun) return { ok: true, status: "skipped_duplicate" }

  const byEmail = !target.toPhone
  if (byEmail && !(target.toEmail && target.subject)) return { ok: false, error: "no destination" }
  const draft: Record<string, unknown> = {
    ...(byEmail ? { to_email: target.toEmail, subject: target.subject } : { to_phone: target.toPhone }),
    body: target.body,
    customer_name: target.customerName,
    customer_id: target.customerId,
    reason: target.reason,
    source: `automation:${config.key}`,
    category: target.category ?? "marketing",
    ...(target.appointmentId ? { appointment_id: target.appointmentId } : {}),
    ...(target.callRecordId ? { call_record_id: target.callRecordId } : {}),
    ...(target.quoteId ? { quote_id: target.quoteId } : {}),
    ...(target.followUp ? { follow_up: true } : {}),
    drafted_at: new Date().toISOString(),
  }
  // A service message is only sent with proof of why. Without it the send step refuses it
  // even after approval, so don't put one in front of the owner.
  const payload = draft.category === "transactional" ? await servicePayload(supabase, shop.id, draft) : draft
  if (draft.category === "transactional" && !payload.service_proof) return { ok: true, status: "skipped_unverified" }

  // Claim the run BEFORE staging anything. Two overlapping cron invocations
  // both reach this insert; the (automation_id, trigger_ref) unique lets
  // exactly one through — the loser exits with zero side effects. Duplicate
  // is a normal outcome (info, not error).
  const { data: claimed, error: claimErr } = await supabase
    .from("automation_runs")
    .insert({
      shop_id: shop.id,
      automation_id: automationId,
      customer_id: target.customerId,
      lead_id: target.leadId ?? null,
      trigger_ref: target.triggerRef,
      status: "staged",
      pending_action_id: null,
      result: {},
    })
    .select("id")
    .single()
  if (claimErr || !claimed) {
    if (isUniqueViolation(claimErr)) {
      console.info(
        `[idempotency] duplicate automation ${config.key}:${target.triggerRef} ignored`
      )
      return { ok: true, status: "skipped_duplicate" }
    }
    return { ok: false, error: claimErr?.message ?? "run claim failed" }
  }
  const claimId = (claimed as { id: string }).id

  // Lifecycle transitions on the ONE claim row (staged → sent/failed). The
  // row is never deleted; 'failed' rows sit outside the unique so the next
  // cron can retry — a failure is durable and observable, never silent.
  const finalizeRun = async (
    status: "staged" | "sent" | "failed",
    result: Record<string, unknown> = {},
    pendingActionId: string | null = null
  ) => {
    await supabase
      .from("automation_runs")
      .update({
        status,
        result,
        ...(pendingActionId ? { pending_action_id: pendingActionId } : {}),
      })
      .eq("id", claimId)
  }

  const { data: pending, error: pendingErr } = await supabase
    .from("pending_actions")
    .insert({
      shop_id: shop.id,
      action_type: byEmail ? "send_email" : "send_sms",
      payload,
      requested_by: shop.owner_id,
    })
    .select("id")
    .single()
  if (pendingErr || !pending) {
    await finalizeRun("failed", { error: pendingErr?.message ?? "stage failed" })
    return { ok: false, error: pendingErr?.message ?? "stage failed" }
  }
  const pendingId = (pending as { id: string }).id

  // The floor + entitlement + credit gates decide whether autopilot may fire.
  // The autopilot switch was offered for texts, so an email always waits.
  let autopilot = !byEmail && config.mode === "autopilot" && isAutomationAutopilotAllowed(config.key)
  if (autopilot && !hasAutopilot(shop)) {
    autopilot = false // Core shops stay approve-first — degrade, don't drop.
  }
  if (autopilot) {
    const credit = await precheckCredits(supabase, shop as ShopCreditFields, 1)
    if (!credit.ok) autopilot = false // fail closed → wait in /approvals
  }

  if (!autopilot) {
    await finalizeRun("staged", {}, pendingId)
    return { ok: true, status: "staged" }
  }

  const { executeApproval } = await import("@/lib/approvals")
  const result = await executeApproval(supabase, pendingId, shop.id, {
    userId: shop.owner_id,
  }, { context: "automatic" })
  if (!result.ok) {
    // Held by the send path (quiet hours / A2P / opt-out) — the pending
    // action was rolled back to pending and stays visible in /approvals.
    await finalizeRun("staged", { held: result.error }, pendingId)
    return { ok: true, status: "staged" }
  }

  await finalizeRun("sent", {}, pendingId)
  await recordInteraction(supabase, {
    shopId: shop.id,
    customerId: target.customerId,
    channel: "note",
    role: "system",
    content: `Automation sent: ${catalogEntry(config.key).sentence}`,
    metadata: { kind: "automation", catalog_key: config.key, trigger_ref: target.triggerRef },
  })
  return { ok: true, status: "sent" }
}
