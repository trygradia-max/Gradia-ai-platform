import "server-only"

import { unstable_rethrow } from "next/navigation"

import type { DemoFootprint } from "@/lib/demo-workspace"
import { createClient } from "@/lib/supabase/server"

/**
 * How much of the demo kit this shop holds: the seed's own customers (`source = demo`) and
 * its sample messages (`metadata.smoke`). Read under the owner's session, scoped to the
 * shop. Null when either read fails: the card then stays hidden rather than guessing.
 */
export async function loadDemoFootprint(shopId: string): Promise<DemoFootprint | null> {
  try {
    const db = await createClient()
    const [customers, messages] = await Promise.all([
      db.from("customers").select("id", { count: "exact", head: true }).eq("shop_id", shopId).or("name.like.SMOKE:%,source.eq.demo"),
      db.from("interactions").select("id", { count: "exact", head: true }).eq("shop_id", shopId).eq("metadata->>smoke", "true"),
    ])
    if (customers.error || messages.error || customers.count === null || messages.count === null) return null
    return { customers: customers.count, sampleMessages: messages.count }
  } catch (err) {
    unstable_rethrow(err)
    return null
  }
}
