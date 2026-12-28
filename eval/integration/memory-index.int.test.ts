import type { SupabaseClient } from "@supabase/supabase-js"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { indexMissedConversations } from "@/lib/memory-index"
import { INTEGRATION, cleanup, seedShop, serviceClient, type Seeded } from "./_db"

/** Points along one axis, so "about the same thing" is exact and no provider is called. */
const vector = (axis: number) => Array.from({ length: 1536 }, (_, i) => (i === axis ? 1 : 0))

describe.skipIf(!INTEGRATION)("missed conversations become searchable [integration]", () => {
  let db: SupabaseClient
  let shop: Seeded
  beforeAll(async () => { db = serviceClient(); shop = await seedShop(db) })
  afterAll(async () => { if (db && shop) await cleanup(db, shop) })

  it("stores a real vector that search finds, skips held messages, and does each row once", async () => {
    const future = (s: number) => new Date(Date.now() + s * 1000).toISOString()
    const row = (content: string, occurred_at: string, metadata = {}) => ({ shop_id: shop.shopId, channel: "sms", role: "customer", content, occurred_at, metadata })
    // Newest first, so other tests' rows in a shared database can't push these out of the batch.
    const added = await db.from("interactions").insert([row("Rock chips on my hood", future(3600)), row("What time do you open?", future(3500)), row("held", future(3400), { boundary_hold_key: "x:1" })])
    expect(added.error).toBeNull()
    const embed = async (texts: string[]) => texts.map((t) => vector(t.includes("Rock") ? 0 : 1))
    expect((await indexMissedConversations(db, embed)).indexed).toBeGreaterThanOrEqual(2)

    const found = await db.rpc("match_customer_memory", { p_shop_id: shop.shopId, p_customer_id: null, p_query_embedding: vector(0), p_match_count: 6, p_min_similarity: 0.3 })
    expect(found.error).toBeNull()
    expect((found.data as { content: string }[]).map((r) => r.content)).toEqual(["Rock chips on my hood"])
    const left = await db.from("interactions").select("content").eq("shop_id", shop.shopId).is("embedding", null)
    expect(left.data).toEqual([{ content: "held" }])
  })
})
