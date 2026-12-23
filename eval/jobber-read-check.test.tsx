import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

const h = vi.hoisted(() => ({
  shop: { id: "shop-a", name: "Synthetic Shop" } as { id: string; name: string } | null,
  rows: [] as (Record<string, unknown> | null)[],
  rowErrors: [] as unknown[],
  reads: 0,
  writes: [] as string[],
  decrypt: (blob: string | null | undefined): string | null => (blob ? `token:${blob}` : null),
}))

vi.mock("@/lib/shop", () => ({
  requireUser: async () => ({ id: "owner" }),
  getOptionalShop: async () => h.shop,
}))
vi.mock("@/lib/crypto", () => ({
  tryDecryptSecret: (b: string | null) => h.decrypt(b),
  encryptSecret: (s: string) => `enc:${s}`,
}))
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
      chain.maybeSingle = async () => {
        const i = h.reads++
        const row = i < h.rows.length ? h.rows[i] : h.rows[h.rows.length - 1]
        return { data: row ?? null, error: h.rowErrors[i] ?? null }
      }
      return chain
    },
  }),
}))
vi.mock("@/app/actions/shop", () => ({ disconnectJobber: async () => ({ ok: true }) }))
vi.mock("@/components/ui/confirm-dialog", () => ({
  useConfirm: () => ({ confirm: async () => true, dialog: null }),
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace() {}, refresh() {} }) }))
vi.mock("sonner", () => ({ toast: { success() {}, error() {} } }))

import { checkJobberConnection } from "@/app/actions/check-jobber"
import { JOBBER_API_VERSION, JOBBER_GRAPHQL_URL } from "@/lib/jobber"
import {
  parseJobberAccountPayload,
  probeJobberAccountRead,
  type JobberReadState,
} from "@/lib/jobber-read-check"
import { JobberCheckResult, JobberSettingsCard } from "@/components/gradia/jobber-settings-card"

const json = (body: unknown, status = 200) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status })

const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>()
const FUTURE = "2099-01-01T00:00:00Z"
const ROW = {
  id: "shop-a",
  jobber_account_id: "acct-1",
  jobber_access_token_enc: "enc",
  jobber_token_expires_at: FUTURE,
}
const OK_BODY = { data: { account: { id: "acct-1" } } }

beforeEach(() => {
  h.shop = { id: "shop-a", name: "Synthetic Shop" }
  h.rows = [{ ...ROW }]
  h.rowErrors = []
  h.reads = 0
  h.writes = []
  h.decrypt = (b) => (b ? `token:${b}` : null)
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("probeJobberAccountRead", () => {
  it("makes one bounded account { id } read with the existing endpoint and version", async () => {
    fetchMock.mockResolvedValueOnce(json(OK_BODY))
    const r = await probeJobberAccountRead("tok")
    expect(r).toEqual({ state: "connected", httpStatus: 200, accountId: "acct-1" })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(JOBBER_GRAPHQL_URL)
    expect(init?.method).toBe("POST")
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    const headers = init?.headers as Record<string, string>
    expect(headers["X-JOBBER-GRAPHQL-VERSION"]).toBe(JOBBER_API_VERSION)
    expect(headers.Authorization).toBe("Bearer tok")
    const body = JSON.parse(String(init?.body))
    expect(body.query.replace(/\s+/g, " ")).toBe("query { account { id } }")
    expect(body.query).not.toMatch(/mutation/i)
  })

  it.each([
    [401, "permission_denied"],
    [403, "permission_denied"],
    [404, "provider_unavailable"],
    [429, "provider_unavailable"],
    [500, "provider_unavailable"],
  ] as const)("HTTP %i → %s", async (status, state) => {
    fetchMock.mockResolvedValueOnce(json(OK_BODY, status))
    const r = await probeJobberAccountRead("tok")
    expect(r.state).toBe(state)
    expect(r.accountId).toBeNull()
  })

  it.each([
    ["GraphQL errors", { errors: [{ message: "x" }], data: OK_BODY.data }, "graphql_error"],
    ["errors not array", { errors: "x", data: OK_BODY.data }, "graphql_error"],
    ["null account", { data: { account: null } }, "invalid_response"],
    ["empty id", { data: { account: { id: "" } } }, "invalid_response"],
    ["numeric id", { data: { account: { id: 7 } } }, "invalid_response"],
    ["no data", {}, "invalid_response"],
    ["array root", [OK_BODY], "invalid_response"],
    ["non-JSON", "<html>", "invalid_response"],
  ] as const)("no false green for %s", async (_label, body, state) => {
    fetchMock.mockResolvedValueOnce(json(body))
    expect((await probeJobberAccountRead("tok")).state).toBe(state)
  })

  it("accepts an empty errors array", () => {
    expect(parseJobberAccountPayload({ errors: [], ...OK_BODY })).toEqual({
      state: "connected",
      accountId: "acct-1",
    })
  })

  it("times out instead of hanging", async () => {
    fetchMock.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        })
    )
    expect((await probeJobberAccountRead("tok", { timeoutMs: 10 })).state).toBe("timeout")
  })

  it("network failure is not green", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"))
    expect((await probeJobberAccountRead("tok")).state).toBe("provider_unavailable")
  })
})

