import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

const h = vi.hoisted(() => ({
  shop: { id: "shop-a", name: "Synthetic Shop" } as { id: string; name: string } | null,
  row: null as Record<string, unknown> | null,
  rowError: null as unknown,
  writes: [] as string[],
  decrypt: (blob: string | null | undefined): string | null => (blob ? `token:${blob}` : null),
}))

vi.mock("@/lib/shop", () => ({
  requireUser: async () => ({ id: "owner" }),
  getOptionalShop: async () => h.shop,
}))
vi.mock("@/lib/crypto", () => ({ tryDecryptSecret: (b: string | null) => h.decrypt(b) }))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const chain: Record<string, unknown> = {}
      for (const m of ["select", "eq"]) chain[m] = () => chain
      for (const m of ["update", "insert", "upsert", "delete"])
        chain[m] = () => {
          h.writes.push(`${table}.${m}`)
          return chain
        }
      chain.maybeSingle = async () => ({ data: h.row, error: h.rowError })
      return chain
    },
  }),
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace() {}, refresh() {} }) }))
vi.mock("sonner", () => ({ toast: { success() {}, error() {} } }))

import { checkCalendarRead } from "@/app/actions/check-calendar"
import {
  isReadablePayload,
  probePrimaryCalendarRead,
  type CalendarReadState,
} from "@/lib/calendar-read-check"
import { CalendarReadResult, EmailSettingsCard } from "@/components/gradia/email-settings-card"

const json = (body: unknown, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status })

const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>()
const SECRET_EVENT = { id: "evt-1", subject: "Private dentist appointment", location: "Fictional St" }

beforeEach(() => {
  h.shop = { id: "shop-a", name: "Synthetic Shop" }
  h.row = { aurinko_account_id: 12, aurinko_access_token_enc: "enc", aurinko_token_expires_at: null }
  h.rowError = null
  h.writes = []
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("probePrimaryCalendarRead", () => {
  it("makes one bounded read of a short primary-calendar window", async () => {
    fetchMock.mockResolvedValueOnce(json({ records: [SECRET_EVENT] }))
    const now = new Date("2026-12-22T15:00:00Z")
    const r = await probePrimaryCalendarRead("tok", { now })
    expect(r.state).toBe("readable")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    // The provider answers a POST here with "not found", so for months this could never pass live.
    const asked = new URL(String(url))
    expect(asked.pathname).toMatch(/\/calendars\/primary\/events\/range$/)
    expect(init?.method ?? "GET").toBe("GET")
    expect(init?.body).toBeUndefined()
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(Object.fromEntries(asked.searchParams)).toEqual({
      timeMin: "2026-12-22T15:00:00.000Z",
      timeMax: "2026-12-23T15:00:00.000Z",
    })
  })

  it.each([
    [401, "permission_denied"],
    [403, "permission_denied"],
    [404, "calendar_not_found"],
    [429, "provider_unavailable"],
    [500, "provider_unavailable"],
  ] as const)("HTTP %i → %s", async (status, state) => {
    fetchMock.mockResolvedValueOnce(json({ error: "x" }, status))
    expect((await probePrimaryCalendarRead("tok")).state).toBe(state)
  })

  it.each([
    ["non-JSON", "<html>"],
    ["no records", { value: [] }],
    ["records not array", { records: {} }],
    ["null entries", { records: [null] }],
    ["array root", [SECRET_EVENT]],
    ["null", "null"],
  ])("no false green for %s", async (_label, body) => {
    fetchMock.mockResolvedValueOnce(json(body))
    expect((await probePrimaryCalendarRead("tok")).state).toBe("invalid_response")
  })

  it("an empty calendar is still readable", async () => {
    expect(isReadablePayload({ records: [] })).toBe(true)
  })

  it("times out instead of hanging", async () => {
    fetchMock.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        })
    )
    expect((await probePrimaryCalendarRead("tok", { timeoutMs: 10 })).state).toBe("timeout")
  })

  it("network failure is not green", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"))
    expect((await probePrimaryCalendarRead("tok")).state).toBe("provider_unavailable")
  })
})

