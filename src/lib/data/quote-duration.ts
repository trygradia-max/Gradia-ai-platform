import type { SupabaseClient } from "@supabase/supabase-js"

import { quoteDurationMinutes, type QuotableService } from "@/lib/quotes"
import type { QuoteRow, VehicleSizeClass } from "@/lib/types/database"

/** Booking length when a quote has no usable menu duration (the pre-existing
 *  fixed value). Labelled `duration_source: "default"` on the card. */
const DEFAULT_QUOTE_BOOKING_MINUTES = 120

/**
 * How long the accepted work takes, from the shop's CURRENT menu: each line
 * item's service duration (sized to the quote's vehicle when the service has
 * size-class durations), summed. Every line must resolve to a shop-scoped
 * service with a configured duration; otherwise a partial sum would understate
 * the job, so the existing default is used and labelled as such.
 */
export async function quotedDurationMinutes(
  supabase: SupabaseClient,
  quote: Pick<QuoteRow, "shop_id" | "vehicle_id" | "line_items">
): Promise<{ minutes: number; source: "menu" | "default" }> {
  const fallback = { minutes: DEFAULT_QUOTE_BOOKING_MINUTES, source: "default" as const }
  const ids = (quote.line_items ?? []).map((li) => li.service_id)
  if (ids.length === 0 || ids.some((id) => !id)) return fallback
  const { data: svcData } = await supabase
    .from("services")
    .select("id, name, duration_minutes, duration_by_size")
    .eq("shop_id", quote.shop_id)
    .in("id", [...new Set(ids as string[])])
  const services = (svcData as QuotableService[] | null) ?? []
  const quoted = ids.map((id) => services.find((s) => s.id === id))
  if (quoted.some((s) => !s || s.duration_minutes == null)) return fallback
  let sizeClass: VehicleSizeClass | null = null
  if (quote.vehicle_id) {
    const { data: veh } = await supabase
      .from("vehicles")
      .select("size_class")
      .eq("id", quote.vehicle_id)
      .eq("shop_id", quote.shop_id)
      .maybeSingle()
    sizeClass = (veh as { size_class: VehicleSizeClass | null } | null)?.size_class ?? null
  }
  const minutes = quoteDurationMinutes(quoted as QuotableService[], sizeClass)
  return minutes > 0 ? { minutes, source: "menu" } : fallback
}
