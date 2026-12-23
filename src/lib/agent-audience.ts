/**
 * Free-form audience resolver — the safe half of the hybrid Chat agent.
 *
 * A FreeformPlan describes WHO to reach with WHITELISTED structured filters,
 * never raw SQL. This module maps those filters to constrained Supabase
 * queries and applies the mandatory guardrails before anyone is drafted:
 *   - contact requirement (phone for sms, email for email)
 *   - inactivity / no-recent-inbound windows
 *   - cooldown (don't re-contact within N days)
 *   - opt-out (skip anyone who texted STOP / unsubscribe)
 *   - a hard recipient cap
 *
 * Both the live executor and the dry-run preview call resolveFreeformAudience,
 * so the preview the operator approves is exactly what would be staged.
 *
 * Guardrail note: cooldown + opt-out are keyed on customer_id. Leads without a
 * linked customer record can't be matched here; for those, Twilio's
 * carrier-level STOP handling remains the backstop at send time.
 */

import type { SupabaseClient } from "@supabase/supabase-js"

import { normalizeDestination } from "@/lib/contact-destination"
import { buildDrafterGrounding } from "@/lib/drafting-context"
import { draftCustomEmailForCustomer } from "@/lib/email-drafter"
import { winbackChannel } from "@/lib/recovery/winback-eligibility"
import { draftCustomSmsForCustomer } from "@/lib/sms-drafter"
import {
  customerIdsWithVehicle,
  describeVehicle,
  hasVehicleFilter,
  vehiclesByCustomerIds,
} from "@/lib/vehicles"
import type {
  CustomerRow,
  FreeformChannel,
  FreeformPlan,
  LeadRow,
  ShopRow,
} from "@/lib/types/database"

const DAY_MS = 24 * 60 * 60 * 1000
const OVERFETCH = 4
const MAX_CANDIDATES = 500

export type AudienceTarget = {
  customerId: string | null
  leadId: string | null
  name: string | null
  phone: string | null
  email: string | null
  vehicle: string | null
  service: string | null
}

export type AudienceStats = {
  candidates: number
  skipped_no_contact: number
  skipped_active: number
  skipped_recent_inbound: number
  skipped_cooldown: number
  skipped_opted_out: number
  /** Do-not-contact blocks + (recovered segment) TCPA channel-ineligibility. */
  skipped_ineligible: number
  /** No recorded yes to offers at that number or address, or they unsubscribed. */
  skipped_no_permission: number
}

/** Win-back gate fields carried alongside a customer candidate. */
type WinbackFields = {
  last_transaction_at: string | null
  sms_opted_out_at: string | null
  do_not_contact: boolean
}

export type AudienceResult = {
  targets: AudienceTarget[]
  stats: AudienceStats
  /** Set when the plan's entity/channel combo isn't runnable. */
  blocked?: string
}

/** Destinations with a current yes to offers, and whose yes it is. Null when it can't be read. */
async function offerDestinations(
  supabase: SupabaseClient,
  shopId: string,
  channel: FreeformChannel,
  targets: readonly { phone: string | null; email: string | null }[]
): Promise<Map<string, Set<string>> | null> {
  const wanted = [...new Set(targets.map((t) => normalizeDestination(channel, (channel === "sms" ? t.phone : t.email) ?? "")).filter((d): d is string => Boolean(d)))]
  const out = new Map<string, Set<string>>()
  for (let i = 0; i < wanted.length; i += 100) {
    const page = wanted.slice(i, i + 100)
    const [yes, stops] = await Promise.all([
      supabase.from("customer_channel_permissions").select("customer_id, destination").eq("shop_id", shopId).eq("channel", channel).in("destination", page).not("marketing_consent_at", "is", null).is("suppressed_at", null),
      channel === "email" ? supabase.from("marketing_email_stops").select("destination").eq("shop_id", shopId).in("destination", page) : Promise.resolve({ data: [], error: null }),
    ])
    if (yes.error || stops.error) return null
    const stopped = new Set(((stops.data as { destination: string }[] | null) ?? []).map((s) => s.destination))
    for (const row of (yes.data as { customer_id: string; destination: string }[] | null) ?? []) {
      if (!stopped.has(row.destination)) out.set(row.destination, (out.get(row.destination) ?? new Set()).add(row.customer_id))
    }
  }
  return out
}

function iso(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * DAY_MS).toISOString()
}

