import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Synthetic data only. No network: every fetch is a local stub.
const KEY = "urk_SyntheticKey-123.abc~XYZ"

type ShopRow = { id: string; owner_id: string }
const h = vi.hoisted(() => ({
  features: { customerRecovery: true },
  user: { id: "user-a" } as { id: string } | null,
  shop: { id: "shop-a", name: "Synthetic A" } as { id: string; name: string } | null,
  shops: [] as ShopRow[],
  shopQueries: [] as [string, unknown][][],
  access: { ok: true } as { ok: true } | { ok: false; status: number; reason: string },
  rateAllowed: true,
  rateCalls: [] as { shopId: string; bucket: string }[],
  authCalls: 0,
}))

vi.mock("server-only", () => ({}))
vi.mock("next/navigation", () => ({
  unstable_rethrow: (err: unknown) => {
    if ((err as { digest?: string } | null)?.digest?.startsWith("NEXT_REDIRECT")) throw err
  },
}))
vi.mock("@/lib/features", () => ({ FEATURES: h.features }))
vi.mock("@/lib/shop", () => ({
  requireUser: async () => {
    h.authCalls += 1
    if (!h.user) throw Object.assign(new Error("redirect"), { digest: "NEXT_REDIRECT;replace;/login;307;" })
    return h.user
  },
  getOptionalShop: async () => h.shop,
}))
vi.mock("@/lib/supabase/server", () => ({
  // Read-only stand-in: only select/eq/maybeSingle exist, so any write would throw.
  createClient: async () => ({
    from(table: string) {
      expect(table).toBe("shops")
      const filters: [string, unknown][] = []
      const chain = {
        select: () => chain,
        eq: (col: string, v: unknown) => (filters.push([col, v]), chain),
        maybeSingle: async () => {
          h.shopQueries.push([...filters])
          const row = h.shops.find((s) => filters.every(([c, v]) => (s as Record<string, unknown>)[c] === v))
          return { data: row ? { id: row.id } : null, error: null }
        },
      }
      return chain
    },
  }),
}))
vi.mock("@/lib/credits", () => ({
  loadShopCreditFields: async (_s: unknown, shopId: string) => ({ id: shopId, plan: "pilot", credit_period_start: null }),
  checkFeatureAccess: async () => h.access,
}))
vi.mock("@/lib/rate-limit", () => ({
  enforceRateLimit: async (shopId: string, bucket: string) => {
    h.rateCalls.push({ shopId, bucket })
    return { allowed: h.rateAllowed, remaining: 0, resetInSeconds: 60 }
  },
}))

import { previewUrableCustomers } from "@/app/actions/preview-urable"
import { quoteInternalCsvField } from "@/lib/csv"
import { parseCsv } from "@/lib/recovery/parse-contacts"
import { applyMapping, autoMapColumns, detectHeaderRow } from "@/lib/recovery/structured-csv"
import {
  fetchUrableCustomerPreview,
  isValidUrableApiKey,
  URABLE_ERRORS,
  URABLE_PREVIEW_CSV_HEADER,
} from "@/lib/urable-preview"

// --- fetch stub ---------------------------------------------------------------

type Call = { url: string; init: RequestInit }
let calls: Call[] = []
let responder: (call: Call, index: number) => Response | Promise<Response> = () => json({ success: true, data: [] })

const fakeFetch = vi.fn(async (input: string, init: RequestInit) => {
  const call = { url: String(input), init }
  calls.push(call)
  return responder(call, calls.length - 1)
})

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })
}

function customer(i: number, extra: Record<string, unknown> = {}) {
  return {
    id: `cus_${i}`,
    firstName: `First${i}`,
    lastName: `Last${i}`,
    emails: [{ value: `c${i}@example.test`, label: "home" }],
    phoneNumbers: [{ value: `+1 (555) 01${String(i % 100).padStart(2, "0")}-000`, label: "mobile" }],
    ...extra,
  }
}

function page(start: number, n: number) {
  return { success: true, data: Array.from({ length: n }, (_, k) => customer(start + k)) }
}

/** Serves full pages of 100 by cursor, `total` customers overall. */
function paged(total: number) {
  return (call: Call) => {
    const after = new URL(call.url).searchParams.get("startAfter")
    const start = after ? Number(after.replace("cus_", "")) + 1 : 0
    return json(page(start, Math.max(0, Math.min(100, total - start))))
  }
}

