import { getBaselineStartingPoint } from "@/app/actions/onboarding-baseline"
import { AddLeadDialog } from "@/components/gradia/add-lead-dialog"
import { OperatingHomeView } from "@/components/gradia/home/operating-home-view"
import { StartingPointStatusCard } from "@/components/gradia/starting-point/starting-point-status-card"
import { WelcomeTransition } from "@/components/gradia/welcome-transition"
import { loadOperatingHome } from "@/lib/data/operating-home"
import { RunCard } from "@/components/gradia/run-card"
import { loadMissingBasics } from "@/lib/data/playbook"
import { getRunState, loadRunToday } from "@/lib/data/run-status"
import { requireShop } from "@/lib/shop"
import { isWelcomeRequest } from "@/lib/welcome"

/**
 * Operating Home: work that needs a decision first, then today, what was recorded,
 * and what Gradia is allowed to do. Reads only. Approving stays on the approval
 * records this page links to.
 */
export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ welcome?: string }>
}) {
  const params = await searchParams
  const shop = await requireShop()
  const run = await getRunState(shop.id)
  const [home, runToday, missing, startingPoint] = await Promise.all([
    loadOperatingHome(),
    run?.run_mode ? loadRunToday(shop.id, run) : null,
    run?.run_mode === "paused" ? loadMissingBasics(shop.id) : null,
    // A failed read renders "status unavailable" on the card; it never blocks Home and is never an empty state.
    getBaselineStartingPoint().catch(() => ({ status: "unavailable" }) as const),
  ])

  return (
    <>
      {isWelcomeRequest(params.welcome) ? <WelcomeTransition shopName={shop.name} /> : null}
      <OperatingHomeView
        home={home}
        run={run?.run_mode ? <RunCard state={run} today={runToday} needs={missing?.length} /> : null}
        addLead={<AddLeadDialog variant="outline" />}
        startingPoint={<StartingPointStatusCard dto={startingPoint} headingLevel={2} quiet />}
      />
    </>
  )
}
