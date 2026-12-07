import { beforeEach, describe, expect, it, vi } from "vitest"

// A tiny PostgREST stand-in: records every call, answers reads from `row`,
// and applies an update only when every .eq/.is filter matches the row.
type Row = { id: string; timezone: string | null; settings: Record<string, unknown> | null }
const h = vi.hoisted(() => ({
  shop: { id: "shop-a", name: "Synthetic A" } as { id: string; name: string } | null,
  row: null as Row | null,
  reads: 0,
  updates: [] as { payload: Record<string, unknown>; filters: [string, string, unknown][] }[],
  raceWinner: null as Row | null,
  revalidated: [] as string[],
}))

vi.mock("next/cache", () => ({ revalidatePath: (p: string) => h.revalidated.push(p) }))
vi.mock("@/lib/shop", () => ({
  requireUser: async () => ({ id: "user-a" }),
  getOptionalShop: async () => h.shop,
}))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      expect(table).toBe("shops")
      const filters: [string, string, unknown][] = []
      let payload: Record<string, unknown> | null = null
      const chain: Record<string, unknown> = {
        select: () => chain,
        update: (p: Record<string, unknown>) => ((payload = p), chain),
        eq: (col: string, v: unknown) => (filters.push(["eq", col, v]), chain),
        is: (col: string, v: unknown) => (filters.push(["is", col, v]), chain),
        maybeSingle: async () => {
          h.reads += 1
          const row = h.raceWinner && h.reads > 1 ? h.raceWinner : h.row
          const id = filters.find(([, c]) => c === "id")?.[2]
          return { data: row && row.id === id ? { timezone: row.timezone, settings: row.settings } : null, error: null }
        },
        then: (resolve: (r: unknown) => unknown) => {
          const p = payload!
          h.updates.push({ payload: p, filters: [...filters] })
          if (h.raceWinner) {
            h.row = h.raceWinner
            return resolve({ data: [], error: null })
          }
          const row = h.row
          const matches =
            row !== null &&
            filters.every(([op, col, v]) => {
              const actual = col === "settings" ? JSON.stringify(row.settings ?? {}) : (row as Record<string, unknown>)[col]
              return op === "is" ? actual === v : actual === v
            })
          if (matches) h.row = { ...row!, ...(p as Partial<Row>) }
          return resolve({ data: matches ? [{ id: row!.id }] : [], error: null })
        },
      }
      return chain
    },
  }),
}))

import { saveShopTimeZone } from "@/app/actions/shop-time-zone"

const LA = "America/Los_Angeles"
const NY = "America/New_York"
const confirmed = (zone: string) => ({ timezone_confirmed: { zone, at: "2026-11-01T00:00:00.000Z" } })

beforeEach(() => {
  h.shop = { id: "shop-a", name: "Synthetic A" }
  h.row = { id: "shop-a", timezone: NY, settings: { business_kind: "detailing" } }
  h.reads = 0
  h.updates = []
  h.raceWinner = null
  h.revalidated = []
})

describe("saveShopTimeZone authority", () => {
  it("only the signed-in owner's own shop: a non-owner (no owned shop) writes nothing", async () => {
    h.shop = null
    expect(await saveShopTimeZone({ timezone: LA, expected: NY })).toEqual({ ok: false, error: "Only the shop owner can change the time zone." })
    expect(h.updates).toEqual([])
  })
  it("never takes a shop from input: any extra key is refused before any read", async () => {
    for (const extra of [{ shop_id: "shop-b" }, { shopId: "shop-b" }, { owner_id: "user-b" }]) {
      expect(await saveShopTimeZone({ timezone: LA, expected: NY, ...extra })).toMatchObject({ ok: false, error: "Choose a time zone from the list." })
    }
    expect(h.reads).toBe(0)
    expect(h.updates).toEqual([])
  })
  it("writes to the session's shop id only, and only timezone + the confirmation marker", async () => {
    const result = await saveShopTimeZone({ timezone: LA, expected: NY })
    expect(result).toEqual({ ok: true, timezone: LA, unchanged: false })
    expect(h.updates).toHaveLength(1)
    const [{ payload, filters }] = h.updates
    expect(Object.keys(payload).sort()).toEqual(["settings", "timezone"])
    expect(payload.timezone).toBe(LA)
    expect(filters).toContainEqual(["eq", "id", "shop-a"])
    expect(filters).toContainEqual(["eq", "timezone", NY])
    // Other settings survive; the marker names exactly the saved zone.
    expect(h.row!.settings).toMatchObject({ business_kind: "detailing", timezone_confirmed: { zone: LA } })
    expect(h.revalidated).toContain("/")
  })
})

