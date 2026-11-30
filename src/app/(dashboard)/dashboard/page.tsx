import { getBaselineStartingPoint } from "@/app/actions/onboarding-baseline"
import { AddLeadDialog } from "@/components/gradia/add-lead-dialog"
import { OperatingHomeView } from "@/components/gradia/home/operating-home-view"
import { StartingPointStatusCard } from "@/components/gradia/starting-point/starting-point-status-card"
import { WelcomeTransition } from "@/components/gradia/welcome-transition"
import { loadOperatingHome } from "@/lib/data/operating-home"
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
  const [home, startingPoint] = await Promise.all([
    loadOperatingHome(),
    // A failed read renders "status unavailable" on the card; it never blocks Home and is never an empty state.
    getBaselineStartingPoint().catch(() => ({ status: "unavailable" }) as const),
  ])

  return (
    <>
      {isWelcomeRequest(params.welcome) ? <WelcomeTransition shopName={shop.name} /> : null}
      <OperatingHomeView
        home={home}
        addLead={<AddLeadDialog variant="outline" />}
        startingPoint={<StartingPointStatusCard dto={startingPoint} headingLevel={2} quiet />}
      />
    </>
  )
}
