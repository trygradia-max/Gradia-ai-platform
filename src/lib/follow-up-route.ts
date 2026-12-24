/**
 * Which channel can carry a follow-up to one person. Text first, email when the shop can't
 * text yet or this person may not be texted. Null means nothing can go out, so no card is made:
 * an owner should never approve a message that is certain to be refused.
 *
 * This only picks. Consent, STOP, do not contact and approval are checked again at sending.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

import { normalizeDestination } from "@/lib/contact-destination"
import { hasMailCredential } from "@/lib/google-access"
import { smsGateForShop } from "@/lib/telephony-provider"
import type { ShopRow } from "@/lib/types/database"

export type RouteShop = Pick<
  ShopRow,
  | "id" | "settings" | "twilio_phone_number" | "gradia_number_e164" | "a2p_status" | "a2p_verified_at" | "byo_sms_verified"
  | "aurinko_access_token_enc"
> & Partial<Pick<ShopRow, "run_mode" | "is_demo">>
export const ROUTE_SHOP_COLUMNS =
  "settings, twilio_phone_number, gradia_number_e164, a2p_status, a2p_verified_at, byo_sms_verified, aurinko_access_token_enc, run_mode, is_demo"

/** `service`: about work they asked for. `marketing`: needs their yes on that channel. */
export type RouteNeeds = { sms: "service" | "marketing" | null; email: "service" | "marketing" | null }
export type RoutePerson = { id: string; phone: string | null; email: string | null }
export type Route = { channel: "sms" | "email"; destination: string }

export function canText(shop: RouteShop): boolean {
  // A demo shop's texts are recorded, never sent, so it needs no number.
  if (shop.is_demo) return true
  return Boolean(shop.twilio_phone_number) && smsGateForShop(shop, shop.twilio_phone_number!).allowed
}

export const canEmail = (shop: Pick<RouteShop, "settings" | "aurinko_access_token_enc" | "is_demo">): boolean => shop.is_demo === true || hasMailCredential(shop)

export async function followUpRoute(db: SupabaseClient, shop: RouteShop, person: RoutePerson, needs: RouteNeeds): Promise<Route | null> {
  const phone = needs.sms && canText(shop) && person.phone ? normalizeDestination("sms", person.phone) : null
  const email = needs.email && canEmail(shop) && person.email ? normalizeDestination("email", person.email) : null
  if (!phone && !email) return null

  const [who, permissions, stop] = await Promise.all([
    db.from("customers").select("do_not_contact, sms_opted_out_at").eq("shop_id", shop.id).eq("id", person.id).maybeSingle(),
    db.from("customer_channel_permissions").select("channel, destination, marketing_consent_at, suppressed_at").eq("shop_id", shop.id).eq("customer_id", person.id),
    email ? db.from("marketing_email_stops").select("destination").eq("shop_id", shop.id).eq("destination", email).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ])
  // Unread is never permission.
  if (who.error || !who.data || permissions.error || stop.error) return null
  const customer = who.data as { do_not_contact: boolean; sms_opted_out_at: string | null }
  if (customer.do_not_contact !== false) return null
  const rows = (permissions.data as { channel: string; destination: string; marketing_consent_at: string | null; suppressed_at: string | null }[] | null) ?? []
  const allowed = (channel: "sms" | "email", destination: string, need: "service" | "marketing") => {
    const row = rows.find((r) => r.channel === channel && r.destination === destination)
    if (row?.suppressed_at) return false
    return need === "service" || Boolean(row?.marketing_consent_at)
  }
  if (phone && !customer.sms_opted_out_at && allowed("sms", phone, needs.sms!)) return { channel: "sms", destination: phone }
  if (email && !stop.data && allowed("email", email, needs.email!)) return { channel: "email", destination: email }
  return null
}
