import { ErrorState } from "@/components/gradia/error-state"
import { PageHeading } from "@/components/gradia/operating-panel"
import { PlaybookView } from "@/components/gradia/playbook/playbook-view"
import { loadPlaybook } from "@/lib/data/playbook"
import { FEATURES } from "@/lib/features"
import { managerNotificationConfig } from "@/lib/notification-email-provider"
import { STRINGS } from "@/lib/strings"

export const dynamic = "force-dynamic"
export const metadata = { title: "Playbook" }

export default async function PlaybookPage() {
  const p = await loadPlaybook()
  if (p) return <PlaybookView p={p} readerOn={FEATURES.menuReader} emailOn={managerNotificationConfig() !== null} />
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <PageHeading title={STRINGS.playbook.title} summary={STRINGS.playbook.summary} />
      <ErrorState compact title={STRINGS.pages.setup.unavailableTitle} description={STRINGS.pages.setup.unavailableBody} />
    </div>
  )
}