/** Longest raw message considered a bare keyword; anything longer is prose. */
const KEYWORD_MAX_RAW_LENGTH = 40

/** A short message reduced to its keyword form ("\" End. \"" -> "END"), or null for prose. */
function wholeMessageKeyword(content: string): string | null {
  if (typeof content !== "string" || content.length > KEYWORD_MAX_RAW_LENGTH) {
    return null
  }
  return content
    .normalize("NFKC")
    .replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, "")
    .replace(/\s+/g, " ")
    .toUpperCase()
}

/**
 * Twilio's standard opt-out keywords, matched as the entire message. END and
 * REVOKE are also everyday words ("end of day"), so they count only here.
 */
const WHOLE_MESSAGE_OPT_OUT: ReadonlySet<string> = new Set([
  "STOP",
  "STOPALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
  "REVOKE",
  "OPTOUT",
  "ARRET",
  "ARRETE",
  "ARRETT",
])

/**
 * Permissive on purpose (fail-safe). Compatibility forms and invisible format
 * characters are folded first, so "ＳＴＯＰ" or a pasted zero-width space cannot
 * hide an opt-out. Opt-IN detection must never use this folding.
 */
export function looksOptedOut(content: string): boolean {
  if (typeof content !== "string") return false
  const text = content.normalize("NFKC").replace(/\p{Cf}/gu, "")
  if (
    /\b(stop|stopall|unsubscribe|cancel|opt[\s\p{Pd}]*out|remove\s?me|quit)\b/iu.test(
      text
    )
  ) {
    return true
  }
  const keyword = wholeMessageKeyword(text)
  return keyword !== null && WHOLE_MESSAGE_OPT_OUT.has(keyword)
}

/**
 * Explicit SMS opt-in keywords (the STOP→START counterpart). Matched against the
 * WHOLE normalized message, never inside a sentence. "YES" is deliberately NOT
 * here: it is a routine appointment-confirm reply and must not lift STOP or
 * stamp marketing consent (consent-preserving choice; see AI_WORK_LOG).
 */
const OPT_IN_KEYWORDS: ReadonlySet<string> = new Set([
  "START",
  "UNSTOP",
  "SUBSCRIBE",
  "OPT IN",
  "OPTIN",
])

/**
 * True only when the entire message is one opt-in keyword, tolerating bounded
 * surrounding whitespace/punctuation ("start", " Start! ", "\"UNSTOP\".").
 * Prose such as "when can you start on my car?" is NOT consent. Opt-out
 * detection (looksOptedOut) stays permissive and always wins in the webhook.
 */
export function looksOptedIn(content: string): boolean {
  const keyword = wholeMessageKeyword(content)
  return keyword !== null && OPT_IN_KEYWORDS.has(keyword)
}

/** Strip characters that would break a PostgREST ilike / or() filter. */
function safeKeyword(kw: string): string {
  return kw.replace(/[%,()]/g, "").trim()
}

function customerIdsOf(targets: AudienceTarget[]): string[] {
  return targets
    .map((t) => t.customerId)
    .filter((id): id is string => Boolean(id))
}

/**
 * Resolves a FreeformPlan to the final, guardrail-filtered list of recipients
 * (capped at plan.max_recipients). Pure read — never writes or sends.
 */
