import type { ShopRow } from "@/lib/types/database"
import "server-only"

import type { SupabaseClient } from "@supabase/supabase-js"

import { followUpRoute, ROUTE_SHOP_COLUMNS, type Route, type RouteShop } from "@/lib/follow-up-route"
import { ACTIVE_WITHIN_DAYS, lastServiceEvidenceMs } from "@/lib/lifecycle"

const DAY_MS = 86_400_000
const COOLDOWN_DAYS = 30
const READ_LIMIT = 1000
/** Checked one by one, most recent visit first. */
const CHECK_LIMIT = 200

export type QuietReason = "no_yes" | "stopped" | "no_contact" | "recent" | "waiting"
export type QuietCustomer = {
  id: string
  name: string | null
  lastVisit: string
  lastService: string | null
  route: Route | null
  why: QuietReason | null
}
export type WinBackShop = RouteShop & { name: string; owner_id: string; timezone: string | null; plan: ShopRow["plan"]; tier: ShopRow["tier"] }

type Row = {
  id: string; name: string | null; phone: string | null; email: string | null; do_not_contact: boolean; sms_opted_out_at: string | null
  last_service_at: string | null; last_visit_at: string | null; last_transaction_at: string | null
}

export async function loadWinBackShop(db: SupabaseClient, shopId: string): Promise<WinBackShop | null> {
  const { data, error } = await db.from("shops").select(`id, name, owner_id, timezone, plan, tier, ${ROUTE_SHOP_COLUMNS}`).eq("id", shopId).maybeSingle()
  return error ? null : (data as unknown as WinBackShop | null)
}

/**
 * Customers with no visit in six months, and whether each may be invited back. Only people who
 * said yes to offers, on a channel the shop can really use. Null when something couldn't be read.
 */
export async function loadQuietCustomers(db: SupabaseClient, shop: WinBackShop, only?: readonly string[], now: Date = new Date()): Promise<QuietCustomer[] | null> {
  let read = db
    .from("customers")
    .select("id, name, phone, email, do_not_contact, sms_opted_out_at, last_service_at, last_visit_at, last_transaction_at")
    .eq("shop_id", shop.id)
    .or("last_visit_at.not.is.null,last_service_at.not.is.null,last_transaction_at.not.is.null")
  if (only) read = read.in("id", [...only])
  const { data, error } = await read.limit(READ_LIMIT)
  if (error) return null
  const cutoff = now.getTime() - ACTIVE_WITHIN_DAYS * DAY_MS
  const quiet = ((data as Row[] | null) ?? [])
    .map((c) => ({ ...c, last: lastServiceEvidenceMs(c) }))
    .filter((c): c is Row & { last: number } => c.last !== null && c.last <= cutoff)
    .sort((a, b) => b.last - a.last)
    .slice(0, CHECK_LIMIT)
  if (quiet.length === 0) return []

  const ids = quiet.map((c) => c.id)
  const [jobs, contacted, waiting] = await Promise.all([
    db.from("appointments").select("customer_id, service_name, scheduled_at").eq("shop_id", shop.id).in("customer_id", ids).order("scheduled_at", { ascending: false }).limit(READ_LIMIT),
    db.from("interactions").select("customer_id").eq("shop_id", shop.id).in("customer_id", ids).eq("role", "gradia").gte("occurred_at", new Date(now.getTime() - COOLDOWN_DAYS * DAY_MS).toISOString()).limit(READ_LIMIT),
    db.from("pending_actions").select("customer_id:payload->>customer_id").eq("shop_id", shop.id).in("action_type", ["send_sms", "send_email"]).in("status", ["pending", "edit_requested"]).limit(READ_LIMIT),
  ])
  if (jobs.error || contacted.error || waiting.error) return null
  const jobRows = (jobs.data as { customer_id: string; service_name: string | null; scheduled_at: string }[] | null) ?? []
  const upcoming = new Set(jobRows.filter((j) => Date.parse(j.scheduled_at) > now.getTime()).map((j) => j.customer_id))
  const idsOf = (rows: unknown) => new Set(((rows as { customer_id: string | null }[] | null) ?? []).map((r) => r.customer_id))
  const recent = idsOf(contacted.data)
  const held = idsOf(waiting.data)

  return Promise.all(
    quiet.filter((c) => !upcoming.has(c.id)).map(async (c): Promise<QuietCustomer> => {
      const base = {
        id: c.id,
        name: c.name,
        lastVisit: new Date(c.last).toISOString(),
        lastService: jobRows.find((j) => j.customer_id === c.id && j.service_name)?.service_name ?? null,
      }
      const no = (why: QuietReason) => ({ ...base, route: null, why })
      if (c.do_not_contact !== false) return no("stopped")
      if (held.has(c.id)) return no("waiting")
      if (recent.has(c.id)) return no("recent")
      const route = await followUpRoute(db, shop, c, { sms: "marketing", email: "marketing" })
      if (route) return { ...base, route, why: null }
      return no((await followUpRoute(db, shop, c, { sms: "service", email: "service" })) ? "no_yes" : c.phone || c.email ? (c.sms_opted_out_at && !c.email ? "stopped" : "no_contact") : "no_contact")
    })
  )
}
