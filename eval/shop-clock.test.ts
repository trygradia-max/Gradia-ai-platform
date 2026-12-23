import { describe, expect, it } from "vitest"

import { FEATURES } from "@/lib/features"
import { shopClockNote } from "@/lib/owner-agent"
import { parseShopTime } from "@/lib/shop-day"

const zone = "America/Los_Angeles"

describe("a time the owner says is the shop's time", () => {
  it("reads a time without an offset on the shop's clock, summer and winter", () => {
    expect(parseShopTime("2026-12-26T15:00", zone)?.toISOString()).toBe("2026-12-26T23:00:00.000Z")
    expect(parseShopTime("2026-07-04T15:00:00", zone)?.toISOString()).toBe("2026-07-04T22:00:00.000Z")
  })
  it("keeps a time that carries its own offset, and refuses nonsense", () => {
    expect(parseShopTime("2026-12-26T15:00:00-08:00", zone)?.toISOString()).toBe("2026-12-26T23:00:00.000Z")
    expect(parseShopTime("2026-12-26T15:00:00Z", zone)?.toISOString()).toBe("2026-12-26T15:00:00.000Z")
    expect(parseShopTime("Saturday at 3", zone)).toBeNull()
  })
  it("tells the assistant the shop's own date near midnight, and stays off until its live test", () => {
    // 11 PM Friday in Oregon is already Saturday in UTC.
    expect(shopClockNote(zone, new Date("2026-12-26T07:00:00Z"))).toContain("2026-12-25T23:00")
    expect(FEATURES.shopClockInChat).toBe(false)
  })
})
