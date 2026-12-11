import { ErrorState } from "@/components/gradia/error-state"
import { PageHeading } from "@/components/gradia/operating-panel"
import { SetupReadinessView } from "@/components/gradia/setup-readiness-view"
import { loadSetupJourneyFacts } from "@/lib/data/setup-journey"
import { loadSetupReadiness } from "@/lib/data/setup-readiness"
import { buildSetupJourney } from "@/lib/setup-journey"
import { STRINGS } from "@/lib/strings"

export const dynamic = "force-dynamic"

export const metadata = { title: "Setup" }

/** Owner-facing Setup: the path to a first lead, then readiness details. Read-only; the shop comes from the session. */
export default async function SetupPage() {
  const [setup, journeyFacts] = await Promise.all([loadSetupReadiness(), loadSetupJourneyFacts()])
  if (!setup) {
    const t = STRINGS.pages.setup
    return (
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <PageHeading title={t.title} summary={t.unavailableTitle} />
        <ErrorState compact title={t.unavailableTitle} description={t.unavailableBody} />
      </div>
    )
  }
  return <SetupReadinessView setup={setup} journey={buildSetupJourney(setup, journeyFacts)} />
}
