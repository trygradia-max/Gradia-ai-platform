/**
 * One reply to one new lead: a price from the shop's own menu, real openings and
 * a link to the quote. Pure and fixed wording. Nothing here is written by a model
 * and nothing the visitor typed is repeated back, except a first name and a
 * vehicle Gradia recognized, because their text could be anything.
 */

import { createHash } from "node:crypto"

import type { QuoteOpenTimes } from "@/lib/data/quote-times"
import { buildQuoteLineItem, type QuotableService } from "@/lib/quotes"
import { formatPriceUsd, resolveDurationMinutes, resolvePriceCents, VEHICLE_SIZE_CLASSES } from "@/lib/service-pricing"
import { formatDateTime } from "@/lib/shop-day"
import type { VehicleSizeClass } from "@/lib/types/database"
import type { ParsedVehicle } from "@/lib/vehicle"

/** Stands in for the quote's link until the quote exists. */
export const QUOTE_LINK = "{quote link}"
const OPENINGS_SHOWN = 3

export type LeadAnswerChannel = "sms" | "email"

/** Plain words for comparing a request with the menu. "5-yr" and "5 years" both read as "5 year". */
const clean = (s: string | null | undefined) =>
  (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\b(\d+) ?(?:years?|yrs?)\b/g, "$1 year").trim()

/** Every word of `part` is in `whole`, in any order. */
const within = (part: string, whole: string) => {
  const words = new Set(whole.split(" "))
  return part.split(" ").every((w) => words.has(w))
}

/** The one menu service the request clearly names, or null. Never a best guess. */
export function requestedService<T extends { name: string }>(menu: readonly T[], request: string | null | undefined): T | null {
  const wanted = clean(request)
  if (wanted.length < 3) return null
  const exact = menu.filter((s) => clean(s.name) === wanted)
  if (exact.length > 0) return exact.length === 1 ? exact[0] : null
  const near = menu.filter((s) => {
    const name = clean(s.name)
    return name.length >= 3 && (` ${wanted} `.includes(` ${name} `) || ` ${name} `.includes(` ${wanted} `))
  })
  if (near.length > 0) return near.length === 1 ? near[0] : null
  // The same words in another order: "5 year ceramic coating" is the menu's "Ceramic coating, 5 year".
  const turned = wanted.includes(" ") ? menu.filter((s) => within(wanted, clean(s.name))) : []
  return turned.length === 1 ? turned[0] : null
}

const MAX_OPTIONS = 4

/** The few menu services a short request could mean, when it could mean more than one. Empty when it's clear, unknown or too many to list. */
export function serviceOptions<T extends { name: string }>(menu: readonly T[], request: string | null | undefined): T[] {
  const wanted = clean(request)
  if (wanted.length < 3 || requestedService(menu, request)) return []
  const fits = menu.filter((s) => within(wanted, clean(s.name)))
  const names = new Set(fits.map((s) => clean(s.name)))
  return fits.length >= 2 && fits.length <= MAX_OPTIONS && names.size === fits.length ? fits : []
}

/**
 * Which of the services Gradia just listed the customer picked. "The 5 year one" picks between a 2 year and a 5 year
 * coating. Only words that set one option apart count, and a number counts only with its unit, so "at 5" picks nothing.
 */
export function pickedService<T extends { name: string }>(menu: readonly T[], offered: string, reply: string): T | null {
  const said = ` ${clean(offered)} `
  const options = menu.filter((s) => clean(s.name).length >= 3 && said.includes(` ${clean(s.name)} `))
  if (options.length < 2) return null
  const words = clean(reply)
  const picked = options.filter((s) => {
    const name = clean(s.name).split(" ")
    const others = options.filter((o) => o !== s).map((o) => clean(o.name).split(" "))
    return name.some((word, i) => {
      if (others.some((o) => o.includes(word))) return false
      const phrase = /^\d+$/.test(word) ? [word, name[i + 1]].filter(Boolean).join(" ") : word
      return words === word || (phrase.length >= 3 && ` ${words} `.includes(` ${phrase} `))
    })
  })
  return picked.length === 1 ? picked[0] : null
}

