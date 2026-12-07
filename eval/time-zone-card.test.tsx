import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock("sonner", () => ({ toast: { success: () => {} } }))
vi.mock("@/app/actions/shop-time-zone", () => ({ saveShopTimeZone: vi.fn() }))

import { TimeZoneCard } from "@/components/gradia/time-zone-card"
import { readShopTimeZone } from "@/lib/shop-time-zone"

const html = (timezone: string, settings: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(TimeZoneCard, { initial: readShopTimeZone({ timezone, settings }) }))
const button = (markup: string) => markup.match(/<button[^>]*type="submit"[^>]*>([\s\S]*?)<\/button>/)!

describe("Settings time-zone card, first render (before any client effect)", () => {
  it("an unconfirmed legacy default offers Confirm time zone, enabled", () => {
    const b = button(html("America/New_York"))
    expect(b[1]).toBe("Confirm time zone")
    expect(b[0]).not.toMatch(/\sdisabled=""/)
  })
  it("a confirmed zone shows Save time zone, disabled until it changes", () => {
    const b = button(html("America/Los_Angeles", { timezone_confirmed: { zone: "America/Los_Angeles", at: "x" } }))
    expect(b[1]).toBe("Save time zone")
    expect(b[0]).toMatch(/\sdisabled=""/)
  })
  it("an unusable stored zone shows the UTC warning and nothing to confirm", () => {
    const markup = html("Mars/Olympus")
    expect(markup).toContain('data-testid="time-zone-state"')
    expect(button(markup)[0]).toMatch(/\sdisabled=""/)
  })
})