const consoleSpies: ReturnType<typeof vi.spyOn>[] = []

beforeEach(() => {
  h.features.customerRecovery = true
  h.user = { id: "user-a" }
  h.shop = { id: "shop-a", name: "Synthetic A" }
  h.shops = [
    { id: "shop-a", owner_id: "user-a" },
    { id: "shop-b", owner_id: "user-b" },
  ]
  h.shopQueries = []
  h.access = { ok: true }
  h.rateAllowed = true
  h.rateCalls = []
  h.authCalls = 0
  calls = []
  responder = () => json(page(0, 3))
  fakeFetch.mockClear()
  vi.stubGlobal("fetch", fakeFetch)
  vi.stubEnv("GRADIA_URABLE_IMPORT_ENABLED", "true")
  for (const m of ["log", "info", "warn", "error", "debug"] as const) consoleSpies.push(vi.spyOn(console, m))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  while (consoleSpies.length) consoleSpies.pop()!.mockRestore()
})

function expectNoLeak(result: unknown) {
  expect(JSON.stringify(result)).not.toContain(KEY)
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled()
}

const lib = (overrides: Parameters<typeof fetchUrableCustomerPreview>[1] = {}) =>
  fetchUrableCustomerPreview(KEY, { fetchImpl: fakeFetch, ...overrides })

// --- action: gates and authority ---------------------------------------------------

describe("previewUrableCustomers gates", () => {
  it("fails closed when customerRecovery is off, before auth or network", async () => {
    h.features.customerRecovery = false
    expect(await previewUrableCustomers("shop-a", KEY)).toEqual({ ok: false, error: URABLE_ERRORS.disabled })
    expect(h.authCalls).toBe(0)
    expect(calls).toEqual([])
  })

  it.each([undefined, "", "1", "TRUE", "yes"])("fails closed when GRADIA_URABLE_IMPORT_ENABLED is %s", async (value) => {
    vi.stubEnv("GRADIA_URABLE_IMPORT_ENABLED", value as string)
    expect(await previewUrableCustomers("shop-a", KEY)).toEqual({ ok: false, error: URABLE_ERRORS.disabled })
    expect(h.authCalls).toBe(0)
    expect(calls).toEqual([])
  })

  it("signed out: the login redirect propagates and nothing is fetched", async () => {
    h.user = null
    await expect(previewUrableCustomers("shop-a", KEY)).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") })
    expect(calls).toEqual([])
  })
})

describe("previewUrableCustomers authority: only the owner's active shop", () => {
  it("the owner of the session shop gets a preview, after an explicit owner_id read", async () => {
    const result = await previewUrableCustomers("shop-a", KEY)
    expect(result).toMatchObject({ ok: true, count: 3, limited: false })
    expect(h.shopQueries[0]).toEqual([
      ["id", "shop-a"],
      ["owner_id", "user-a"],
    ])
    expect(h.rateCalls).toEqual([{ shopId: "shop-a", bucket: "urable_preview" }])
    expect(calls).toHaveLength(1)
    expectNoLeak(result)
  })

  it("an expected shop that is not the session shop is refused before any read, limit or fetch", async () => {
    for (const expected of ["shop-b", "", "SHOP-A", "shop-a "]) {
      expect(await previewUrableCustomers(expected, KEY)).toEqual({ ok: false, error: URABLE_ERRORS.shopChanged })
    }
    expect(h.shopQueries).toEqual([])
    expect(h.rateCalls).toEqual([])
    expect(calls).toEqual([])
  })

  it("a user who does not own the resolved shop is refused by the owner_id read", async () => {
    h.user = { id: "user-b" } // session shop is shop-a, owned by user-a
    expect(await previewUrableCustomers("shop-a", KEY)).toEqual({ ok: false, error: URABLE_ERRORS.ownerOnly })
    expect(h.shopQueries[0]).toContainEqual(["owner_id", "user-b"])
    expect(h.rateCalls).toEqual([])
    expect(calls).toEqual([])
  })

  it("no owned shop is refused", async () => {
    h.shop = null
    expect(await previewUrableCustomers("shop-a", KEY)).toEqual({ ok: false, error: URABLE_ERRORS.ownerOnly })
    expect(calls).toEqual([])
  })

  it("keeps the import route's plan/credit access check", async () => {
    h.access = { ok: false, status: 402, reason: "Your Gradia plan is inactive." }
    expect(await previewUrableCustomers("shop-a", KEY)).toEqual({ ok: false, error: "Your Gradia plan is inactive." })
    expect(h.rateCalls).toEqual([])
    expect(calls).toEqual([])
  })

  it("rate limited: no fetch", async () => {
    h.rateAllowed = false
    expect(await previewUrableCustomers("shop-a", KEY)).toEqual({ ok: false, error: URABLE_ERRORS.rateLimited })
    expect(calls).toEqual([])
  })

  it("an invalid key is refused without spending the rate limit or fetching", async () => {
    for (const bad of ["", " ", "a b", "key\n", "ключ", "x".repeat(513), 42 as unknown as string]) {
      expect(await previewUrableCustomers("shop-a", bad)).toEqual({ ok: false, error: URABLE_ERRORS.invalidKey })
    }
    expect(h.rateCalls).toEqual([])
    expect(calls).toEqual([])
  })
})

