import "server-only"

import { unstable_rethrow } from "next/navigation"

import { normalizePhone } from "@/lib/customers"
import { readQuoteProposal } from "@/lib/proposal-view"
import { buildQuoteLineItem, computeQuoteTotals, matchMenuServices } from "@/lib/quotes"
import { SIZE_CLASS_LABELS } from "@/lib/service-menu"
import { resolveTimeZone } from "@/lib/shop-day"
import { requireShop } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"
import { parseVehicle } from "@/lib/vehicle"
import { matchCustomerVehicle, vehiclesByCustomerIds } from "@/lib/vehicles"
import type { PendingActionRow, ServiceRow } from "@/lib/types/database"

/**
 * Read-only context for proposals the owner is about to decide. Every read runs on
 * the owner's session and is bound to the active shop. A failed read leaves the fact
 * out; it never becomes a zero, a guess or an all-clear.
 */

/** The shop's own time zone for showing times, UTC when none is usable. */
export async function readShopZone(): Promise<string> {
  const shop = await requireShop()
  const db = await createClient()
  const { data } = await db.from("shops").select("timezone").eq("id", shop.id).maybeSingle()
  return resolveTimeZone((data as { timezone: string | null } | null)?.timezone).zone
}

/** "Why" lines from the decision log, for exactly these proposals. Null: not readable. */
export async function listDecisionReasons(ids: string[]): Promise<Record<string, string> | null> {
  if (ids.length === 0) return {}
  const shop = await requireShop()
  const db = await createClient()
  const { data, error } = await db
    .from("action_decisions")
    .select("pending_action_id, because")
    .eq("shop_id", shop.id)
    .in("pending_action_id", ids)
  if (error) {
    console.error("[data/proposal-context] decisions query failed:", error)
    return null
  }
  return Object.fromEntries(
    ((data as { pending_action_id: string; because: string }[] | null) ?? []).map((d) => [d.pending_action_id, d.because])
  )
}

export type QuotePreview = {
  lines: { name: string; cents: number }[]
  totalCents: number
  /** Owner-facing size label the price used, or null for the base menu price. */
  size: string | null
  unmatched: string[]
}

/**
 * What the menu would price each draft-quote proposal at right now, using the
 * executor's own matching and pricing rules. A preview, not authority: approving
 * prices the draft again. A proposal that cannot be previewed is simply absent.
 */
export async function previewQuoteProposals(
  items: Pick<PendingActionRow, "id" | "action_type" | "payload">[]
): Promise<Record<string, QuotePreview>> {
  const proposals = items
    .filter((i) => i.action_type === "create_quote")
    .map((i) => ({ id: i.id, view: readQuoteProposal(i.payload) }))
  if (proposals.length === 0) return {}
  try {
    const shop = await requireShop()
    const db = await createClient()
    const phones = [...new Set(proposals.map((p) => normalizePhone(p.view.phone)).filter((p): p is string => p !== null))]
    const [menuRes, customersRes] = await Promise.all([
      db.from("services").select("*").eq("shop_id", shop.id),
      phones.length
        ? db.from("customers").select("id, phone_canonical").eq("shop_id", shop.id).in("phone_canonical", phones)
        : Promise.resolve({ data: [], error: null }),
    ])
    if (menuRes.error || customersRes.error) {
      console.error("[data/proposal-context] quote preview read failed:", menuRes.error ?? customersRes.error)
      return {}
    }
    const menu = (menuRes.data as ServiceRow[] | null) ?? []
    const customers = (customersRes.data as { id: string; phone_canonical: string | null }[] | null) ?? []
    const vehicles = await vehiclesByCustomerIds(db, shop.id, customers.map((c) => c.id))

    const out: Record<string, QuotePreview> = {}
    for (const { id, view } of proposals) {
      const phone = normalizePhone(view.phone)
      // Same identity rule as the executor: one customer per canonical phone in this shop.
      const person = phone ? customers.find((c) => c.phone_canonical === phone) : undefined
      const vehicle = person
        ? matchCustomerVehicle(vehicles.get(person.id) ?? [], parseVehicle(view.vehicle))
        : null
      const size = vehicle?.size_class ?? null
      const { matched } = matchMenuServices(menu, view.services)
      const lineItems = matched.map((s) => buildQuoteLineItem(s, size))
      out[id] = {
        lines: lineItems.map((l, i) => ({ name: l.name ?? matched[i].name, cents: l.price_cents })),
        totalCents: computeQuoteTotals(lineItems).total_cents,
        size: size ? SIZE_CLASS_LABELS[size] : null,
        unmatched: view.services.filter((name) => matchMenuServices(menu, [name]).matched.length === 0),
      }
    }
    return out
  } catch (err) {
    unstable_rethrow(err) // auth redirects are control flow, not a failed read
    console.error("[data/proposal-context] quote preview failed:", err)
    return {}
  }
}

export type ProposalCustomer = { id: string; name: string | null }

/**
 * The one existing record a proposal is about, matched by its exact id or canonical
 * phone/email in this shop. Null when there is none, or when the match is ambiguous.
 */
export async function findProposalCustomer(
  payload: Record<string, unknown>
): Promise<{ status: "found"; customer: ProposalCustomer } | { status: "none" | "unreadable" }> {
  const shop = await requireShop()
  const db = await createClient()
  const id = typeof payload.customer_id === "string" ? payload.customer_id : null
  const phone = normalizePhone(
    typeof payload.phone === "string" ? payload.phone : typeof payload.to_phone === "string" ? payload.to_phone : null
  )
  if (!id && !phone) return { status: "none" }
  const query = db.from("customers").select("id, name").eq("shop_id", shop.id)
  const { data, error } = await (id ? query.eq("id", id) : query.eq("phone_canonical", phone as string)).limit(2)
  if (error) {
    console.error("[data/proposal-context] customer lookup failed:", error)
    return { status: "unreadable" }
  }
  const rows = (data as ProposalCustomer[] | null) ?? []
  return rows.length === 1 ? { status: "found", customer: rows[0] } : { status: "none" }
}