describe("saveShopTimeZone validation", () => {
  it.each(["EST", "GMT+5", "Etc/GMT+5", "Mars/Olympus", "", "America/New_York; drop table", "x".repeat(65)])("refuses %j with nothing read or written", async (zone) => {
    expect(await saveShopTimeZone({ timezone: zone, expected: NY })).toMatchObject({ ok: false, error: "Choose a time zone from the list." })
    expect(h.reads + h.updates.length).toBe(0)
  })
  it("refuses malformed input shapes", async () => {
    for (const bad of [null, "America/Los_Angeles", {}, { timezone: LA }, { timezone: 5, expected: null }]) {
      expect((await saveShopTimeZone(bad)).ok).toBe(false)
    }
    expect(h.updates).toEqual([])
  })
})

describe("saveShopTimeZone replay, double submit and stale tabs", () => {
  it("confirming the stored default records confirmation once; the replay writes nothing", async () => {
    expect(await saveShopTimeZone({ timezone: NY, expected: NY })).toEqual({ ok: true, timezone: NY, unchanged: false })
    expect(h.row).toMatchObject({ timezone: NY, settings: { timezone_confirmed: { zone: NY } } })
    expect(await saveShopTimeZone({ timezone: NY, expected: NY })).toEqual({ ok: true, timezone: NY, unchanged: true })
    expect(h.updates).toHaveLength(1)
  })
  it("a second submit after the first landed (expected now stale) is a harmless replay", async () => {
    await saveShopTimeZone({ timezone: LA, expected: NY })
    expect(await saveShopTimeZone({ timezone: LA, expected: NY })).toEqual({ ok: true, timezone: LA, unchanged: true })
    expect(h.updates).toHaveLength(1)
  })
  it("a different zone saved in another tab is not overwritten", async () => {
    h.row = { id: "shop-a", timezone: "America/Chicago", settings: confirmed("America/Chicago") }
    expect(await saveShopTimeZone({ timezone: LA, expected: NY })).toMatchObject({ ok: false, error: expect.stringContaining("changed somewhere else") })
    expect(h.updates).toEqual([])
    expect(h.row.timezone).toBe("America/Chicago")
  })
  it("losing a concurrent race to the same zone is success; losing to another zone is refused", async () => {
    h.raceWinner = { id: "shop-a", timezone: LA, settings: confirmed(LA) }
    expect(await saveShopTimeZone({ timezone: LA, expected: NY })).toEqual({ ok: true, timezone: LA, unchanged: true })
    h.row = { id: "shop-a", timezone: NY, settings: {} }
    h.reads = 0
    h.raceWinner = { id: "shop-a", timezone: "America/Denver", settings: confirmed("America/Denver") }
    expect(await saveShopTimeZone({ timezone: LA, expected: NY })).toMatchObject({ ok: false, error: expect.stringContaining("changed somewhere else") })
  })
  it("an unreadable shop row writes nothing", async () => {
    h.row = null
    expect(await saveShopTimeZone({ timezone: LA, expected: NY })).toMatchObject({ ok: false, error: expect.stringContaining("Could not read") })
    expect(h.updates).toEqual([])
  })
})
