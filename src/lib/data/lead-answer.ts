import type { SupabaseClient } from "@supabase/supabase-js"

import { loadIntakeHistory } from "@/lib/data/intake-history"
import { loadIntakePipeline } from "@/lib/data/intake-pipeline"
import { loadShopOpenTimes, type ShopForTimes } from "@/lib/data/quote-times"
import { hasMailCredential } from "@/lib/google-access"
import { buildLeadAnswer, pricedSizes, requestedService, type LeadAnswer, type LeadAnswerChannel } from "@/lib/lead-answer"
import type { QuotableService } from "@/lib/quotes"
import { smsGateForShop } from "@/lib/telephony-provider"
import type { ShopRow, VehicleSizeClass } from "@/lib/types/database"
import { parseVehicle, type ParsedVehicle } from "@/lib/vehicle"

export type LeadAnswerView = {
  shopId: string
  workflowId: string
  revision: number
  name: string | null
  phone: string | null
  email: string | null
  /** What they typed, shown to the owner as they wrote it. */
  asked: { service: string | null; vehicle: string | null; message: string | null }
  zone: string | null
  services: { id: string; name: string; sizes: VehicleSizeClass[] }[]
  serviceId: string | null
  size: VehicleSizeClass | null
  /** Null when the shop can't send to this person yet. The quote can still be prepared. */
  channel: LeadAnswerChannel | null
  /** Null until a service, and a size when it changes the price, are known. */
  answer: LeadAnswer | null
}
export type LeadAnswerContext = LeadAnswerView & { vehicle: ParsedVehicle }

type ShopFields = ShopForTimes &
  Pick<ShopRow, "name" | "twilio_phone_number" | "gradia_number_e164" | "a2p_status" | "a2p_verified_at" | "byo_sms_verified">

const SHOP_COLUMNS =
  "id, name, timezone, settings, aurinko_account_id, aurinko_access_token_enc, aurinko_token_expires_at, twilio_phone_number, gradia_number_e164, a2p_status, a2p_verified_at, byo_sms_verified"

/** The channel that can carry a reply to the details this person gave. Text first. */
function replyChannel(shop: ShopFields, phone: string | null, email: string | null): LeadAnswerChannel | null {
  if (phone && shop.twilio_phone_number && smsGateForShop(shop, shop.twilio_phone_number).allowed) return "sms"
  if (email && shop.aurinko_account_id && hasMailCredential(shop)) return "email"
  return null
}

/**
 * Everything the one-tap card shows for a brand-new website or Facebook lead, or
 * null when the inquiry needs the step-by-step review instead: someone already on
 * file, a test, no contact details, or anything Gradia couldn't read. Session
 * client: the database decides what this owner may see.
 */
export async function loadLeadAnswer(
  db: SupabaseClient,
  target: { shopId: string; workflowId: string; revision: number },
  choice: { serviceId?: string | null; size?: VehicleSizeClass | null } = {},
  now: Date = new Date()
): Promise<LeadAnswerContext | null> {
  const { shopId, workflowId, revision } = target
  const [pipeline, history, shopRes, servicesRes] = await Promise.all([
    loadIntakePipeline(db, shopId, workflowId, revision),
    loadIntakeHistory(db, shopId, workflowId, 0, revision),
    db.from("shops").select(SHOP_COLUMNS).eq("id", shopId).maybeSingle(),
    db
      .from("services")
      .select("id, name, price_cents, duration_minutes, base_price_by_size, duration_by_size, condition_multipliers")
      .eq("shop_id", shopId)
      .eq("active", true)
      .order("name"),
  ])
  if (!pipeline.ok || !history.ok || shopRes.error || !shopRes.data || servicesRes.error) return null
  const { data } = pipeline
  if (data.state !== "identity_review" || data.new_person !== "ready" || data.is_test || !["website_form", "meta"].includes(data.channel)) return null

  const payload = history.history.items.find((i) => i.payload)?.payload ?? {}
  const shop = shopRes.data as unknown as ShopFields
  const services = (servicesRes.data as unknown as QuotableService[]) ?? []
  const service =
    choice.serviceId !== undefined
      ? services.find((s) => s.id === choice.serviceId) ?? null
      : requestedService(services, payload.service_text)
  const sizes = service ? pricedSizes(service) : []
  const size = choice.size && sizes.includes(choice.size) ? choice.size : null
  const channel = replyChannel(shop, data.contact.phone, data.contact.email)
  const vehicle = parseVehicle(payload.vehicle_text ?? "")

  let answer: LeadAnswer | null = null
  if (service && (sizes.length === 0 || size)) {
    const minutes = buildLeadAnswer({ shopName: shop.name, leadName: null, vehicle, service, size, times: null, channel }).minutes
    const times = minutes > 0 ? await loadShopOpenTimes(db, shop, minutes, now) : null
    answer = buildLeadAnswer({ shopName: shop.name, leadName: payload.display_name ?? null, vehicle, service, size, times, channel })
  }
  return {
    ...target,
    name: payload.display_name ?? null,
    phone: data.contact.phone,
    email: data.contact.email,
    asked: { service: payload.service_text ?? null, vehicle: payload.vehicle_text ?? null, message: payload.message ?? null },
    zone: shop.timezone ?? null,
    services: services.map((s) => ({ id: s.id, name: s.name, sizes: pricedSizes(s) })),
    serviceId: service?.id ?? null,
    size,
    channel,
    answer,
    vehicle,
  }
}

/** The card's own copy: no parsed internals cross to the browser. */
export function leadAnswerView({ vehicle: _vehicle, ...view }: LeadAnswerContext): LeadAnswerView {
  void _vehicle
  return view
}