describe("checkCalendarRead action", () => {
  it("returns only state and shop identity — no event data, no writes, no refresh", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(json({ records: [SECRET_EVENT] }))
    const r = await checkCalendarRead("shop-a")
    expect(r.state).toBe("readable")
    expect(Object.keys(r).sort()).toEqual(["checkedAt", "shopId", "shopName", "state"])
    expect(JSON.stringify(r)).not.toContain("dentist")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).not.toMatch(/accessToken|auth\//)
    expect(h.writes).toEqual([])
    warn.mockRestore()
  })

  it.each([
    ["no account id", () => { h.row = { aurinko_access_token_enc: "enc" } }, "not_connected"],
    ["bad expiry", () => { h.row = { ...h.row, aurinko_token_expires_at: "invalid" } }, "token_expired"],
    ["no stored token", () => { h.row = { aurinko_account_id: 12, aurinko_access_token_enc: null, aurinko_token_expires_at: null } }, "not_connected"],
    ["no shop row", () => { h.row = null }, "not_connected"],
    ["undecryptable token", () => { h.decrypt = () => null }, "not_connected"],
    ["expired token", () => { h.row = { aurinko_account_id: 12, aurinko_access_token_enc: "enc", aurinko_token_expires_at: "2000-01-01T00:00:00Z" } }, "token_expired"],
    ["credential read error", () => { h.rowError = { message: "boom" } }, "check_failed"],
    ["no shop", () => { h.shop = null }, "no_shop"],
  ] as const)("%s → %s without calling the provider", async (_label, setup, state) => {
    const original = h.decrypt
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    setup()
    const r = await checkCalendarRead("shop-a")
    h.decrypt = original
    expect(r.state).toBe(state as CalendarReadState)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(h.writes).toEqual([])
    warn.mockRestore()
  })

  it("refuses to attribute a check to a different active shop", async () => {
    h.shop = { id: "shop-b", name: "Other Shop" }
    const r = await checkCalendarRead("shop-a")
    expect(r).toMatchObject({ state: "shop_changed", shopId: "shop-b" })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("never logs response bodies or event details", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(json({ error: "Private dentist appointment" }, 403))
    const r = await checkCalendarRead("shop-a")
    expect(r.state).toBe("permission_denied")
    const logged = warn.mock.calls.flat().join(" ")
    expect(logged).toContain("permission_denied")
    expect(logged).not.toContain("dentist")
    expect(logged).not.toContain("token:")
    warn.mockRestore()
  })
})

describe("settings UI", () => {
  const at = "2026-12-22T15:00:00Z"
  it("a pass is labelled read-only, not booking or availability proof", () => {
    const html = renderToStaticMarkup(
      createElement(CalendarReadResult, {
        result: { state: "readable", shopId: "shop-a", shopName: "Synthetic Shop", checkedAt: at },
      })
    )
    expect(html).toContain("Calendar readable for Synthetic Shop")
    expect(html).toContain("Creating events and checking availability still need separate verification.")
  })

  it.each([
    "not_connected", "token_expired", "permission_denied", "calendar_not_found",
    "provider_unavailable", "timeout", "invalid_response", "check_failed", "shop_changed", "no_shop",
  ] as const)("%s is never shown as readable", (state) => {
    const html = renderToStaticMarkup(
      createElement(CalendarReadResult, { result: { state, shopId: null, shopName: null, checkedAt: at } })
    )
    expect(html).toContain("Calendar access unverified")
    expect(html).not.toContain("Calendar readable")
  })

  it("shows the explicit check button only when connected, with no automatic result", () => {
    const props = { shopId: "shop-a", initialAccountEmail: "owner@example.test", available: true, callbackStatus: null }
    const on = renderToStaticMarkup(createElement(EmailSettingsCard, { ...props, initialConnected: true }))
    expect(on).toContain("Check calendar access")
    expect(on).not.toContain("data-calendar-read-state")
    const off = renderToStaticMarkup(createElement(EmailSettingsCard, { ...props, initialConnected: false }))
    expect(off).not.toContain("Check calendar access")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
