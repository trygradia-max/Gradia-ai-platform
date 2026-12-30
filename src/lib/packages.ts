import type { ShopRow } from "@/lib/types/database"

/**
 * What Gradia sells (founder, 2026-12-24; Core went from $199 to $99 on 2026-12-28; Growth hidden on 2026-12-29), priced so
 * that a shop using ALL of its allowance still leaves 85% after direct costs. `packageMargin` is the proof and
 * `eval/packages.test.ts` refuses a change that breaks it. Prices are in cents. Stripe prices are found by lookup
 * key, so no Stripe id or price is typed anywhere else.
 *
 * Direct costs are AI, texts, calls, the phone number, mail and calendar, and card fees. Hosting, support, pay
 * and tax are not in here.
 */
export const TIERS = ["core", "growth", "scale"] as const
export type Tier = (typeof TIERS)[number]
/**
 * On sale. Anything else is hidden, and what only it includes reads "not available yet": a shop already on it keeps it.
 * Growth is hidden until answered calls work on a real call. Adding "growth" back here brings its card, links and copy back.
 */
export const SOLD_TIERS: readonly Tier[] = ["core"]
export const TARGET_MARGIN = 0.85
/** Every package includes the whole team, at no charge per person. This only stops a team growing without end; the database holds the same number. */
export const TEAM_LIMIT = 100

/** The high end of each provider's published range (checked 2026-11-16) and what a credit can cost at most. */
export const DIRECT_COST = {
  voiceMinuteCents: 13.74,
  creditCents: 0.34,
  numberCents: 115,
  mailAndCalendarCents: 200,
  cardPercent: 0.029,
  cardFixedCents: 30,
  subscriptionPercent: 0.007,
} as const

export type Feature = "agent" | "leads" | "follow_ups" | "receptionist" | "campaigns" | "manager_approvals" | "autopilot"
export type Package = {
  tier: Tier
  name: string
  lookupKey: string
  priceCents: number
  credits: number
  voiceMinutes: number
  /** Reading and sorting incoming messages, which shops are never charged for. */
  unbilledCents: number
  /** Only what this package adds. `packageHas` includes the ones below. */
  adds: readonly Feature[]
}

export const PACKAGES: Record<Tier, Package> = {
  core: { tier: "core", name: "Core", lookupKey: "gradia_core_99_2026_12", priceCents: 9_900, credits: 1_500, voiceMinutes: 0, unbilledCents: 200, adds: ["agent", "leads", "follow_ups", "autopilot"] },
  growth: { tier: "growth", name: "Growth", lookupKey: "gradia_growth_2026_12", priceCents: 49_900, credits: 8_000, voiceMinutes: 150, unbilledCents: 400, adds: ["receptionist", "campaigns", "manager_approvals"] },
  scale: { tier: "scale", name: "Scale", lookupKey: "gradia_scale_2026_12", priceCents: 99_900, credits: 13_000, voiceMinutes: 400, unbilledCents: 800, adds: [] },
}

/** One-time extras for the current month. Priced at the same margin, so moving up a package is the better deal. */
export const PACKS = {
  credit: { lookupKey: "gradia_credits_1000_2026_12", priceCents: 3_500, credits: 1_000, minutes: 0 },
  minute: { lookupKey: "gradia_minutes_50_2026_12", priceCents: 6_000, credits: 0, minutes: 50 },
} as const
export type PackKind = keyof typeof PACKS

export const packageMargin = (p: Package): number => {
  const c = DIRECT_COST
  const cost =
    p.priceCents * (c.cardPercent + c.subscriptionPercent) + c.cardFixedCents + c.numberCents + c.mailAndCalendarCents + p.unbilledCents +
    p.credits * c.creditCents + p.voiceMinutes * c.voiceMinuteCents
  return (p.priceCents - cost) / p.priceCents
}
export const packMargin = (kind: PackKind): number => {
  const p = PACKS[kind]
  const cost = p.priceCents * DIRECT_COST.cardPercent + DIRECT_COST.cardFixedCents + p.credits * DIRECT_COST.creditCents + p.minutes * DIRECT_COST.voiceMinuteCents
  return (p.priceCents - cost) / p.priceCents
}

export const isTier = (value: unknown): value is Tier => TIERS.includes(value as Tier)
/** An unknown or missing tier is the smallest one, never the largest. */
export const packageFor = (shop: { tier?: string | null }): Package => PACKAGES[isTier(shop.tier) ? shop.tier : "core"]
export const tierForLookupKey = (key: string | null | undefined): Tier | null => TIERS.find((t) => PACKAGES[t].lookupKey === key) ?? null
export const nextTier = (tier: Tier): Tier | null => SOLD_TIERS.find((t) => TIERS.indexOf(t) > TIERS.indexOf(tier)) ?? null
export const isSold = (tier: Tier): boolean => SOLD_TIERS.includes(tier)
export const cheapestWith = (feature: Feature): Tier => TIERS.find((t) => PACKAGES[t].adds.includes(feature))!

/** A shop could buy a package with this today. */
export const isOffered = (feature: Feature): boolean => isSold(cheapestWith(feature))

/** Paid, and the package (or one below it) includes this. Checked in code, never by a prompt. */
export function packageHas(shop: Pick<ShopRow, "plan"> & { tier?: string | null }, feature: Feature): boolean {
  if (shop.plan !== "active") return false
  return TIERS.indexOf(packageFor(shop).tier) >= TIERS.indexOf(cheapestWith(feature))
}