describe("credential handling", () => {
  it("sends the key only as a Bearer header to the official endpoint, GET, no-store, no redirects", async () => {
    responder = paged(250)
    await previewUrableCustomers("shop-a", KEY)
    expect(calls).toHaveLength(3)
    for (const { url, init } of calls) {
      const u = new URL(url)
      expect(`${u.origin}${u.pathname}`).toBe("https://app.urable.com/api/v1/customers")
      expect(u.searchParams.get("limit")).toBe("100")
      expect(url).not.toContain(KEY)
      expect(init.method).toBe("GET")
      expect(init.body).toBeUndefined()
      expect(init.redirect).toBe("manual")
      expect(init.cache).toBe("no-store")
      expect(init.signal).toBeInstanceOf(AbortSignal)
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`)
    }
  })

  it.each([
    ["401", () => json({ success: false, error: `bad key ${KEY}` }, 401)],
    ["403", () => json({ error: KEY }, 403)],
    ["429", () => json({ error: KEY }, 429)],
    ["500", () => json({ error: KEY }, 500)],
    ["malformed", () => json(`{"success":true,"data":"${KEY}"}`)],
    ["throw", () => Promise.reject(new Error(`connect failed Authorization: Bearer ${KEY}`))],
  ])("no key in the result or logs on %s", async (_label, respond) => {
    responder = respond
    const result = await previewUrableCustomers("shop-a", KEY)
    expect(result.ok).toBe(false)
    expectNoLeak(result)
  })

  it("the success payload carries no key and only the four columns", async () => {
    const result = await previewUrableCustomers("shop-a", KEY)
    expectNoLeak(result)
    expect(Object.keys(result).sort()).toEqual(["count", "csv", "limited", "ok"])
  })
})

// --- lib: status, parsing, bounds ---------------------------------------------------

describe("Urable responses", () => {
  it.each([
    [401, URABLE_ERRORS.rejectedKey],
    [403, URABLE_ERRORS.wrongScope],
    [429, URABLE_ERRORS.providerBusy],
    [500, URABLE_ERRORS.unavailable],
    [404, URABLE_ERRORS.unavailable],
  ])("status %i → safe message", async (status, message) => {
    responder = () => json({ success: false }, status)
    expect(await lib()).toEqual({ ok: false, error: message })
  })

  it("never follows a redirect", async () => {
    responder = () => new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } })
    expect(await lib()).toEqual({ ok: false, error: URABLE_ERRORS.unavailable })
    expect(calls).toHaveLength(1)
  })

  it("a network failure is a safe message", async () => {
    responder = () => Promise.reject(new TypeError("fetch failed"))
    expect(await lib()).toEqual({ ok: false, error: URABLE_ERRORS.unavailable })
  })

  const malformed: [string, () => Response][] = [
    ["empty body", () => new Response("", { status: 200 })],
    ["whitespace body", () => new Response("  \n", { status: 200 })],
    ["not JSON", () => new Response("<html>login</html>", { status: 200 })],
    ["invalid UTF-8", () => new Response(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), { status: 200 })],
    ["null", () => json("null")],
    ["array", () => json([])],
    ["success false", () => json({ success: false, data: [] })],
    ["success string", () => json({ success: "true", data: [] })],
    ["data missing", () => json({ success: true })],
    ["data object", () => json({ success: true, data: {} })],
    ["customer null", () => json({ success: true, data: [null] })],
    ["id missing", () => json({ success: true, data: [{ firstName: "A" }] })],
    ["id number", () => json({ success: true, data: [{ id: 7 }] })],
    ["id blank", () => json({ success: true, data: [{ id: "  " }] })],
    ["name number", () => json({ success: true, data: [{ id: "a", firstName: 5 }] })],
    ["emails object", () => json({ success: true, data: [{ id: "a", emails: { value: "x@y.z" } }] })],
    ["phone value number", () => json({ success: true, data: [{ id: "a", phoneNumbers: [{ value: 5551234 }] }] })],
    ["label number", () => json({ success: true, data: [{ id: "a", emails: [{ value: "x@y.z", label: 1 }] }] })],
    ["duplicate id in page", () => json({ success: true, data: [customer(1), customer(1)] })],
    ["more rows than requested", () => json(page(0, 101))],
  ]
  it.each(malformed)("fails closed on %s", async (_label, respond) => {
    responder = respond
    expect(await lib()).toEqual({ ok: false, error: URABLE_ERRORS.malformed })
  })

  it("accepts null optional fields", async () => {
    responder = () => json({ success: true, data: [{ id: "a", name: null, firstName: "Ann", lastName: null, emails: null, phoneNumbers: null }] })
    expect(await lib()).toMatchObject({ ok: true, count: 1 })
  })

  it("an empty customer list is a plain message, not an empty CSV", async () => {
    responder = () => json({ success: true, data: [] })
    expect(await lib()).toEqual({ ok: false, error: URABLE_ERRORS.empty })
  })

  it("rejects an oversized declared body", async () => {
    responder = () => json(page(0, 1), 200, { "content-length": String(50 * 1024 * 1024) })
    expect(await lib()).toEqual({ ok: false, error: URABLE_ERRORS.tooLarge })
  })

  it("rejects an oversized streamed body without reading it all", async () => {
    let pulled = 0
    responder = () =>
      new Response(
        new ReadableStream({
          pull(c) {
            pulled += 1
            c.enqueue(new Uint8Array(1024 * 1024).fill(0x20))
          },
        }),
        { status: 200 }
      )
    expect(await lib()).toEqual({ ok: false, error: URABLE_ERRORS.tooLarge })
    expect(pulled).toBeLessThan(6)
  })

  it("times out when the response never arrives", async () => {
    responder = () => new Promise<Response>(() => {})
    expect(await lib({ pageTimeoutMs: 20 })).toEqual({ ok: false, error: URABLE_ERRORS.timeout })
  })

  it("the timeout covers a stalled body", async () => {
    responder = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('{"success":true,'))
          },
        }),
        { status: 200 }
      )
    expect(await lib({ pageTimeoutMs: 20 })).toEqual({ ok: false, error: URABLE_ERRORS.timeout })
  })

  it("the overall deadline bounds the whole preview", async () => {
    responder = (_c, i) => (i === 0 ? json(page(0, 100)) : new Promise<Response>(() => {}))
    expect(await lib({ pageTimeoutMs: 10_000, totalTimeoutMs: 30 })).toEqual({ ok: false, error: URABLE_ERRORS.timeout })
  })
})

describe("pagination", () => {
  it("stops after a short page", async () => {
    responder = paged(130)
    expect(await lib()).toMatchObject({ ok: true, count: 130, limited: false })
    expect(calls).toHaveLength(2)
    expect(new URL(calls[0].url).searchParams.has("startAfter")).toBe(false)
    expect(new URL(calls[1].url).searchParams.get("startAfter")).toBe("cus_99")
  })

  it("a full page followed by an empty page is complete, not limited", async () => {
    responder = paged(100)
    expect(await lib()).toMatchObject({ ok: true, count: 100, limited: false })
    expect(calls).toHaveLength(2)
  })

  it("caps at 5 pages / 500 customers and reports limited", async () => {
    responder = paged(10_000)
    const result = await lib()
    expect(result).toMatchObject({ ok: true, count: 500, limited: true })
    expect(calls).toHaveLength(5)
    expect(calls.map((c) => new URL(c.url).searchParams.get("startAfter"))).toEqual([null, "cus_99", "cus_199", "cus_299", "cus_399"])
  })

  it("exactly 500 customers stops at the cap", async () => {
    responder = paged(500)
    expect(await lib()).toMatchObject({ ok: true, count: 500, limited: true })
    expect(calls).toHaveLength(5)
  })

  it("rejects a repeated page", async () => {
    responder = () => json(page(0, 100))
    expect(await lib()).toEqual({ ok: false, error: URABLE_ERRORS.repeated })
    expect(calls).toHaveLength(2)
  })

  it("rejects a page that overlaps an earlier one", async () => {
    responder = (_c, i) => json(i === 0 ? page(0, 100) : page(99, 100))
    expect(await lib()).toEqual({ ok: false, error: URABLE_ERRORS.repeated })
  })

  it("encodes a cursor id safely in the official URL", async () => {
    const odd = "id&limit=1000#x"
    responder = (_c, i) =>
      json(i === 0 ? { success: true, data: [...page(0, 99).data, customer(999, { id: odd })] } : { success: true, data: [] })
    await lib()
    const second = new URL(calls[1].url)
    expect(second.origin).toBe("https://app.urable.com")
    expect(second.searchParams.get("startAfter")).toBe(odd)
    expect(second.searchParams.getAll("limit")).toEqual(["100"])
  })
})

// --- CSV contract ----------------------------------------------------------------------

describe("preview CSV", () => {
  it("validates keys: printable ASCII, no whitespace, 1–512", () => {
    expect(isValidUrableApiKey("a")).toBe(true)
    expect(isValidUrableApiKey("!".repeat(512))).toBe(true)
    for (const bad of ["", "x".repeat(513), "a b", "a\tb", "\u00e9", "a\u0000", null, undefined, 1]) {
      expect(isValidUrableApiKey(bad)).toBe(false)
    }
  })

  it("escapes quotes, commas and newlines per RFC 4180 and round-trips through the parser", () => {
    const values = ['He said "hi", then left', "line1\nline2", "+1 555 0100", "plain", ""]
    const line = values.map(quoteInternalCsvField).join(",")
    expect(parseCsv(`${line}\n`)).toEqual([values])
  })

  it("feeds the existing structured_csv mapping: names, + phones, alternates, Urable source, no notes", async () => {
    responder = () =>
      json({
        success: true,
        data: [
          {
            id: "a",
            firstName: 'Ann "AJ"',
            lastName: "O'Neil, Jr.",
            emails: [
              { value: "ann@example.test", label: "home" },
              { value: "ANN@example.test" },
              { value: "ann.work+promo@example.test", label: "work" },
            ],
            phoneNumbers: [{ value: "+1 (555) 010-0001" }, { value: "+44 20 7946 0000", label: "office" }],
            notes: "VIP — never share",
            tags: ["whale"],
            totalSpent: 12345,
            lifetimeValue: 999,
          },
          { id: "b", name: "Multi\nLine\r\nName", firstName: "ignored" },
          { id: "c", emails: [{ value: "only@example.test" }] },
          { id: "d", phoneNumbers: [{ value: "+1 555 010 0002; +1 555 010 0003" }] },
          { id: "e" },
        ],
      })
    const result = await lib()
    if (!result.ok) throw new Error(result.error)
    expect(result.count).toBe(3) // d's only value can't be carried in one cell; e has nothing
    expect(result.csv.startsWith(`${URABLE_PREVIEW_CSV_HEADER}\r\n`)).toBe(true)
    for (const banned of ["VIP", "whale", "12345", "999", "ignored"]) expect(result.csv).not.toContain(banned)

    const rows = parseCsv(result.csv)
    const headerRow = detectHeaderRow(rows)
    expect(headerRow).toBe(0)
    const mapping = autoMapColumns(rows, headerRow)
    expect(mapping.columns.map((c) => c.role)).toEqual(["name", "phone", "email", "source"])
    const records = applyMapping(rows, mapping)
    expect(records).toHaveLength(3)
    expect(records[0]).toMatchObject({
      name: `Ann "AJ" O'Neil, Jr.`,
      phones: ["+15550100001", "+442079460000"],
      emails: ["ann@example.test", "ann.work+promo@example.test"],
      source: "Urable",
      notes: [],
    })
    expect(records[1]).toMatchObject({ name: "Multi Line Name", phones: [], emails: [], source: "Urable" })
    expect(records[2]).toMatchObject({ name: null, emails: ["only@example.test"], source: "Urable" })
  })
})