describe("checkJobberConnection action", () => {
  it("returns only state and shop identity — no token, account id, body, writes or refresh", async () => {
    fetchMock.mockResolvedValueOnce(json(OK_BODY))
    const r = await checkJobberConnection("shop-a")
    expect(r.state).toBe("connected")
    expect(Object.keys(r).sort()).toEqual(["checkedAt", "shopId", "shopName", "state"])
    const out = JSON.stringify(r)
    expect(out).not.toContain("token:")
    expect(out).not.toContain("acct-1")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe(JOBBER_GRAPHQL_URL)
    expect(h.reads).toBe(2)
    expect(h.writes).toEqual([])
  })

  it.each([
    ["no account id", () => { h.rows = [{ ...ROW, jobber_account_id: null }] }, "not_connected"],
    ["no stored token", () => { h.rows = [{ ...ROW, jobber_access_token_enc: null }] }, "not_connected"],
    ["no shop row", () => { h.rows = [null] }, "not_connected"],
    ["undecryptable token", () => { h.decrypt = () => null }, "not_connected"],
    ["missing expiry", () => { h.rows = [{ ...ROW, jobber_token_expires_at: null }] }, "token_expired"],
    ["bad expiry", () => { h.rows = [{ ...ROW, jobber_token_expires_at: "invalid" }] }, "token_expired"],
    ["expired token", () => { h.rows = [{ ...ROW, jobber_token_expires_at: "2000-01-01T00:00:00Z" }] }, "token_expired"],
    ["credential read error", () => { h.rowErrors = [{ message: "boom" }] }, "check_failed"],
    ["no shop", () => { h.shop = null }, "no_shop"],
    ["different active shop", () => { h.shop = { id: "shop-b", name: "Other" } }, "shop_changed"],
  ] as const)("%s → %s without calling the provider", async (_label, setup, state) => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    setup()
    const r = await checkJobberConnection("shop-a")
    expect(r.state).toBe(state as JobberReadState)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(h.writes).toEqual([])
  })

  it("rejects a blank expected shop id", async () => {
    expect((await checkJobberConnection("")).state).toBe("shop_changed")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("a different account behind the token is a mismatch, not success", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(json({ data: { account: { id: "acct-other" } } }))
    expect((await checkJobberConnection("shop-a")).state).toBe("account_mismatch")
  })

  it.each([
    ["reconnected to another account", { ...ROW, jobber_account_id: "acct-2" }],
    ["token rotated", { ...ROW, jobber_access_token_enc: "enc-new" }],
    ["disconnected", { ...ROW, jobber_access_token_enc: null, jobber_account_id: null }],
    ["row gone", null],
  ])("%s during the read → connection_changed", async (_label, after) => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    h.rows = [{ ...ROW }, after]
    fetchMock.mockResolvedValueOnce(json(OK_BODY))
    expect((await checkJobberConnection("shop-a")).state).toBe("connection_changed")
    expect(h.writes).toEqual([])
  })

  it("a failed re-read after the provider call is not success", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    h.rowErrors = [null, { message: "boom" }]
    fetchMock.mockResolvedValueOnce(json(OK_BODY))
    expect((await checkJobberConnection("shop-a")).state).toBe("check_failed")
  })

  it("never logs tokens, account ids or response bodies", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(json({ errors: [{ message: "Private Customer Ltd" }] }))
    const r = await checkJobberConnection("shop-a")
    expect(r.state).toBe("graphql_error")
    const logged = warn.mock.calls.flat().join(" ")
    expect(logged).toContain("graphql_error")
    expect(logged).not.toContain("Private Customer")
    expect(logged).not.toContain("token:")
    expect(logged).not.toContain("acct-1")
    expect(JSON.stringify(r)).not.toContain("Private Customer")
  })
})

describe("settings UI", () => {
  const at = "2026-12-22T15:00:00Z"
  it("a pass is labelled read-only, not push proof", () => {
    const html = renderToStaticMarkup(
      createElement(JobberCheckResult, {
        result: { state: "connected", shopId: "shop-a", shopName: "Synthetic Shop", checkedAt: at },
      })
    )
    expect(html).toContain("Jobber readable for Synthetic Shop")
    expect(html).toContain("Creating clients and requests still needs separate verification.")
  })

  it.each([
    "no_shop", "shop_changed", "not_connected", "token_expired", "account_mismatch",
    "connection_changed", "permission_denied", "provider_unavailable", "timeout",
    "graphql_error", "invalid_response", "check_failed",
  ] as const)("%s is never shown as readable", (state) => {
    const html = renderToStaticMarkup(
      createElement(JobberCheckResult, { result: { state, shopId: null, shopName: null, checkedAt: at } })
    )
    expect(html).toContain("Jobber access unverified")
    expect(html).not.toContain("Jobber readable")
  })

  it("shows the check button only when connected, keeps Disconnect, and runs nothing on render", () => {
    const props = { shopId: "shop-a", jobberConfigured: true, callbackStatus: null }
    const on = renderToStaticMarkup(
      createElement(JobberSettingsCard, { ...props, initialAccountName: "Synthetic Jobber" })
    )
    expect(on).toContain("Check Jobber connection")
    expect(on).toContain("Disconnect")
    expect(on).not.toContain("data-jobber-read-state")
    const off = renderToStaticMarkup(createElement(JobberSettingsCard, { ...props, initialAccountName: null }))
    expect(off).not.toContain("Check Jobber connection")
    expect(off).toContain("Connect Jobber")
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
