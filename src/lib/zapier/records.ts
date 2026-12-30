import { z } from "zod"

import type { SupabaseClient } from "@supabase/supabase-js"

import { findOrCreateCustomer, normalizeEmail, normalizePhone } from "@/lib/customers"
import { armMaintenanceForJob } from "@/lib/jobs"
import { recordLeadIntake } from "@/lib/lead-intake"
import { isUniqueViolation } from "@/lib/provider-events"
import { parseShopTime, resolveTimeZone } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import type { JobStatus } from "@/lib/types/database"
import { parseVehicle } from "@/lib/vehicle"
import { upsertCustomerVehicle } from "@/lib/vehicles"
import { digest, type ZapierShop } from "@/lib/zapier/connect"

/**
 * What a shop's other software may tell Gradia: a new lead, a customer, a job. Everything lands in the shop the key
 * belongs to. None of it is consent to market to anyone, and a job from outside never makes Gradia message a customer.
 */

const E = STRINGS.zapier.errors
export type Saved = { ok: true; id: string; status: "added" | "updated" | "already_here" } | { ok: false; status: 400 | 409; message: string }
const no = (message: string, status: 400 | 409 = 400): Saved => ({ ok: false, status, message })

/** Zapier sends blanks for empty fields and numbers for some text ones. */
const text = (max: number) => z.preprocess((v) => {
  const s = typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : v
  return s === "" || s === null ? undefined : typeof s === "string" ? s.slice(0, max) : s
}, z.string().optional())
/** An id is matched, never cut: two long ids must not become one. */
const id = z.preprocess((v) => (typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() || undefined : v ?? undefined), z.string().max(200).optional())

const person = { name: text(200), phone: text(40), email: text(200), vehicle: text(200), source: text(60) }
export const leadSchema = z.object({ ...person, external_id: id, service: text(200), message: text(3500) })
export const customerSchema = z.object({ ...person, last_visit: text(60) })
export const jobSchema = z.object({ ...person, external_id: id, service: text(200), starts_at: text(60), ends_at: text(60), status: text(60), price: text(40) })

/** (503) 555-0142 is how shops write it. Same rule as `intake_contact_phone` in the database: US and Canada only. */
export function sentPhone(raw: string | undefined): string | null {
  const digits = (raw ?? "").replace(/\D/g, "")
  const local = /^[\d ().-]+$/.test(raw ?? "") && /^1?[2-9]\d{2}[2-9]\d{6}$/.test(digits)
  return local ? `+1${digits.slice(-10)}` : normalizePhone(raw)
}

/** The parts of a phone and email Gradia can really use. A bad one is dropped when the other works. */
function contact(input: { phone?: string; email?: string }) {
  return { phone: sentPhone(input.phone), email: normalizeEmail(input.email) }
}

/** "Someone just asked this shop for work." Worked exactly like a lead from the shop's own website form. */
export async function addLead(db: SupabaseClient, shop: ZapierShop, body: unknown, now: Date = new Date()): Promise<Saved> {
  const parsed = leadSchema.safeParse(body)
  if (!parsed.success) return no(E.unreadable)
  const lead = parsed.data
  const { phone, email } = contact(lead)
  if (!phone && !email) return no(E.contact)
  // Zapier retries. The same lead must not become two, with or without the other tool's own id.
  const key = lead.external_id ? digest(`${lead.source ?? ""}|${lead.external_id}`) : digest(JSON.stringify([lead, now.toISOString().slice(0, 10)]))
  const message = [lead.message, lead.source ? STRINGS.zapier.cameFrom(lead.source) : null].filter(Boolean).join("\n")
  const result = await recordLeadIntake(db, {
    shopId: shop.id, channel: "website_form", provider: "public_website_form", providerEventId: `zapier:${shop.id}:${key}`, receivedAt: now.toISOString(),
    payload: {
      ...(lead.name ? { display_name: lead.name } : {}), ...(phone ? { phone } : {}), ...(email ? { email } : {}),
      ...(lead.vehicle ? { vehicle_text: lead.vehicle } : {}), ...(lead.service ? { service_text: lead.service } : {}), ...(message ? { message } : {}),
    },
  })
  return { ok: true, id: result.workflowId, status: result.status === "recorded" ? "added" : "already_here" }
}

