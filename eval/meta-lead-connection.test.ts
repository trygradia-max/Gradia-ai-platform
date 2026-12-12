import { createHmac } from "node:crypto"
import { readFileSync } from "node:fs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/** Owner connection: OAuth state, tenant binding, rollback and webhook batches, on an in-memory table. */
const A = "00000000-0000-4000-8000-00000000000a"
const B = "00000000-0000-4000-8000-00000000000b"
type Row = { page_id: string; shop_id: string; [k: string]: unknown }
const world = vi.hoisted(() => ({
  shop: "", jar: new Map<string, string>(), rows: [] as Record<string, unknown>[], failUpdate: false,
  recorded: [] as Record<string, unknown>[],
  graph: { listMetaPages: vi.fn(), subscribeMetaLeads: vi.fn(), unsubscribeMetaLeads: vi.fn(), exchangeMetaCode: vi.fn() },
  details: vi.fn(),
}))
vi.mock("next/headers", () => ({ cookies: async () => ({
  get: (name: string) => world.jar.has(name) ? { value: world.jar.get(name)! } : undefined,
  set: (c: { name: string; value: string }) => void world.jar.set(c.name, c.value),
  delete: (c: { name: string }) => void world.jar.delete(c.name),
}) }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`) } }))
vi.mock("@/lib/shop", () => ({
  requireShop: async () => ({ id: world.shop, name: "Fixture" }),
  requireUser: async () => ({ id: "user" }),
  listShopsForCurrentUser: async () => [{ id: world.shop, name: "Fixture" }],
}))
vi.mock("@/lib/meta-graph", async (original) => ({ ...(await original<typeof import("@/lib/meta-graph")>()), ...world.graph }))
vi.mock("@/lib/meta-lead-details", () => ({ retrieveMetaLeadDetails: world.details }))
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({
  rpc: async (_: string, args: Record<string, unknown>) => {
    world.recorded.push(args)
    return { error: null, data: { status: "recorded", envelope_id: A, workflow_id: A, transition_id: A, revision: 1, state: "identity_review" } }
  },
  from: () => {
    const filters: [string, unknown][] = []
    let op: "select" | "delete" | "update" = "select", patch: Record<string, unknown> = {}
    const hit = () => world.rows.filter((r) => filters.every(([k, v]) => r[k] === v))
    const run = () => {
      const found = hit()
      if (op === "update") { if (world.failUpdate) return { data: null, error: { code: "x" } }; found.forEach((r) => Object.assign(r, patch)) }
      if (op === "delete") world.rows = world.rows.filter((r) => !found.includes(r))
      return { data: found, error: null }
    }
    const q: Record<string, unknown> = {
      select: () => q, order: () => q, limit: () => q,
      eq: (k: string, v: unknown) => { filters.push([k, v]); return q },
      update: (p: Record<string, unknown>) => { op = "update"; patch = p; return q },
      delete: () => { op = "delete"; return q },
      insert: async (row: Record<string, unknown>) => {
        if (world.rows.some((r) => r.page_id === row.page_id)) return { error: { code: "23505" } }
        world.rows.push({ ...row }); return { error: null }
      },
      maybeSingle: async () => ({ data: hit()[0] ?? null, error: null }),
      then: (done: (r: unknown) => unknown) => done(run()),
    }
    return q
  },
}) }))

import { connectMetaLeadPage, disconnectMetaLeadPage, getMetaLeadAdsState, retryMetaLeadDetails } from "@/app/actions/meta-lead-ads"
import { GET as callback } from "@/app/api/meta-lead-ads/auth/callback/route"
import { GET as start } from "@/app/api/meta-lead-ads/auth/start/route"
import { POST } from "@/app/api/intake/meta-lead-ads/route"
import { stashMetaUserToken } from "@/lib/meta-lead-session"

const page = { id: "77", name: "Fixture Page", token: "fixture-page-token", canAdvertise: true }
const go = async (run: () => Promise<unknown>) => String(await run().then(() => "no redirect", (e: Error) => e.message)).replace("REDIRECT ", "")
const back = (q: string) => go(() => callback(new Request(`https://app.fixture.test/api/meta-lead-ads/auth/callback?${q}`)))

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(world, { shop: A, jar: new Map(), rows: [], failUpdate: false, recorded: [] })
  for (const [k, v] of Object.entries({
    META_APP_ID: "123", META_APP_SECRET: "fixture-app-secret", META_WEBHOOK_VERIFY_TOKEN: "t", ENCRYPTION_KEY: "07".repeat(32),
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SERVICE_ROLE_KEY: "r", GRADIA_DASHBOARD_URL: "https://app.fixture.test",
  })) vi.stubEnv(k, v)
  world.graph.listMetaPages.mockResolvedValue([page])
  world.graph.subscribeMetaLeads.mockResolvedValue(true)
  world.graph.unsubscribeMetaLeads.mockResolvedValue(undefined)
  world.graph.exchangeMetaCode.mockResolvedValue("fixture-user-token")
  world.details.mockResolvedValue("recorded")
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe("signing in with Meta", () => {
  it("round-trips state for the same shop and only opens a page choice", async () => {
    const dialog = new URL(await go(() => start(new Request("https://app.fixture.test/api/meta-lead-ads/auth/start"))))
    expect(dialog.searchParams.get("redirect_uri")).toBe("https://app.fixture.test/api/meta-lead-ads/auth/callback")
    const state = dialog.searchParams.get("state")!
    expect(await back(`code=c&state=${state}`)).toBe("/settings?meta=pick#meta")
    expect(world.rows).toEqual([])
    expect([...world.jar.values()].join()).not.toContain("fixture-user-token")
    const seen = await getMetaLeadAdsState()
    expect(seen.choices).toEqual([{ pageId: "77", name: "Fixture Page", canConnect: true }])
    expect(JSON.stringify(seen)).not.toContain("token")
    // Replaying the same callback finds no state.
    expect(await back(`code=c&state=${state}`)).toBe("/settings?meta=state_mismatch#meta")
  })
  it("refuses forged, missing, or another shop's state before exchanging anything", async () => {
    expect(await back("code=c&state=x")).toContain("state_mismatch")
    world.jar.set("meta_leads_state", `abc.${A}`)
    expect(await back("code=c")).toContain("state_mismatch")
    world.jar.set("meta_leads_state", `abc.${A}`)
    world.shop = B
    expect(await back(`code=c&state=abc.${A}`)).toContain("state_mismatch")
    expect(world.graph.exchangeMetaCode).not.toHaveBeenCalled()
  })
  it("reports a decline or a failed exchange without a choice", async () => {
    world.jar.set("meta_leads_state", `abc.${A}`)
    expect(await back(`error=access_denied&state=abc.${A}`)).toContain("meta=denied")
    world.jar.set("meta_leads_state", `abc.${A}`)
    world.graph.exchangeMetaCode.mockRejectedValueOnce(new Error("down"))
    expect(await back(`code=c&state=abc.${A}`)).toContain("meta=exchange_failed")
    expect((await getMetaLeadAdsState()).choices).toBeNull()
  })
  it("does not start on a deployment without Meta", async () => {
    vi.stubEnv("META_APP_ID", "")
    expect(await go(() => start(new Request("https://app.fixture.test/x")))).toBe("/settings?meta=not_configured#meta")
  })
})

describe("choosing a page", () => {
  const connect = (pageId = "77", confirmed: unknown = true) => connectMetaLeadPage({ pageId, confirmed })
  it("binds a confirmed page to the signing shop with an encrypted token", async () => {
    await stashMetaUserToken(A, "fixture-user-token")
    expect((await connect()).ok).toBe(true)
    expect(world.rows).toEqual([expect.objectContaining({ page_id: "77", shop_id: A, subscription_verified_at: expect.any(String) })])
    expect(String((world.rows[0] as Row).page_token_enc)).not.toContain(page.token)
    expect((await getMetaLeadAdsState()).choices).toBeNull()
  })
  it("needs confirmation, a live sign-in for this shop, and a page the person manages", async () => {
    expect((await connect()).ok).toBe(false)
    await stashMetaUserToken(B, "fixture-user-token")
    expect((await connect()).ok).toBe(false)
    await stashMetaUserToken(A, "fixture-user-token")
    expect((await connect("77", false)).ok).toBe(false)
    expect((await connect("88")).ok).toBe(false)
    world.graph.listMetaPages.mockResolvedValue([{ ...page, canAdvertise: false }])
    expect((await connect()).ok).toBe(false)
    expect(world.rows).toEqual([])
    expect(world.graph.subscribeMetaLeads).not.toHaveBeenCalled()
  })
  it("an expired sign-in is not used", async () => {
    await stashMetaUserToken(A, "fixture-user-token")
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11 * 60_000)
    expect((await connect()).ok).toBe(false)
    expect(world.graph.listMetaPages).not.toHaveBeenCalled()
  })
  it("never takes another shop's page or touches it on Meta", async () => {
    world.rows = [{ page_id: "77", shop_id: B, page_token_enc: "theirs" }]
    await stashMetaUserToken(A, "fixture-user-token")
    expect((await connect()).ok).toBe(false)
    expect(world.rows).toEqual([{ page_id: "77", shop_id: B, page_token_enc: "theirs" }])
    expect(world.graph.subscribeMetaLeads).not.toHaveBeenCalled()
    expect(world.graph.unsubscribeMetaLeads).not.toHaveBeenCalled()
  })
  it.each([
    ["unconfirmed", () => world.graph.subscribeMetaLeads.mockResolvedValue(false)],
    ["Meta failure", () => world.graph.subscribeMetaLeads.mockRejectedValue(new Error("down"))],
    ["failed save", () => { world.failUpdate = true }],
  ])("%s leaves no new binding and undoes the subscription", async (_n, arrange) => {
    arrange()
    await stashMetaUserToken(A, "fixture-user-token")
    expect((await connect()).ok).toBe(false)
    expect(world.rows).toEqual([])
    expect(world.graph.unsubscribeMetaLeads).toHaveBeenCalledOnce()
  })
  it("a failed reconnect keeps the existing connection", async () => {
    world.rows = [{ page_id: "77", shop_id: A, page_token_enc: "old" }]
    world.graph.subscribeMetaLeads.mockResolvedValue(false)
    await stashMetaUserToken(A, "fixture-user-token")
    expect((await connect()).ok).toBe(false)
    expect(world.rows).toEqual([{ page_id: "77", shop_id: A, page_token_enc: "old" }])
    expect(world.graph.unsubscribeMetaLeads).not.toHaveBeenCalled()
  })
  it("disconnects only its own page, and says when Meta did not confirm", async () => {
    await stashMetaUserToken(A, "fixture-user-token")
    await connect()
    world.shop = B
    expect((await disconnectMetaLeadPage({ pageId: "77" })).ok).toBe(false)
    expect(world.rows).toHaveLength(1)
    world.shop = A
    world.graph.unsubscribeMetaLeads.mockRejectedValueOnce(new Error("down"))
    const result = await disconnectMetaLeadPage({ pageId: "77" })
    expect(result.ok).toBe(true)
    expect(result.message).toContain("didn't confirm")
    expect(world.rows).toEqual([])
  })
  it("retries details only for a lead in a shop the person owns", async () => {
    expect((await retryMetaLeadDetails({ shopId: B, workflowId: A })).ok).toBe(false)
    expect((await retryMetaLeadDetails({ shopId: A, workflowId: A })).ok).toBe(false)
    expect(world.details).not.toHaveBeenCalled()
    world.rows = [{ page_id: "77", shop_id: A, workflow_id: B, provider: "meta_lead_ads", received_at: "2026-12-11T10:00:00Z",
      payload: { page_id: "77", form_id: "f1", leadgen_id: "L1", created_time: "1710000001" } }]
    for (const [outcome, ok] of [["recorded", true], ["already_recorded", true], ["not_connected", false], ["failed", false]] as const) {
      world.details.mockResolvedValueOnce(outcome)
      expect((await retryMetaLeadDetails({ shopId: A, workflowId: B })).ok).toBe(ok)
    }
    expect(world.details.mock.calls[0][1]).toEqual({ shopId: A, pageId: "77", formId: "f1", leadgenId: "L1", createdTime: "1710000001", notifiedAt: "2026-12-11T10:00:00Z" })
  })
})

describe("webhook batches across shops", () => {
  const event = (pageId: string, leadgenId: string, shopId?: string) => ({ id: pageId, changes: [{ field: "leadgen", value: { page_id: pageId, leadgen_id: leadgenId, form_id: "f1", created_time: 1710000001, ...(shopId ? { shop_id: shopId } : {}) } }] })
  const post = (entry: unknown[], secret = "fixture-app-secret") => {
    const raw = JSON.stringify({ object: "page", entry })
    return POST(new Request("https://app.fixture.test/api/intake/meta-lead-ads", { method: "POST", body: raw, headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}` } }))
  }
  beforeEach(() => { world.rows = [{ page_id: "a1", shop_id: A }, { page_id: "b1", shop_id: B }] })
  it("records each lead for its own shop and skips a page nobody connected", async () => {
    const response = await post([event("gone", "L0"), event("a1", "L1"), event("b1", "L2")])
    expect(response.status).toBe(200)
    expect(world.recorded.map((r) => [r.p_shop, r.p_event_id])).toEqual([[A, "L1"], [B, "L2"]])
    expect(world.details.mock.calls.map((c) => [c[1].shopId, c[1].leadgenId])).toEqual([[A, "L1"], [B, "L2"]])
  })
  it("refuses everything for a wrong signature, a claimed shop, or only unknown pages", async () => {
    expect((await post([event("a1", "L1")], "other")).status).toBe(401)
    expect((await post([event("a1", "L1"), event("b1", "L2", A)])).status).toBe(403)
    expect((await post([event("gone", "L0")])).status).toBe(404)
    expect(world.recorded).toEqual([])
    expect(world.details).not.toHaveBeenCalled()
  })
  it("a details failure never fails the delivery", async () => {
    world.details.mockRejectedValue(new Error("down"))
    expect((await post([event("a1", "L1")])).status).toBe(200)
  })
})

it("the Meta seam has no messaging, posting or ad-changing call, and tokens stay server-side", () => {
  const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8")
  const graph = read("lib/meta-graph.ts")
  expect([...graph.matchAll(/call\("(POST|DELETE)", ([^,]+)/g)].map((m) => `${m[1]} ${m[2]}`).sort()).toEqual([
    'DELETE `${encodeURIComponent(page.id)}/subscribed_apps`', 'POST "oauth/access_token"', 'POST "oauth/access_token"', "POST path",
  ])
  for (const file of ["components/gradia/meta-lead-ads-card.tsx", "components/gradia/meta-lead-retry.tsx"]) expect(read(file)).not.toMatch(/token|@\/lib\/meta-graph/i)
})
