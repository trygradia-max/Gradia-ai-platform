import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import { INTEGRATION_WITH_SESSION, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"

const PASSWORD = "Synthetic-password-123!"

describe.skipIf(!INTEGRATION_WITH_SESSION)("packages in the database", () => {
  let db: SupabaseClient
  const s: Seeded[] = []
  beforeAll(async () => {
    db = serviceClient()
    for (let i = 0; i < 4; i++) s.push(await seedShop(db, { password: PASSWORD }))
    await db.from("shops").update({ tier: "core" }).eq("id", s[0].shopId)
  })
  afterAll(async () => { for (const x of s) await cleanup(db, x) })

  const add = (i: number) => db.from("shop_memberships").insert({ shop_id: s[0].shopId, user_id: s[i].ownerId, role: "staff", capabilities: [], active: true, display_name: `P${i}` })

  it("Core holds 3 people even when two join at once; Growth makes room", async () => {
    expect((await add(1)).error).toBeNull()
    const both = await Promise.all([add(2), add(3)])
    expect(both.filter((r) => !r.error)).toHaveLength(1)
    expect(both.find((r) => r.error)?.error?.details).toBe("seat_limit")
    await db.from("shops").update({ tier: "growth" }).eq("id", s[0].shopId)
    const late = both[0].error ? 2 : 3
    expect((await add(late)).error).toBeNull()
  })

  it("the spending totals and the stop are for the server only", async () => {
    const owner = await ownerSessionClient(s[0].email, PASSWORD)
    expect((await owner.rpc("platform_usage_snapshot")).error).not.toBeNull()
    expect((await owner.from("platform_limit_events").select("*")).error).not.toBeNull()
    const totals = await db.rpc("platform_usage_snapshot")
    expect(totals.error).toBeNull()
    expect(totals.data).toMatchObject({ today_cents: expect.any(Number), month_ai_cents: expect.any(Number), database_bytes: expect.any(Number) })
  })
})