/** Sizes that change this service's price. Empty when one price fits every vehicle. */
export function pricedSizes(service: QuotableService): VehicleSizeClass[] {
  return VEHICLE_SIZE_CLASSES.filter((size) => resolvePriceCents({ price_cents: 0, base_price_by_size: service.base_price_by_size }, size) > 0)
}

/** "2022 Tesla Model Y" from recognized parts only, or null. */
export function recognizedVehicle(v: ParsedVehicle): string | null {
  if (!v.make) return null
  const model = v.model && /^[\p{L}\p{N} .\-]{1,30}$/u.test(v.model) ? v.model : null
  return [v.year, v.make, model].filter(Boolean).join(" ")
}

/** A first name that can only be a name: no digits, links or symbols. */
export function greetingName(name: string | null | undefined): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? ""
  return /^[\p{L}][\p{L}'’-]{0,29}$/u.test(first) ? first : null
}

/** The next opening on each of the first few days. */
export function firstOpenings(times: QuoteOpenTimes | null): string[] {
  return (times?.days ?? []).slice(0, OPENINGS_SHOWN).map((day) => day.times[0]).filter(Boolean)
}

function lengthPhrase(minutes: number): string | null {
  if (!Number.isFinite(minutes) || minutes <= 0) return null
  if (minutes < 90) return `about ${Math.round(minutes)} minutes`
  const hours = Math.round((minutes / 60) * 2) / 2
  return `about ${hours} hours`
}

export type LeadAnswer = {
  totalCents: number
  minutes: number
  openings: string[]
  subject: string
  body: string
  /** Binds the owner's click to exactly this price and wording. */
  digest: string
}

export function buildLeadAnswer(input: {
  shopName: string
  leadName: string | null
  vehicle: ParsedVehicle
  service: QuotableService
  size: VehicleSizeClass | null
  times: QuoteOpenTimes | null
  channel: LeadAnswerChannel | null
  /** An offer the owner is running, already worked out for this price. */
  offer?: { title: string; savesCents: number } | null
}): LeadAnswer {
  const { shopName, service, size, times } = input
  const item = buildQuoteLineItem(service, size)
  const saves = input.offer?.savesCents ?? 0
  const price = `${formatPriceUsd(item.price_cents - saves)}${saves > 0 ? ` with ${input.offer!.title} (usually ${formatPriceUsd(item.price_cents)})` : ""}`
  const minutes = service.duration_minutes == null ? 0 : resolveDurationMinutes({ duration_minutes: service.duration_minutes, duration_by_size: service.duration_by_size }, size)
  const name = greetingName(input.leadName)
  const vehicle = recognizedVehicle(input.vehicle)
  const work = vehicle ? `${service.name} for your ${vehicle}` : service.name
  const openings = firstOpenings(times)
  const length = lengthPhrase(minutes)

  const email = [
    name ? `Hi ${name},` : "Hi,",
    `Thanks for reaching out to ${shopName}. ${work} is ${price}${length ? ` and takes ${length}` : ""}.`,
    openings.length > 0 && times
      ? `Our next openings:\n${openings.map((iso) => `- ${formatDateTime(iso, times.zone, { withZone: true })}`).join("\n")}`
      : null,
    `See your quote and pick a time: ${QUOTE_LINK}`,
    shopName,
  ].filter(Boolean).join("\n\n")
  const text = `${name ? `Hi ${name}, it's` : "Hi, it's"} ${shopName}. ${work} is ${price}. See your quote and pick a time: ${QUOTE_LINK}`

  const subject = `Your ${service.name} quote from ${shopName}`
  const body = input.channel === "sms" ? text : email
  const digest = createHash("sha256")
    .update(JSON.stringify(["lead-answer.v1", input.channel, service.id, size, item.price_cents - saves, subject, body]))
    .digest("hex")
  return { totalCents: item.price_cents - saves, minutes, openings, subject, body, digest }
}
