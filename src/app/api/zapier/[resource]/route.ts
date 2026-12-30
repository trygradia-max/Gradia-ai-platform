import type { SupabaseClient } from "@supabase/supabase-js"

import { alertOwnersAfterResponse } from "@/lib/lead-alerts"
import { FormBodyTooLarge, readPublicFormBody } from "@/lib/public-form-intake"
import { checkRateLimit } from "@/lib/rate-limit"
import { runAfterResponse } from "@/lib/runs"
import { STRINGS } from "@/lib/strings"
import { createServiceClient } from "@/lib/supabase/service"
import { shopForKey, type ZapierShop } from "@/lib/zapier/connect"
import { addCustomer, addLead, newestBookings, newestLeads, saveJob, type Saved } from "@/lib/zapier/records"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * What Gradia's Zapier app calls. The key alone decides the shop: no shop id is read from the address or the body.
 * Zapier shows `message` to the owner, so every refusal is a plain sentence.
 */
type Context = { params: Promise<{ resource: string }> }
const E = STRINGS.zapier.errors
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } })

const READS: Record<string, (db: SupabaseClient, shop: ZapierShop) => Promise<unknown>> = {
  me: async (_db, shop) => ({ id: shop.id, shop: shop.name }),
  leads: newestLeads,
  bookings: newestBookings,
}
const WRITES: Record<string, (db: SupabaseClient, shop: ZapierShop, body: unknown) => Promise<Saved>> = { leads: addLead, customers: addCustomer, jobs: saveJob }

async function handle(request: Request, context: Context, work: (db: SupabaseClient, shop: ZapierShop, resource: string) => Promise<Response>): Promise<Response> {
  const { resource } = await context.params
  if (!Object.hasOwn(request.method === "GET" ? READS : WRITES, resource)) return reply({ message: E.unknown }, 404)
  try {
    const db = createServiceClient()
    const shop = await shopForKey(db, request.headers.get("authorization"))
    if (!shop) return reply({ message: E.signIn }, 401)
    const limits = [await checkRateLimit(shop.id, "zapier")]
    if (request.method === "POST" && resource === "leads") limits.push(await checkRateLimit(shop.id, "zapier_leads"))
    const over = limits.find((l) => !l.allowed)
    if (over) return reply({ message: E.tooMany }, 429, { "Retry-After": String(over.resetInSeconds) })
    return await work(db, shop, resource)
  } catch (err) {
    console.error(`[zapier] ${resource} failed:`, err instanceof Error ? err.message : "unknown")
    return reply({ message: E.unavailable }, 503)
  }
}

export const GET = (request: Request, context: Context) => handle(request, context, async (db, shop, resource) => reply(await READS[resource](db, shop)))

export const POST = (request: Request, context: Context) =>
  handle(request, context, async (db, shop, resource) => {
    let body: unknown
    try {
      body = await readPublicFormBody(request)
    } catch (err) {
      return reply({ message: E.unreadable }, err instanceof FormBodyTooLarge ? 413 : 400)
    }
    const saved = await WRITES[resource](db, shop, body)
    if (!saved.ok) return reply({ message: saved.message }, saved.status)
    await db.rpc("touch_app_connection", { p_connection: shop.connectionId })
    if (resource === "leads" && saved.status === "added") {
      alertOwnersAfterResponse(db)
      runAfterResponse(db, shop.id)
    }
    return reply({ id: saved.id, status: saved.status })
  })
