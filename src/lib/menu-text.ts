/**
 * Turns a pasted price list into menu rows, by rules alone. It copies what is written and leaves the rest blank: a
 * missing price or time is for the owner to fill in, never for Gradia to invent.
 */
import { DETAILER_TEMPLATE_MENU } from "@/lib/service-menu"
import type { VehicleSizeClass } from "@/lib/types/database"

export type MenuRow = {
  name: string
  priceDollars: number | null
  bySize: Partial<Record<Extract<VehicleSizeClass, "sedan" | "coupe" | "truck_suv" | "xl_van">, number>>
  minutes: number | null
  /** The list says "from" or "starting at", so the real price still needs the owner. */
  startingAt: boolean
}
export const MAX_ROWS = 40

const PRICE = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})?(\s?k\b)?(\s*\+)?/gi
const TIME = /(\d+(?:\.\d+)?)\s*(?:(?:-|–|—|to)\s*(\d+(?:\.\d+)?)\s*)?(hours?|hrs?|hr|h|minutes?|mins?|min|days?)\b/i
const FROM = /\b(from|starting(?: at)?|starts at|start at|as low as)\b/i
const SIZES: readonly [keyof MenuRow["bySize"], RegExp][] = [
  ["truck_suv", /\b(suvs?|trucks?|large|crossovers?|full[- ]?size)\b/i],
  ["xl_van", /\b(vans?|xl|3[- ]row)\b/i],
  ["coupe", /\b(coupes?|2[- ]door)\b/i],
  ["sedan", /\b(sedans?|cars?|small|compact|standard)\b/i],
]
const tidy = (s: string): string =>
  s.replace(TIME, " ").replace(FROM, " ").replace(/\((?:\s|[-–—,/])*\)/g, " ").replace(/[•*·▪|]/g, " ").replace(/\.{2,}/g, " ").replace(/\s+/g, " ").replace(/^[\s\-–—:,.;/]+|[\s\-–—:,;/]+$/g, "").trim()

function minutesIn(line: string): number | null {
  const m = TIME.exec(line)
  if (!m) return null
  // A range is planned at its long end, so the next car isn't promised too early.
  const n = Number(m[2] ?? m[1])
  const unit = m[3].toLowerCase()
  const minutes = unit.startsWith("d") ? n * 480 : unit.startsWith("h") ? n * 60 : n
  return minutes >= 10 && minutes <= 2880 ? Math.round(minutes) : null
}

export function parseMenuText(text: string): MenuRow[] {
  const rows: MenuRow[] = []
  let heading = ""
  for (const raw of text.replace(/\r/g, "").split("\n").slice(0, 400)) {
    const line = raw.trim().slice(0, 300)
    if (!line) continue
    const prices = [...line.matchAll(PRICE)]
    const last = rows[rows.length - 1]
    if (prices.length === 0) {
      const minutes = minutesIn(line)
      // "4-5 hours" under a service belongs to it; anything else short may be the next service's name.
      if (minutes !== null && last && last.minutes === null && tidy(line).length < 12) last.minutes = minutes
      else heading = line.length <= 60 ? tidy(line) : ""
      continue
    }
    const sizeIn = (s: string) => SIZES.find(([, r]) => r.test(s))?.[0]
    // "Sedan $250, SUV $300" or "$250 sedan / $300 SUV": the first price shows which way round the line is written.
    const sizeFirst = sizeIn(line.slice(0, prices[0].index).slice(-24)) !== undefined
    const amounts = prices.map((p, i) => {
      const before = line.slice(i === 0 ? 0 : prices[i - 1].index + prices[i - 1][0].length, p.index)
      const after = line.slice(p.index + p[0].length, prices[i + 1]?.index ?? line.length)
      const dollars = Number(p[1].replace(/,/g, "") + (p[2] ?? "")) * (p[3] ? 1000 : 1)
      const size = sizeFirst ? sizeIn(before.slice(-24)) : prices.length > 1 ? sizeIn(after.slice(0, 16)) : undefined
      return { dollars, size, before }
    }).filter((a) => a.dollars > 0 && a.dollars < 100_000)
    if (amounts.length === 0) continue

    let name = tidy(amounts[0].before)
    if (sizeFirst) name = tidy(SIZES.reduce((s, [, r]) => s.replace(new RegExp(r.source, "gi"), " "), name).replace(/[/&,]+/g, " "))
    // The name sits on the line above when this one is only sizes and prices.
    const onlySizes = name.length < 3
    if (onlySizes && last && heading === "" && amounts.every((a) => a.size)) {
      for (const a of amounts) last.bySize[a.size!] = a.dollars
      last.minutes ??= minutesIn(line)
      continue
    }
    if (onlySizes) name = heading
    heading = ""
    if (name.length < 3 || name.length > 80 || !/[a-z]/i.test(name)) continue

    const bySize: MenuRow["bySize"] = {}
    for (const a of amounts) if (a.size) bySize[a.size] ??= a.dollars
    const plain = amounts.find((a) => !a.size)?.dollars
    const row: MenuRow = {
      name, bySize, minutes: minutesIn(line),
      priceDollars: plain ?? bySize.sedan ?? Object.values(bySize)[0] ?? null,
      startingAt: FROM.test(line) || prices.some((p) => p[4]) || (amounts.length > 1 && amounts.every((a) => !a.size)),
    }
    if (!rows.some((r) => r.name.toLowerCase() === name.toLowerCase())) rows.push(row)
    if (rows.length >= MAX_ROWS) break
  }
  return rows
}

/** How long this kind of work usually takes, to start from. Shown as typical until the owner says so. */
export function typicalMinutes(name: string): number | null {
  const n = name.toLowerCase()
  const known: [RegExp, number][] = [[/ppf|paint protection|clear bra/, 480], [/tint/, 180], [/correction|polish/, 360], [/ceramic|coating/, 480], [/wrap/, 960], [/headlight/, 60], [/engine/, 45], [/interior/, 150], [/full|complete|detail/, 240], [/wash|exterior/, 60]]
  return DETAILER_TEMPLATE_MENU.find((t) => t.name.toLowerCase() === n)?.durationMinutes ?? known.find(([r]) => r.test(n))?.[1] ?? null
}