export async function resolveFreeformAudience(
  supabase: SupabaseClient,
  shop: ShopRow,
  plan: FreeformPlan,
  /** False only for the governed missed-lead playbook, whose locked behavior is to draft first. Sending still requires the yes. */
  options: { offersOnly?: boolean } = {}
): Promise<AudienceResult> {
  const stats: AudienceStats = {
    candidates: 0,
    skipped_no_contact: 0,
    skipped_active: 0,
    skipped_recent_inbound: 0,
    skipped_cooldown: 0,
    skipped_opted_out: 0,
    skipped_ineligible: 0,
    skipped_no_permission: 0,
  }
  const cap = Math.min(Math.max(plan.max_recipients || 50, 1), 200)
  const f = plan.filters ?? {}
  const fetchLimit = Math.min(cap * OVERFETCH, MAX_CANDIDATES)
  // Win-back gate fields per customer (filled in the customers branch).
  const winbackById = new Map<string, WinbackFields>()

  // Structured vehicle filters resolve against the vehicles table (C1):
  // matching customer ids constrain the leads/customers query below.
  // PRE-MIGRATION FALLBACK: when the C1 migration isn't applied yet the
  // vehicles table doesn't exist — fall back to the deprecated flat columns
  // (kept current by write-through; see lib/vehicles.ts). Remove the
  // fallback with the column-drop migration.
  const vehicleFilter = {
    make: f.vehicle_make,
    model: f.vehicle_model,
    year_min: f.vehicle_year_min,
    year_max: f.vehicle_year_max,
  }
  let vehicleCustomerIds: Set<string> | null = null
  let vehicleFlatFallback = false
  if (hasVehicleFilter(vehicleFilter)) {
    try {
      vehicleCustomerIds = await customerIdsWithVehicle(
        supabase,
        shop.id,
        vehicleFilter
      )
    } catch (err) {
      console.warn(
        "[agent-audience] vehicles table unavailable (pre-C1?) — falling back to flat columns:",
        err
      )
      vehicleFlatFallback = true
    }
  }
  const applyFlatVehicleFilters = <
    Q extends {
      ilike: (c: string, v: string) => Q
      gte: (c: string, v: number) => Q
      lte: (c: string, v: number) => Q
    },
  >(
    q: Q
  ): Q => {
    if (f.vehicle_make) q = q.ilike("vehicle_make", f.vehicle_make)
    if (f.vehicle_model) q = q.ilike("vehicle_model", `%${f.vehicle_model}%`)
    if (f.vehicle_year_min != null) q = q.gte("vehicle_year", f.vehicle_year_min)
    if (f.vehicle_year_max != null) q = q.lte("vehicle_year", f.vehicle_year_max)
    return q
  }

  // Leads carry a phone, not an email — email outreach must target customers.
  if (plan.channel === "email" && plan.entity === "leads") {
    return {
      targets: [],
      stats,
      blocked: "Email outreach needs customers — leads have no email on file.",
    }
  }

  let targets: AudienceTarget[] = []

  if (plan.entity === "leads") {
    let q = supabase.from("leads").select("*").eq("shop_id", shop.id)
    if (f.lead_status) q = q.eq("status", f.lead_status)
    if (f.min_age_days != null) q = q.lte("created_at", iso(f.min_age_days))
    if (f.max_age_days != null) q = q.gte("created_at", iso(f.max_age_days))
    if (f.keyword) {
      const kw = safeKeyword(f.keyword)
      if (kw)
        q = q.or(
          `car_info.ilike.%${kw}%,pin_notes.ilike.%${kw}%,customer_name.ilike.%${kw}%`
        )
    }
    if (vehicleCustomerIds) q = q.in("customer_id", [...vehicleCustomerIds])
    if (vehicleFlatFallback) q = applyFlatVehicleFilters(q)
    q = q.order("created_at", { ascending: false }).limit(fetchLimit)
    const { data, error } = await q
    if (error) throw new Error(`audience (leads) query failed: ${error.message}`)
    targets = ((data as LeadRow[] | null) ?? []).map((l) => ({
      customerId: l.customer_id,
      leadId: l.id,
      name: l.customer_name,
      phone: l.phone,
      email: null,
      vehicle: l.car_info,
      service: l.pin_notes,
    }))
  } else {
    let q = supabase
      .from("customers")
      .select(
        // vehicle_* read here only as the pre-migration display backup —
        // write-through keeps them current (lib/vehicles.ts).
        "id, name, phone, email, vehicle_make, vehicle_model, vehicle_year, last_visit_at, last_transaction_at, sms_opted_out_at, do_not_contact, source"
      )
      .eq("shop_id", shop.id)
    // The recovered_customers segment: only customers brought in by an import.
    if (f.recovered_only) q = q.eq("source", "import")
    if (f.keyword) {
      const kw = safeKeyword(f.keyword)
      if (kw) q = q.ilike("name", `%${kw}%`)
    }
    if (vehicleCustomerIds) q = q.in("id", [...vehicleCustomerIds])
    if (vehicleFlatFallback) q = applyFlatVehicleFilters(q)
    if (f.not_visited_in_days != null) {
      // No booked visit in the window — or never visited (null).
      q = q.or(`last_visit_at.is.null,last_visit_at.lte.${iso(f.not_visited_in_days)}`)
    }
    q = q.order("updated_at", { ascending: false }).limit(fetchLimit)
    const { data, error } = await q
    if (error)
      throw new Error(`audience (customers) query failed: ${error.message}`)
    const rows =
      (data as
        | Pick<
            CustomerRow,
            | "id"
            | "name"
            | "phone"
            | "email"
            | "vehicle_make"
            | "vehicle_model"
            | "vehicle_year"
            | "last_transaction_at"
            | "sms_opted_out_at"
            | "do_not_contact"
          >[]
        | null) ?? []
    for (const c of rows) {
      winbackById.set(c.id, {
        last_transaction_at: c.last_transaction_at,
        sms_opted_out_at: c.sms_opted_out_at,
        do_not_contact: c.do_not_contact,
      })
    }
    // Primary vehicle per candidate for the drafters' "your Tesla" grounding.
    const vehicles = await vehiclesByCustomerIds(
      supabase,
      shop.id,
      rows.map((c) => c.id)
    )
    targets = rows.map((c) => ({
      customerId: c.id,
      leadId: null,
      name: c.name,
      phone: c.phone,
      email: c.email,
      vehicle:
        describeVehicle(vehicles.get(c.id)?.[0]) ??
        ([c.vehicle_year, c.vehicle_make, c.vehicle_model]
          .filter(Boolean)
          .join(" ") ||
          null),
      service: null,
    }))
  }

  stats.candidates = targets.length

  // Contact requirement for the channel.
  targets = targets.filter((t) => {
    const ok =
      plan.channel === "sms" ? Boolean(t.phone?.trim()) : Boolean(t.email?.trim())
    if (!ok) stats.skipped_no_contact += 1
    return ok
  })

  // inactive_days (customers only): exclude anyone active inside the window.
  if (plan.entity === "customers" && f.inactive_days != null) {
    const ids = customerIdsOf(targets)
    if (ids.length) {
      const { data } = await supabase
        .from("interactions")
        .select("customer_id")
        .eq("shop_id", shop.id)
        .in("customer_id", ids)
        .gt("occurred_at", iso(f.inactive_days))
      const active = new Set(
        ((data as { customer_id: string | null }[] | null) ?? [])
          .map((r) => r.customer_id)
          .filter((x): x is string => Boolean(x))
      )
      targets = targets.filter((t) => {
        const hit = t.customerId != null && active.has(t.customerId)
        if (hit) stats.skipped_active += 1
        return !hit
      })
    }
  }

  // no_inbound_within_days: skip targets who reached out to us recently.
  if (f.no_inbound_within_days != null) {
    const ids = customerIdsOf(targets)
    if (ids.length) {
      const { data } = await supabase
        .from("interactions")
        .select("customer_id")
        .eq("shop_id", shop.id)
        .eq("role", "customer")
        .in("customer_id", ids)
        .gt("occurred_at", iso(f.no_inbound_within_days))
      const recent = new Set(
        ((data as { customer_id: string | null }[] | null) ?? [])
          .map((r) => r.customer_id)
          .filter((x): x is string => Boolean(x))
      )
      targets = targets.filter((t) => {
        const hit = t.customerId != null && recent.has(t.customerId)
        if (hit) stats.skipped_recent_inbound += 1
        return !hit
      })
    }
  }

  // Cooldown: skip anyone we already messaged on this channel recently.
  {
    const ids = customerIdsOf(targets)
    if (ids.length) {
      const { data } = await supabase
        .from("interactions")
        .select("customer_id")
        .eq("shop_id", shop.id)
        .eq("role", "gradia")
        .eq("channel", plan.channel)
        .in("customer_id", ids)
        .gt("occurred_at", iso(plan.cooldown_days))
      const cooled = new Set(
        ((data as { customer_id: string | null }[] | null) ?? [])
          .map((r) => r.customer_id)
          .filter((x): x is string => Boolean(x))
      )
      targets = targets.filter((t) => {
        const hit = t.customerId != null && cooled.has(t.customerId)
        if (hit) stats.skipped_cooldown += 1
        return !hit
      })
    }
  }

  // Opt-out: skip anyone who ever texted STOP / unsubscribe.
  {
    const ids = customerIdsOf(targets)
    if (ids.length) {
      const { data } = await supabase
        .from("interactions")
        .select("customer_id, content")
        .eq("shop_id", shop.id)
        .eq("role", "customer")
        .in("customer_id", ids)
      const optedOut = new Set<string>()
      for (const r of (data as
        | { customer_id: string | null; content: string }[]
        | null) ?? []) {
        if (r.customer_id && looksOptedOut(r.content)) optedOut.add(r.customer_id)
      }
      targets = targets.filter((t) => {
        const hit = t.customerId != null && optedOut.has(t.customerId)
        if (hit) stats.skipped_opted_out += 1
        return !hit
      })
    }
  }

  // TCPA / do-not-contact gate (GRADIA_CUSTOMER_RECOVERY_SPEC §3.2). The
  // manual do_not_contact flag is a hard block on EVERY customer outreach. The
  // recovered_customers segment additionally enforces the channel gate: SMS
  // only inside the 18-month established-business-relationship window; everyone
  // else falls to email. This lives in code, never a prompt.
  if (plan.entity === "customers") {
    const now = Date.now()
    targets = targets.filter((t) => {
      if (!t.customerId) return true
      const wb = winbackById.get(t.customerId)
      if (!wb) return true
      if (wb.do_not_contact) {
        stats.skipped_ineligible += 1
        return false
      }
      if (!f.recovered_only) return true
      const channel = winbackChannel(
        {
          phone: t.phone,
          email: t.email,
          last_transaction_at: wb.last_transaction_at,
          sms_opted_out_at: wb.sms_opted_out_at,
          do_not_contact: wb.do_not_contact,
        },
        now
      )
      const eligible =
        plan.channel === "sms" ? channel === "sms" : channel !== "none"
      if (!eligible) {
        stats.skipped_ineligible += 1
        return false
      }
      return true
    })
  }

  if (options.offersOnly === false) return { targets: targets.slice(0, cap), stats }
  // Offers go only to people who said yes at that exact number or address. Sending checks this again;
  // checking here means the count is real and nobody approves a message that is sure to be refused.
  const allowed = await offerDestinations(supabase, shop.id, plan.channel, targets)
  if (!allowed) return { targets: [], stats, blocked: "Couldn't check who said yes to offers, so nothing was prepared. Try again." }
  targets = targets.filter((t) => {
    const to = normalizeDestination(plan.channel, (plan.channel === "sms" ? t.phone : t.email) ?? "")
    const owners = to ? allowed.get(to) : undefined
    const ok = owners !== undefined && (t.customerId === null || owners.has(t.customerId))
    if (!ok) stats.skipped_no_permission += 1
    return ok
  })

  return { targets: targets.slice(0, cap), stats }
}