export async function addCustomer(db: SupabaseClient, shop: ZapierShop, body: unknown, now: Date = new Date()): Promise<Saved> {
  const parsed = customerSchema.safeParse(body)
  if (!parsed.success) return no(E.unreadable)
  const input = parsed.data
  const ids = contact(input)
  if (!ids.phone && !ids.email) return no(E.contact)
  const found = await findOrCreateCustomer(db, shop.id, { ...ids, name: input.name })
  // Two people on file share these details. Guessing would merge them.
  if (!found.ok) return no(E.twoPeople, 409)
  if (input.vehicle) await upsertCustomerVehicle(db, shop.id, found.customer.id, parseVehicle(input.vehicle))
  const visit = input.last_visit ? visitTime(input.last_visit, zoneOf(shop)) : null
  if (visit && visit.getTime() <= now.getTime()) await rememberVisit(db, shop.id, found.customer.id, visit)
  return { ok: true, id: found.customer.id, status: found.created ? "added" : "updated" }
}

const zoneOf = (shop: ZapierShop) => resolveTimeZone(shop.timezone).zone
const visitTime = (value: string, zone: string) => parseShopTime(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00` : value, zone)

/** Only ever moves forward, so an old job arriving late can't hide a newer visit. */
async function rememberVisit(db: SupabaseClient, shopId: string, customerId: string, at: Date): Promise<void> {
  const iso = at.toISOString()
  const { error } = await db.from("customers").update({ last_service_at: iso }).eq("shop_id", shopId).eq("id", customerId).or(`last_service_at.is.null,last_service_at.lt.${iso}`)
  if (error) console.error("[zapier] last visit not saved:", error.code)
}

/** The other tool's own word for where a job is. Anything unfamiliar means it is still on the books. */
export function jobState(status: string | undefined): JobStatus | "canceled" {
  const word = (status ?? "").toLowerCase()
  if (/cancel|delet|no.?show|void|declin/.test(word)) return "canceled"
  if (/\b(not|un|in)[ -]?(complete|finished|paid|done)|incomplete|unfinished|unpaid/.test(word)) return "booked"
  return /complet|finish|\bdone\b|\bpaid\b|closed|invoiced/.test(word) ? "completed" : "booked"
}

export function priceCents(value: string | undefined): number | null {
  const clean = (value ?? "").replace(/[$,\s]/g, "")
  return /^\d{1,7}(\.\d{1,2})?$/.test(clean) ? Math.round(Number(clean) * 100) : null
}

const MINUTE = 60_000
const LONGEST_MINUTES = 30 * 24 * 60

export async function saveJob(db: SupabaseClient, shop: ZapierShop, body: unknown, now: Date = new Date()): Promise<Saved> {
  const parsed = jobSchema.safeParse(body)
  if (!parsed.success) return no(E.unreadable)
  const job = parsed.data
  if (!job.external_id) return no(E.jobId)
  const source = job.source ?? "Zapier"
  const same = () => db.from("appointments").select("id, customer_id").eq("shop_id", shop.id).eq("external_source", source).eq("external_id", job.external_id!).maybeSingle()
  const existing = await same()
  if (existing.error) throw new Error("Job could not be read")
  const known = existing.data as { id: string; customer_id: string | null } | null

  const state = jobState(job.status)
  if (state === "canceled") {
    if (known) {
      const { error } = await db.from("appointments").delete().eq("shop_id", shop.id).eq("id", known.id)
      if (error) throw new Error("Job could not be removed")
    }
    return { ok: true, id: known?.id ?? job.external_id, status: known ? "updated" : "already_here" }
  }

  const zone = zoneOf(shop)
  const start = job.starts_at ? parseShopTime(job.starts_at, zone) : null
  if (!start) return no(E.startTime)
  const end = job.ends_at ? parseShopTime(job.ends_at, zone) : null
  const minutes = end ? Math.round((end.getTime() - start.getTime()) / MINUTE) : 0
  const timed = end && minutes > 0 && minutes <= LONGEST_MINUTES

  const ids = contact(job)
  const found = ids.phone || ids.email ? await findOrCreateCustomer(db, shop.id, { ...ids, name: job.name }) : null
  // The time is taken either way, so a job nobody can be matched to is still saved, with the name on it.
  const customerId = found?.ok ? found.customer.id : null
  const vehicleId = customerId && job.vehicle ? await upsertCustomerVehicle(db, shop.id, customerId, parseVehicle(job.vehicle)) : null
  const label = [job.service, customerId ? null : job.name].filter(Boolean).join(" · ") || null
  const cents = priceCents(job.price)
  const serviceIds = job.service ? await matchService(db, shop.id, job.service) : []

  const row = {
    scheduled_at: start.toISOString(), timezone: zone, status: state,
    ...(timed ? { ends_at: end.toISOString(), duration_minutes: minutes } : {}),
    ...(label ? { service_name: label.slice(0, 200) } : {}),
    ...(customerId ? { customer_id: customerId } : {}), ...(vehicleId ? { vehicle_id: vehicleId } : {}),
    ...(cents === null ? {} : { quoted_amount_cents: cents }), ...(serviceIds.length ? { service_ids: serviceIds } : {}),
  }
  const update = (jobId: string) => db.from("appointments").update({ ...row, updated_at: now.toISOString() }).eq("shop_id", shop.id).eq("id", jobId)

  let jobId = known?.id ?? null
  if (jobId) {
    const { error } = await update(jobId)
    if (error) throw new Error("Job could not be saved")
  } else {
    const created = await db.from("appointments").insert({ ...row, shop_id: shop.id, external_source: source, external_id: job.external_id, internal_note: STRINGS.zapier.cameFrom(source) }).select("id").single()
    if (created.error && !isUniqueViolation(created.error)) throw new Error("Job could not be saved")
    // Two deliveries at once: the other one made the row, so this one updates it.
    jobId = created.error ? ((await same()).data as { id: string } | null)?.id ?? null : (created.data as { id: string }).id
    if (!jobId || (created.error && (await update(jobId)).error)) throw new Error("Job could not be saved")
  }

  if (state === "completed" && start.getTime() <= now.getTime()) {
    const who = customerId ?? known?.customer_id
    if (who) await rememberVisit(db, shop.id, who, start)
    await armMaintenanceForJob(db, shop.id, jobId, start)
  }
  return { ok: true, id: jobId, status: known ? "updated" : "added" }
}

/** The shop's own service with exactly this name, so its next visit can be worked out. Never a guess. */
async function matchService(db: SupabaseClient, shopId: string, name: string): Promise<string[]> {
  const { data } = await db.from("services").select("id, name").eq("shop_id", shopId).eq("active", true).limit(500)
  const wanted = name.trim().toLowerCase()
  const hits = ((data as { id: string; name: string }[] | null) ?? []).filter((s) => s.name.trim().toLowerCase() === wanted)
  return hits.length === 1 ? [hits[0].id] : []
}

const NEWEST = 50

/** New leads for the other tool, newest first. A lead that came from Zapier is left out, or it would go round forever. */
export async function newestLeads(db: SupabaseClient, shop: ZapierShop) {
  const { data, error } = await db.from("leads").select("id, customer_name, phone, car_info, pin_notes, source, created_at, customers(email)").eq("shop_id", shop.id).order("created_at", { ascending: false }).limit(NEWEST)
  if (error) throw new Error("Leads could not be read")
  type Lead = { id: string; customer_name: string | null; phone: string | null; car_info: string | null; pin_notes: string | null; source: string | null; created_at: string; customers: { email: string | null } | null }
  const leads = (data as unknown as Lead[] | null) ?? []
  if (leads.length === 0) return []
  const links = await db.from("lead_workflows").select("lead_id, lead_intake_envelopes!inner(provider_event_id)").eq("shop_id", shop.id).in("lead_id", leads.map((l) => l.id)).like("lead_intake_envelopes.provider_event_id", `zapier:${shop.id}:%`)
  if (links.error) throw new Error("Lead sources could not be read")
  const fromZapier = new Set(((links.data as unknown as { lead_id: string }[] | null) ?? []).map((l) => l.lead_id))
  return leads.filter((l) => !fromZapier.has(l.id)).map((l) => ({
    id: l.id, name: l.customer_name, phone: l.phone || null, email: l.customers?.email ?? null, vehicle: l.car_info, notes: l.pin_notes, source: l.source, created_at: l.created_at,
  }))
}

/** Jobs booked in Gradia, newest first, never the ones another tool told Gradia about. */
export async function newestBookings(db: SupabaseClient, shop: ZapierShop) {
  const { data, error } = await db.from("appointments").select("id, scheduled_at, ends_at, duration_minutes, service_name, quoted_amount_cents, created_at, customers(name, phone, email)")
    .eq("shop_id", shop.id).is("external_id", null).not("customer_id", "is", null).order("created_at", { ascending: false }).limit(NEWEST)
  if (error) throw new Error("Bookings could not be read")
  type Booking = { id: string; scheduled_at: string; ends_at: string | null; duration_minutes: number | null; service_name: string | null; quoted_amount_cents: number | null; created_at: string; customers: { name: string | null; phone: string | null; email: string | null } | null }
  return ((data as unknown as Booking[] | null) ?? []).map((b) => ({
    id: b.id, service: b.service_name, starts_at: b.scheduled_at,
    ends_at: b.ends_at ?? (b.duration_minutes ? new Date(Date.parse(b.scheduled_at) + b.duration_minutes * MINUTE).toISOString() : null),
    price: b.quoted_amount_cents === null ? null : (b.quoted_amount_cents / 100).toFixed(2),
    name: b.customers?.name ?? null, phone: b.customers?.phone ?? null, email: b.customers?.email ?? null, created_at: b.created_at,
  }))
}
