import { z } from "zod"

import { durationDependsOnSize, matchMenuService } from "@/lib/booking-duration"
import { resolveDurationMinutes } from "@/lib/service-pricing"
import { fromZonedInputValue, toZonedInputValue } from "@/lib/shop-day"
import type { QuoteRow, QuoteStatus, ServiceRow, VehicleSizeClass } from "@/lib/types/database"
import { parseVehicle } from "@/lib/vehicle"
import { leadVehicle, matchCustomerVehicle, type VehicleLite } from "@/lib/vehicles"

/**
 * Booking a lead from inside the shop. The owner picks the job, the time and the
 * length; the result is a booking card in Approvals that names this lead. The
 * approval step books it, with its own conflict and calendar checks.
 */

export const leadBookingSchema = z
  .object({
    /** The lead this job is for, or the quote when it was made without a lead. */
    source: z.union([z.object({ leadId: z.string().uuid() }).strict(), z.object({ quoteId: z.string().uuid() }).strict()]),
    /** Becomes the card's id, so a double click or a retry can never prepare two. */
    commandId: z.string().uuid(),
    service: z.string().trim().min(1).max(200),
    /** A datetime-local value, read as wall time in the shop's own zone. */
    startsAt: z.string().max(16),
    minutes: z.number().int().min(15).max(24 * 60),
    note: z.string().trim().max(1500),
  })
  .strict()
export type BookingSource = z.infer<typeof leadBookingSchema>["source"]

/** A quote the customer has seen. A draft, declined or expired one is never booked against. */
const BOOKABLE_QUOTE: readonly QuoteStatus[] = ["sent", "viewed", "accepted"]
export const isBookableQuote = (status: QuoteStatus) => BOOKABLE_QUOTE.includes(status)

/** `minutes` is null when the menu cannot say how long it takes for this vehicle. */
export type BookingChoice = { service: string; minutes: number | null; quoted: boolean }

type MenuFields = Pick<ServiceRow, "id" | "name" | "duration_minutes" | "duration_by_size" | "active">

function menuMinutes(service: MenuFields, size: VehicleSizeClass | null): number | null {
  if (!service.duration_minutes || (durationDependsOnSize(service) && !size)) return null
  return resolveDurationMinutes(service, size)
}

/** What can be booked: the quoted work first, then the active menu. */
export function bookingChoices(
  services: MenuFields[],
  size: VehicleSizeClass | null,
  quote: Pick<QuoteRow, "line_items"> | null
): BookingChoice[] {
  const lines = quote?.line_items ?? []
  const quotedName = lines.map((line) => line.name?.trim()).filter(Boolean).join(" + ").slice(0, 200)
  const menu = services
    .filter((s) => s.active)
    .map((s) => ({ service: s.name, minutes: menuMinutes(s, size), quoted: false }))
  if (!quotedName) return menu
  // One line without a known length makes the total unknown, never a shorter guess.
  const parts = lines.map((line) => {
    const service = services.find((s) => s.id === line.service_id)
    return service ? menuMinutes(service, size) : null
  })
  const minutes = parts.every((m) => m !== null) ? parts.reduce<number>((sum, m) => sum + (m ?? 0), 0) : null
  return [
    { service: quotedName, minutes, quoted: true },
    ...menu.filter((choice) => choice.service.trim().toLowerCase() !== quotedName.toLowerCase()),
  ]
}

/** The quoted work, or the one menu service their own words name. Otherwise the owner chooses. */
export function suggestedChoice(choices: BookingChoice[], services: MenuFields[], interest: string | null): string {
  const quoted = choices.find((choice) => choice.quoted)
  if (quoted) return quoted.service
  const named = matchMenuService(services.filter((s) => s.active), interest)
  return named.length === 1 ? named[0].name : ""
}

/**
 * The car this job is for. The approval step reads the car back from `carInfo` and
 * attaches whatever it matches, so text is handed over only when it leads to this
 * same car. Otherwise `carInfo` is null and the car is named in the notes instead.
 */
export function bookingCar(
  vehicles: VehicleLite[],
  lead: { vehicle_id?: string | null; car_info?: string | null }
): { label: string | null; carInfo: string | null; size: VehicleSizeClass | null } {
  const vehicle = leadVehicle(vehicles, lead)
  if (!vehicle) {
    const words = lead.car_info?.trim().slice(0, 200) || null
    return { label: words, carInfo: words && parseVehicle(words).make ? words : null, size: null }
  }
  const name = [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ")
  const label = [name, vehicle.color].filter(Boolean).join(", ") || null
  const readsBack = label !== null && matchCustomerVehicle(vehicles, parseVehicle(label))?.id === vehicle.id
  return { label, carInfo: readsBack ? label : null, size: vehicle.size_class ?? null }
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1000

export function readBookingStart(
  value: string,
  zone: string,
  now: Date
): { ok: true; start: Date } | { ok: false; reason: "invalid" | "past" | "far" } {
  const start = fromZonedInputValue(value, zone)
  // When clocks jump forward an hour is missing. A time inside it reads back differently.
  if (!start || toZonedInputValue(start, zone) !== value.trim()) return { ok: false, reason: "invalid" }
  if (start.getTime() <= now.getTime()) return { ok: false, reason: "past" }
  if (start.getTime() > now.getTime() + YEAR_MS) return { ok: false, reason: "far" }
  return { ok: true, start }
}
