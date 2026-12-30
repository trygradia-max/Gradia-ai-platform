import { randomBytes } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"

import { challengeFor, digest, ZAPIER_CLIENT_ID } from "@/lib/zapier/connect"
import { INTEGRATION_WITH_SESSION, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"

/** A shop connects Zapier and its other software sends work in, through the real routes. Nothing leaves the machine. */
vi.mock("server-only", () => ({}))
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: () => undefined }))
vi.mock("@/lib/supabase/service", async () => ({ createServiceClient: (await import("./_db")).serviceClient }))
import { GET, POST } from "@/app/api/zapier/[resource]/route"
import { POST as TOKEN } from "@/app/api/zapier/token/route"

const redirect = "https://zapier.com/dashboard/auth/oauth/return/App4321CLIAPI/"
const PASSWORD = "synthetic-Passw0rd!"

describe.skipIf(!INTEGRATION_WITH_SESSION)("a shop's own software, through Zapier", () => {
  let db: SupabaseClient, shop: Seeded, other: Seeded, owner: SupabaseClient, stranger: SupabaseClient, key: string, otherKey: string

  const allow = (as: SupabaseClient, shopId: string, code: string, verifier: string) =>
    as.rpc("allow_app_connection", { p_shop: shopId, p_provider: "zapier", p_code_hash: digest(code), p_challenge: challengeFor(verifier), p_redirect: redirect })
  const redeem = async (code: string, verifier: string, uri = redirect) => {
    const res = await TOKEN(new Request("https://app.example.test/api/zapier/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: ZAPIER_CLIENT_ID, code, code_verifier: verifier, redirect_uri: uri }).toString() }))
    return { status: res.status, key: ((await res.json()) as { access_token?: string }).access_token }
  }
  const fresh = () => ({ code: randomBytes(32).toString("hex"), verifier: randomBytes(32).toString("hex") })
  async function connect(as: SupabaseClient, shopId: string) {
    const { code, verifier } = fresh()
    expect((await allow(as, shopId, code, verifier)).error).toBeNull()
    const got = await redeem(code, verifier)
    expect(got.status).toBe(200)
    return got.key!
  }
  async function send(resource: string, body: Record<string, unknown>, as = key) {
    const res = await POST(new Request(`https://app.example.test/api/zapier/${resource}`, { method: "POST", headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ resource }) })
    return { status: res.status, body: (await res.json()) as { id: string; status: string; message: string } }
  }
  async function read(resource: string, as = key) {
    const res = await GET(new Request(`https://app.example.test/api/zapier/${resource}`, { headers: { authorization: `Bearer ${as}` } }), { params: Promise.resolve({ resource }) })
    return { status: res.status, body: await res.json() }
  }
  const job = async (externalId: string) => (await db.from("appointments").select("*").eq("shop_id", shop.shopId).eq("external_id", externalId)).data!

  beforeAll(async () => {
    vi.stubEnv("ZAPIER_APP_ID", "4321"); vi.stubEnv("ZAPIER_APP_URL", "https://zapier.com/apps/gradia/integrations")
    db = serviceClient()
    shop = await seedShop(db, { password: PASSWORD }); other = await seedShop(db, { password: PASSWORD })
    owner = await ownerSessionClient(shop.email, PASSWORD); stranger = await ownerSessionClient(other.email, PASSWORD)
    expect((await db.from("shops").update({ timezone: "America/Los_Angeles" }).eq("id", shop.shopId)).error).toBeNull()
    key = await connect(owner, shop.shopId); otherKey = await connect(stranger, other.shopId)
  })
  afterAll(async () => { vi.unstubAllEnvs(); for (const s of [shop, other]) if (s) await cleanup(db, s) })

  it("only the owner can allow it, and a code works once, for the sign-in it came from", async () => {
    const a = fresh()
    expect((await allow(stranger, shop.shopId, a.code, a.verifier)).error?.code).toBe("42501")
    expect((await db.rpc("allow_app_connection", { p_shop: shop.shopId, p_provider: "zapier", p_code_hash: digest(a.code), p_challenge: challengeFor(a.verifier), p_redirect: redirect })).error).not.toBeNull()
    expect((await redeem(a.code, a.verifier)).status).toBe(400)

    expect((await allow(owner, shop.shopId, a.code, a.verifier)).error).toBeNull()
    expect((await redeem(a.code, fresh().verifier)).status).toBe(400)
    // The wrong verifier used it up.
    expect((await redeem(a.code, a.verifier)).status).toBe(400)

    const b = fresh()
    expect((await allow(owner, shop.shopId, b.code, b.verifier)).error).toBeNull()
    expect((await redeem(b.code, b.verifier)).status).toBe(200)
    expect((await redeem(b.code, b.verifier)).status).toBe(400)
  })

  it("keeps keys and codes out of every browser, and stores only a digest", async () => {
    for (const table of ["app_connections", "app_connection_codes"]) expect((await owner.from(table).select("*")).error, table).not.toBeNull()
    const rows = (await db.from("app_connections").select("token_hash").eq("shop_id", shop.shopId)).data!
    expect(JSON.stringify(rows)).not.toContain(key)
    expect(rows.map((r) => r.token_hash)).toContain(digest(key))
    expect((await owner.rpc("app_connection_status", { p_shop: shop.shopId, p_provider: "zapier" })).data).toMatchObject({ connected: true })
    expect((await stranger.rpc("app_connection_status", { p_shop: shop.shopId, p_provider: "zapier" })).error?.code).toBe("42501")
  })

  it("a key opens its own shop only", async () => {
    expect((await read("me")).body).toMatchObject({ id: shop.shopId })
    expect((await read("me", otherKey)).body).toMatchObject({ id: other.shopId })
    for (const bad of ["", "nope", `gzk_${"0".repeat(64)}`]) expect((await read("me", bad)).status).toBe(401)
    expect((await read("customers")).status).toBe(404)
  })

  it("a lead becomes one inquiry, however often it is sent, and never comes back out", async () => {
    const lead = { source: "OrbisX", external_id: "L-1", name: "Zed Fictional", phone: "(503) 555-0142", service: "Ceramic coating", message: "Black truck" }
    const first = await send("leads", lead)
    expect(first).toMatchObject({ status: 200, body: { status: "added" } })
    expect(await send("leads", lead)).toMatchObject({ body: { id: first.body.id, status: "already_here" } })
    const envelopes = (await db.from("lead_intake_envelopes").select("channel, payload").eq("shop_id", shop.shopId)).data!
    expect(envelopes).toHaveLength(1)
    expect(envelopes[0].payload).toMatchObject({ display_name: "Zed Fictional", service_text: "Ceramic coating", message: "Black truck\nCame from OrbisX" })
    expect((await db.from("lead_intake_envelopes").select("id").eq("shop_id", other.shopId)).data).toEqual([])

    const workflow = (await db.from("lead_workflows").select("id, revision").eq("id", first.body.id).single()).data!
    expect((await owner.rpc("accept_public_intake_lead", { p_shop: shop.shopId, p_workflow: workflow.id, p_revision: workflow.revision, p_command: crypto.randomUUID() })).error).toBeNull()
    expect((await db.from("leads").insert({ shop_id: shop.shopId, customer_name: "Walk In", phone: "+15035550177", status: "new" })).error).toBeNull()
    expect(((await read("leads")).body as { name: string }[]).map((l) => l.name)).toEqual(["Walk In"])
    expect((await send("leads", { name: "No Contact" })).status).toBe(400)
  })

  it("a customer is matched, never doubled, and never given consent to marketing", async () => {
    const added = await send("customers", { name: "Cora Fictional", email: "cora@example.test", vehicle: "2021 Tesla Model 3", last_visit: "2026-03-04" })
    expect(added).toMatchObject({ status: 200, body: { status: "added" } })
    expect(await send("customers", { name: "Someone Else", email: "CORA@example.test", phone: "503-555-0160", last_visit: "2025-01-01" })).toMatchObject({ body: { id: added.body.id, status: "updated" } })
    const row = (await db.from("customers").select("name, phone, last_service_at").eq("id", added.body.id).single()).data!
    expect(row.name).toBe("Cora Fictional")
    expect(row.phone).toContain("5035550160")
    expect(row.last_service_at.slice(0, 10)).toBe("2026-03-04")
    expect((await db.from("vehicles").select("make").eq("customer_id", added.body.id)).data).toEqual([{ make: "Tesla" }])
    expect((await db.from("customer_channel_permissions").select("*").eq("customer_id", added.body.id)).data).toEqual([])
    const second = await send("customers", { name: "Dee Fictional", email: "dee@example.test" })
    expect(second.status).toBe(200)
    expect((await send("customers", { email: "dee@example.test", phone: "503-555-0160" })).status).toBe(409)
  })

  it("a job is one row through its whole life, on the shop's own clock", async () => {
    const base = { source: "Urable", external_id: "J-1", name: "Finn Fictional", phone: "503-555-0190", service: "Full Detail", price: "$250.00" }
    const added = await send("jobs", { ...base, starts_at: "2026-11-10T09:00", ends_at: "2026-11-10T12:00" })
    expect(added).toMatchObject({ status: 200, body: { status: "added" } })
    let [row] = await job("J-1")
    expect(row).toMatchObject({ scheduled_at: "2026-11-10T17:00:00+00:00", duration_minutes: 180, status: "booked", quoted_amount_cents: 25000, internal_note: "Came from Urable" })

    expect(await send("jobs", { ...base, starts_at: "2026-11-11T09:00:00-08:00", status: "Completed" })).toMatchObject({ body: { id: added.body.id, status: "updated" } })
    const rows = await job("J-1")
    expect(rows).toHaveLength(1); [row] = rows
    expect(row).toMatchObject({ status: "completed", scheduled_at: "2026-11-11T17:00:00+00:00" })
    expect((await db.from("customers").select("last_service_at").eq("id", row.customer_id).single()).data!.last_service_at.slice(0, 10)).toBe("2026-11-11")
    // No "job done" event, so no thank-you or review request follows from Gradia.
    expect((await db.from("interactions").select("id").eq("shop_id", shop.shopId)).data).toEqual([])
    expect((await db.from("pending_actions").select("id").eq("shop_id", shop.shopId)).data).toEqual([])
    expect((await read("bookings")).body).toEqual([])

    expect((await send("jobs", { ...base, status: "Cancelled" })).status).toBe(200)
    expect(await job("J-1")).toEqual([])
    expect((await send("jobs", { ...base, external_id: "J-2", starts_at: "next Tuesday" })).status).toBe(400)
    expect((await send("jobs", { ...base, external_id: undefined, starts_at: "2026-11-10T09:00" })).status).toBe(400)
  })

  it("two deliveries at the same moment still make one job, and the same id in another shop is its own", async () => {
    const same = { source: "Urable", external_id: "J-9", name: "Gus Fictional", phone: "503-555-0199", starts_at: "2027-02-01T09:00" }
    const results = await Promise.all([1, 2, 3].map(() => send("jobs", same)))
    expect(results.filter((r) => r.status === 200).length).toBeGreaterThan(0)
    expect(await job("J-9")).toHaveLength(1)
    expect((await send("jobs", same, otherKey)).body.status).toBe("added")
    expect(await job("J-9")).toHaveLength(1)
  })

  it("Disconnect closes every key at once", async () => {
    expect((await stranger.rpc("disconnect_app", { p_shop: shop.shopId, p_provider: "zapier" })).error?.code).toBe("42501")
    expect((await read("me")).status).toBe(200)
    expect((await owner.rpc("disconnect_app", { p_shop: shop.shopId, p_provider: "zapier" })).error).toBeNull()
    expect((await read("me")).status).toBe(401)
    expect((await read("me", otherKey)).status).toBe(200)
  })
})
