import { formatPriceUsd } from "@/lib/service-pricing"
import type { DateKey } from "@/lib/shop-day"

export type ShopOffer = { id: string; title: string; service_id: string | null; amount_cents: number | null; percent: number | null; starts_on: DateKey; ends_on: DateKey }
export const OFFER_COLUMNS = "id, title, service_id, amount_cents, percent, starts_on, ends_on"

export const offerRuns = (o: ShopOffer, today: DateKey): boolean => today >= o.starts_on && today <= o.ends_on
/** What an offer takes off one price. Never the whole price, and never more than it. */
export const offerSaves = (o: ShopOffer, priceCents: number): number =>
  Math.max(0, Math.min(o.percent !== null ? Math.round((priceCents * o.percent) / 100) : (o.amount_cents ?? 0), priceCents - 100))
export const offerWorth = (o: ShopOffer): string => (o.percent !== null ? `${o.percent}% off` : `${formatPriceUsd(o.amount_cents ?? 0)} off`)

/** The one offer that applies: running today, for this service, worth the most. Offers never stack. */
export function bestOffer(offers: readonly ShopOffer[], serviceId: string, priceCents: number, today: DateKey): { offer: ShopOffer; savesCents: number } | null {
  const best = offers
    .filter((o) => offerRuns(o, today) && (o.service_id === null || o.service_id === serviceId))
    .map((offer) => ({ offer, savesCents: offerSaves(offer, priceCents) }))
    .sort((a, b) => b.savesCents - a.savesCents)[0]
  return best && best.savesCents > 0 ? best : null
}
