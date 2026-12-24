import { getAgentsHome } from "@/app/actions/agent-definitions"
import { getBaselineStartingPoint } from "@/app/actions/onboarding-baseline"
import { AgentsHomeView } from "@/components/agents/agents-home-view"
import { DtoStateNotice } from "@/components/agents/agent-parts"
import { CrewGrid } from "@/components/gradia/crew-grid"
import { StartingPointAgentsNotice } from "@/components/gradia/starting-point/starting-point-status-card"

import { requireShop } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"
import type { ShopRow } from "@/lib/types/database"

export const dynamic = "force-dynamic"

/**
 * Agent OS home. Tenant data is loaded on the server through the session-derived Build 1 action; a forbidden
 * or unavailable read renders its own state and is NEVER an empty list. While no Starting point exists, a
 * plain notice points to it (a failed read of that status shows nothing here; Home and Settings say so).
 */
export default async function AgentsPage() {
  const ctx = await requireShop()
  const [home, startingPoint, shop] = await Promise.all([
    getAgentsHome(),
    getBaselineStartingPoint().catch(() => ({ status: "unavailable" }) as const),
    createClient().then((db) => db.from("shops").select("plan, tier, run_mode").eq("id", ctx.id).maybeSingle()),
  ])
  if (home.status === "forbidden") return <DtoStateNotice kind="forbidden" what="custom jobs" />
  if (home.status === "unavailable") return <DtoStateNotice kind="unavailable" retryHref="/agents" what="your custom jobs" />
  return <AgentsHomeView home={home.data} crew={<CrewGrid shop={shop.data as Pick<ShopRow, "plan" | "tier" | "run_mode"> | null} />} notice={<StartingPointAgentsNotice dto={startingPoint} />} />
}