export type FreeformPreviewSample = {
  name: string | null
  to: string
  channel: FreeformChannel
  subject?: string
  message: string
}

export type FreeformPreview = {
  /** Total recipients that match right now (post-guardrails). */
  count: number
  stats: AudienceStats
  samples: FreeformPreviewSample[]
  /** Set when the plan isn't runnable (e.g. email on leads). */
  blocked?: string
}

/**
 * Dry-run: resolve the audience and draft a few real sample messages WITHOUT
 * staging anything. Powers the builder's "Preview audience" step so the
 * operator sees exactly who this reaches and how it reads before enabling.
 */
export async function previewFreeformPlan(
  supabase: SupabaseClient,
  shop: ShopRow,
  plan: FreeformPlan,
  sampleCount = 3
): Promise<FreeformPreview> {
  const audience = await resolveFreeformAudience(supabase, shop, plan)
  if (audience.blocked) {
    return {
      count: 0,
      stats: audience.stats,
      samples: [],
      blocked: audience.blocked,
    }
  }

  const grounding = await buildDrafterGrounding(supabase, shop.id)
  const samples: FreeformPreviewSample[] = []
  for (const t of audience.targets.slice(0, sampleCount)) {
    if (plan.channel === "sms") {
      if (!t.phone) continue
      const body = await draftCustomSmsForCustomer({
        shopName: shop.name,
        customerName: t.name ?? "there",
        vehicle: t.vehicle,
        service: t.service,
        intent: plan.message_intent,
        knowledge: grounding,
      }).catch(() => null)
      if (body)
        samples.push({ name: t.name, to: t.phone, channel: "sms", message: body })
    } else {
      if (!t.email) continue
      const draft = await draftCustomEmailForCustomer({
        shopName: shop.name,
        customerName: t.name ?? "there",
        service: t.service,
        when: null,
        intent: plan.message_intent,
        knowledge: grounding,
      }).catch(() => null)
      if (draft)
        samples.push({
          name: t.name,
          to: t.email,
          channel: "email",
          subject: draft.subject,
          message: draft.body,
        })
    }
  }

  return { count: audience.targets.length, stats: audience.stats, samples }
}
