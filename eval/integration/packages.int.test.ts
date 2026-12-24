import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import { creditStop } from "@/lib/credits"
import { PACKAGES } from "@/lib/packages"
import { STRINGS } from "@/lib/strings"
import { INTEGRATION_WITH_SESSION, cleanup, ownerSessionClient, seedShop, serviceClient, type Seeded } from "./_db"

vi.mock("@/lib/supabase/service", async () => ({ createServiceClient: (await import("./_db")).serviceClient }))

const PASSWORD = "Synthetic-password-123!"

describe.skipIf(!INTEGRATION_WITH_SESSION)("packages in the database", () => {
  let db: SupabaseClient
  const s: Seeded[] = []
  beforeAll(async () => {
    db = serviceClient()
    for (let i = 0; i < 6; i++) s.push(await seedShop(db, { password: PASSWORD }))
    await db.from("shops").update({ tier: "core" }).eq("id", s[0].shopId)
  })
  afterAll(async () => { for (const x of s) await cleanup(db, x) })

  const add = (i: number) => db.from("shop_memberships").insert({ shop_id: s[0].shopId, user_id: s[i].ownerId, role: "staff", capabilities: [], active: true, display_name: `P${i}` })

  it("Core holds 5 people even when two join at once; Growth makes room", async () => {
    // The owner and three more leave one seat for the two who race for it.
    expect((await add(1)).error).toBeNull()
    expect((await add(4)).error).toBeNull()
    expect((await add(5)).error).toBeNull()
    const both = await Promise.all([add(2), add(3)])
    expect(both.filter((r) => !r.error)).toHaveLength(1)
    expect(both.find((r) => r.error)?.error?.details).toBe("seat_limit")
    await db.from("shops").update({ tier: "growth" }).eq("id", s[0].shopId)
    const late = both[0].error ? 2 : 3
    expect((await add(late)).error).toBeNull()
  })

  it("stops a shop at zero, for the owner and a manager alike, until there is more", async () => {
    const id = s[1].shopId
    await db.from("shops").update({ plan: "active", tier: "core", credit_period_start: new Date(Date.now() - 86_400_000).toISOString() }).eq("id", id)
    const manager = await ownerSessionClient(s[2].email, PASSWORD)
    expect(await creditStop(manager, id, 4)).toBeNull()
    expect((await db.from("usage_events").insert({ shop_id: id, kind: "sms_segment", quantity: 1, credits: PACKAGES.core.credits - 3, vendor_ref: "limit-test" })).error).toBeNull()
    expect(await creditStop(manager, id, 4)).toBe(STRINGS.packages.outOfCredits)
    expect(await creditStop(manager, id, 3)).toBeNull()
    await db.from("credit_grants").insert({ shop_id: id, kind: "credit_pack", credits: 1000, minutes: 0, stripe_ref: `cs_test_${id}` })
    expect(await creditStop(manager, id, 4)).toBeNull()
    await db.from("shops").update({ plan: "past_due" }).eq("id", id)
    expect(await creditStop(manager, id, 1)).toBe(STRINGS.packages.inactive)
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
