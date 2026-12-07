import { spawnSync } from "node:child_process"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"

// The shop's canonical time zone (shops.timezone) is changed by the owner only,
// through saveShopTimeZone with the REAL shop resolver (@/lib/shop) and a REAL
// signed-in session, so RLS and the resolver decide the shop, never the input.
// Disposable local stack only; nothing leaves the machine.
const h = vi.hoisted(() => ({ client: null as unknown, pinned: undefined as string | undefined }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3000" }),
  cookies: async () => ({ get: () => (h.pinned ? { value: h.pinned } : undefined), set: vi.fn() }),
}))
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`) } }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.client }))
import { saveShopTimeZone } from "@/app/actions/shop-time-zone"
import { formatTime, shopDate, zonedTimeToInstant } from "@/lib/shop-day"

const PASSWORD = "Synthetic-password-123!"
const LA = "America/Los_Angeles"
const NY = "America/New_York"

describe.skipIf(!INTEGRATION_WITH_SESSION)("shop time zone authority (real RLS, real sessions)", () => {
  let db: SupabaseClient
  let a: Seeded
  let b: Seeded
  let managerId = ""
  let managerEmail = ""
  let ownerA: SupabaseClient
  let ownerB: SupabaseClient
  let manager: SupabaseClient
  const apptIds: string[] = []

  const row = async (shopId: string) =>
    (await db.from("shops").select("timezone, settings, quiet_hours_start, quiet_hours_end").eq("id", shopId).single()).data as {
      timezone: string
      settings: Record<string, { zone?: string; at?: string }> | null
      quiet_hours_start: number
      quiet_hours_end: number
    }
  const asUser = (client: SupabaseClient, pinned?: string) => {
    h.client = client
    h.pinned = pinned
  }

  beforeAll(async () => {
    db = serviceClient()
    a = await seedShop(db, { password: PASSWORD })
    b = await seedShop(db, { password: PASSWORD })
    managerEmail = `int-mgr-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`
    const created = await db.auth.admin.createUser({ email: managerEmail, email_confirm: true, password: PASSWORD })
    if (created.error || !created.data.user) throw new Error(`manager createUser: ${created.error?.message}`)
    managerId = created.data.user.id
    // A manager with every grant still holds no shop-wide rule authority.
    const membership = await db.from("shop_memberships").upsert(
      { shop_id: a.shopId, user_id: managerId, role: "manager", capabilities: ["crm.read", "approvals.messages", "notes.write"], active: true, display_name: "Synthetic manager" },
      { onConflict: "shop_id,user_id" }
    )
    if (membership.error) throw new Error(`manager membership: ${membership.error.message}`)
    // Two appointments whose exact instants must survive any zone change.
    const appts = await db.from("appointments").insert([
      { shop_id: a.shopId, scheduled_at: "2026-12-03T07:30:00.000Z", duration_minutes: 60, service_name: "Synthetic late job" },
      { shop_id: a.shopId, scheduled_at: "2026-03-08T10:30:00.000Z", duration_minutes: 90, service_name: "Synthetic DST job" },
    ]).select("id")
    if (appts.error) throw new Error(`appointments: ${appts.error.message}`)
    apptIds.push(...(appts.data ?? []).map((r) => r.id as string))
    ownerA = await ownerSessionClient(a.email, PASSWORD)
    ownerB = await ownerSessionClient(b.email, PASSWORD)
    manager = await ownerSessionClient(managerEmail, PASSWORD)
  }, 60_000)

  afterAll(async () => {
    if (!db) return
    if (apptIds.length) await db.from("appointments").delete().in("id", apptIds)
    if (managerId) {
      await db.from("shop_memberships").delete().eq("user_id", managerId)
      await db.auth.admin.deleteUser(managerId)
    }
    if (a) await cleanup(db, a)
    if (b) await cleanup(db, b)
  })

  it("a new shop starts at the column default and reads as unconfirmed", async () => {
    const r = await row(a.shopId)
    expect(r.timezone).toBe(NY)
    expect(r.settings?.timezone_confirmed).toBeUndefined()
  })

  it("the owner changes it; only timezone and the marker move, and no appointment instant changes", async () => {
    const before = (await db.from("appointments").select("id, scheduled_at, duration_minutes").in("id", apptIds).order("scheduled_at")).data
    const quiet = await row(a.shopId)
    asUser(ownerA)
    expect(await saveShopTimeZone({ timezone: LA, expected: NY })).toEqual({ ok: true, timezone: LA, unchanged: false })
    const after = await row(a.shopId)
    expect(after.timezone).toBe(LA)
    expect(after.settings?.timezone_confirmed?.zone).toBe(LA)
    expect([after.quiet_hours_start, after.quiet_hours_end]).toEqual([quiet.quiet_hours_start, quiet.quiet_hours_end])
    expect((await db.from("appointments").select("id, scheduled_at, duration_minutes").in("id", apptIds).order("scheduled_at")).data).toEqual(before)
  })

  it("a replay writes nothing (the confirmation time is unchanged)", async () => {
    const at = (await row(a.shopId)).settings?.timezone_confirmed?.at
    asUser(ownerA)
    expect(await saveShopTimeZone({ timezone: LA, expected: LA })).toEqual({ ok: true, timezone: LA, unchanged: true })
    expect((await row(a.shopId)).settings?.timezone_confirmed?.at).toBe(at)
  })

  it("concurrent double submits of one zone all succeed and leave one consistent row", async () => {
    asUser(ownerA)
    const results = await Promise.all(Array.from({ length: 4 }, () => saveShopTimeZone({ timezone: "America/Denver", expected: LA })))
    expect(results.every((r) => r.ok)).toBe(true)
    expect(results.filter((r) => r.ok && !r.unchanged).length).toBeGreaterThanOrEqual(1)
    const r = await row(a.shopId)
    expect(r.timezone).toBe("America/Denver")
    expect(r.settings?.timezone_confirmed?.zone).toBe("America/Denver")
  })

  it("two tabs racing to different zones: exactly one wins, the other is told to refresh", async () => {
    asUser(ownerA)
    const results = await Promise.all([
      saveShopTimeZone({ timezone: "America/Chicago", expected: "America/Denver" }),
      saveShopTimeZone({ timezone: "America/Phoenix", expected: "America/Denver" }),
    ])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    const winner = results.find((r) => r.ok) as { timezone: string }
    const r = await row(a.shopId)
    expect(r.timezone).toBe(winner.timezone)
    expect(r.settings?.timezone_confirmed?.zone).toBe(winner.timezone)
  })

  it("an invalid zone is refused and changes nothing", async () => {
    const before = await row(a.shopId)
    asUser(ownerA)
    for (const zone of ["Mars/Olympus", "EST", "Etc/GMT+5"]) {
      expect((await saveShopTimeZone({ timezone: zone, expected: before.timezone })).ok).toBe(false)
    }
    expect(await row(a.shopId)).toEqual(before)
  })

  it("another owner pinning shop A in the cookie changes only their own shop", async () => {
    const aBefore = await row(a.shopId)
    asUser(ownerB, a.shopId)
    expect(await saveShopTimeZone({ timezone: "Pacific/Honolulu", expected: NY })).toEqual({ ok: true, timezone: "Pacific/Honolulu", unchanged: false })
    expect(await row(a.shopId)).toEqual(aBefore)
    expect((await row(b.shopId)).timezone).toBe("Pacific/Honolulu")
  })

  it("a manager of shop A (no owned shop) cannot change it through the action", async () => {
    const aBefore = await row(a.shopId)
    asUser(manager, a.shopId)
    expect(await saveShopTimeZone({ timezone: "America/Anchorage", expected: aBefore.timezone })).toEqual({ ok: false, error: "Only the shop owner can change the time zone." })
    expect(await row(a.shopId)).toEqual(aBefore)
  })

  it("RLS refuses direct writes from another owner, a manager and anon", async () => {
    const aBefore = await row(a.shopId)
    for (const client of [ownerB, manager, anonClient()]) {
      const res = await client.from("shops").update({ timezone: "Asia/Tokyo" }).eq("id", a.shopId).select("id")
      expect(res.data ?? []).toEqual([])
    }
    expect(await row(a.shopId)).toEqual(aBefore)
  })
})

describe.skipIf(!INTEGRATION_WITH_SESSION)("demo seed uses the shop's zone and stays reversible", () => {
  let db: SupabaseClient
  let shop: Seeded
  const seed = (...flags: string[]) =>
    spawnSync(process.execPath, ["scripts/seed-smoke.mjs", "--shop", shop.shopId, ...flags], {
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH,
        NEXT_PUBLIC_SUPABASE_URL: process.env.SUPABASE_TEST_URL,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,
      },
    })
  const shopRow = async () => (await db.from("shops").select("timezone, settings").eq("id", shop.shopId).single()).data
  const appts = async () =>
    ((await db.from("appointments").select("scheduled_at, service_name, status").eq("shop_id", shop.shopId)).data ?? []) as {
      scheduled_at: string
      service_name: string
      status: string
    }[]

  beforeAll(async () => {
    db = serviceClient()
    shop = await seedShop(db)
    const marker = { timezone_confirmed: { zone: "Pacific/Honolulu", at: "2026-12-01T00:00:00.000Z" } }
    expect((await db.from("shops").update({ timezone: "Pacific/Honolulu", settings: marker }).eq("id", shop.shopId)).error).toBeNull()
  }, 60_000)
  afterAll(async () => {
    if (!db || !shop) return
    seed("--clean-only")
    await cleanup(db, shop)
  })

  it("the retired zone flag is refused before anything is written", async () => {
    const run = seed("--timezone", "America/Los_Angeles")
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("no longer supported")
    expect((await shopRow())?.timezone).toBe("Pacific/Honolulu")
    expect(await appts()).toEqual([])
  })

  it("places tomorrow's job at 10:00 on the shop's clock and never touches the shop's zone", async () => {
    const before = await shopRow()
    const run = seed()
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout).toContain("Pacific/Honolulu")
    expect(await shopRow()).toEqual(before)
    const confirmed = (await appts()).find((a) => a.status === "confirmed")!
    const zone = "Pacific/Honolulu"
    expect(formatTime(confirmed.scheduled_at, zone)).toBe("10:00 AM")
    expect(new Date(confirmed.scheduled_at).toISOString()).toBe(zonedTimeToInstant(
      ...(shopDate(new Date(Date.now() + 86_400_000), zone).split("-").map(Number) as [number, number, number]),
      600,
      zone
    ).toISOString())
  })

  it("--clean-only removes every seeded job and leaves the zone as the owner set it", async () => {
    const run = seed("--clean-only")
    expect(run.status, run.stderr).toBe(0)
    expect(await appts()).toEqual([])
    expect((await shopRow())?.timezone).toBe("Pacific/Honolulu")
  })
})
