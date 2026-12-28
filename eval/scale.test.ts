import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
import { streamOneTurn } from "@/lib/bi-agent"
import { isOverCreditLimit } from "@/lib/credits"
import { PACKAGES } from "@/lib/packages"
import { allRows, eachLimit, rotate } from "@/lib/scale"
import { STRINGS } from "@/lib/strings"

/** Answers like Supabase: never more than 1,000 rows, whatever is asked for. */
const db = (tables: Record<string, unknown[]>) => ({
  from(table: string) {
    let window: [number, number] = [0, 999]
    const q: Record<string, unknown> = {}
    for (const m of ["select", "eq", "gte", "order"]) q[m] = () => q
    q.range = (a: number, b: number) => ((window = [a, Math.min(b, a + 999)]), q)
    q.then = (done: (r: unknown) => unknown) => done({ data: (tables[table] ?? []).slice(window[0], window[1] + 1), error: null })
    return q
  },
}) as never

describe("many shops, many rows", () => {
  it("still stops a shop that is over its credits after 1,000 messages", async () => {
    const shop = { id: "s", plan: "active", tier: "core", credit_period_start: "2026-12-01" } as never
    const used = (n: number) => db({ usage_events: Array.from({ length: n }, () => ({ credits: 1 })) })
    expect(await isOverCreditLimit(used(PACKAGES.core.credits - 1), shop)).toBe(false)
    expect(await isOverCreditLimit(used(PACKAGES.core.credits + 50), shop)).toBe(true)
  })
  it("a page that fails fails the whole total", async () => {
    let n = 0
    const r = await allRows(async () => (n++ === 0 ? { data: Array(1000).fill(1), error: null } : { data: null, error: { message: "down" } }))
    expect(r).toEqual({ data: null, error: { message: "down" } })
  })
  it("works a few at a time, in full, and never past the limit", async () => {
    let now = 0, most = 0
    const seen: number[] = []
    const left = await eachLimit([1, 2, 3, 4, 5, 6, 7], 3, async (i) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 2)); seen.push(i); now-- })
    expect([left, most, seen.sort()]).toEqual([0, 3, [1, 2, 3, 4, 5, 6, 7]])
    expect(await eachLimit([1, 2, 3], 2, async () => {}, 0)).toBe(3)
  })
  it("gives a different shop the first turn each run", () => {
    expect(rotate(["a", "b", "c"], 4)).toEqual(["b", "c", "a"])
    expect(rotate([], 4)).toEqual([])
  })
})

describe("the shared AI account is busy", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); vi.restoreAllMocks() })
  const ask = async (...replies: Response[]) => {
    vi.useFakeTimers(); vi.stubEnv("ANTHROPIC_API_KEY", "test"); vi.spyOn(console, "error").mockImplementation(() => {})
    const fetch = vi.fn(async () => replies.shift()!)
    vi.stubGlobal("fetch", fetch)
    const done = (async () => { for await (const _ of streamOneTurn([], [] as never, [] as never)) void _; return "answered" })().catch((e: Error) => e.message)
    await vi.runAllTimersAsync()
    return { said: await done, calls: fetch.mock.calls.length }
  }
  const busy = (retry?: string) => new Response("provider detail", { status: 429, headers: retry ? { "retry-after": retry } : {} })
  it("waits and asks again", async () => {
    expect(await ask(busy("1"), new Response("", { status: 200 }))).toEqual({ said: "answered", calls: 2 })
  })
  it("gives up in plain words, never the provider's", async () => {
    expect(await ask(busy(), busy(), busy())).toEqual({ said: STRINGS.errors.aiBusy, calls: 3 })
    expect(await ask(busy("3600"))).toEqual({ said: STRINGS.errors.aiBusy, calls: 1 })
    expect(await ask(new Response("key", { status: 401 }))).toEqual({ said: STRINGS.errors.aiUnavailable, calls: 1 })
  })
})
