import Link from "next/link"

import { ActivityEvent } from "@/components/gradia/activity-event"
import { ApprovalsList } from "@/components/gradia/approvals-list"
import { SectionHeader } from "@/components/gradia/section-header"
import {
  listOpenApprovalsForCurrentShop,
  listRecentAgentActivity,
} from "@/lib/data/pending-actions"
import { listDecisionReasons, previewQuoteProposals } from "@/lib/data/proposal-context"
import { getRunState, goesOutAlone, runLine } from "@/lib/data/run-status"
import { isWorking } from "@/lib/run-mode"
import { requireShop } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"

export const dynamic = "force-dynamic"

export default async function ApprovalsPage() {
  const all = await listOpenApprovalsForCurrentShop()
  const run = await getRunState((await requireShop()).id)
  // While Gradia is on, only what needs a person is the queue. The rest is one tap away and can still be stopped.
  const alone = isWorking(run) ? all.filter(goesOutAlone) : []
  const items = alone.length > 0 ? all.filter((i) => !alone.includes(i)) : all
  // Read-only context for the cards. A failed read leaves the line out; it never blocks the queue.
  const [activity, reasons, previews] = await Promise.all([
    listRecentAgentActivity(),
    listDecisionReasons(all.map((i) => i.id)),
    previewQuoteProposals(all),
  ])
  const lines = { ...reasons }
  if (run?.run_mode) for (const i of all) lines[i.id] = (isWorking(run) || !goesOutAlone(i) ? runLine(i) : null) ?? lines[i.id]
  const editCount = items.filter(
    (i) => i.status === "edit_requested"
  ).length
  const pendingCount = items.length - editCount

  return (
    <div className="mx-auto w-full max-w-3xl space-y-10">
      <SectionHeader
        level={1}
        eyebrow={STRINGS.pages.approvals.eyebrow}
        title={
          items.length === 0
            ? STRINGS.pages.home.nothingNeedsReview
            : STRINGS.pages.approvals.itemsNeedReview(items.length)
        }
        subhead={
          items.length === 0
            ? STRINGS.pages.approvals.subtitleEmpty
            : STRINGS.pages.approvals.subtitleWaiting(pendingCount, editCount)
        }
      />

      <ApprovalsList items={items} reasons={lines} previews={previews} />

      {alone.length > 0 ? (
        <details className="rounded-md border border-border bg-card p-4">
          <summary className="cursor-pointer text-sm font-medium text-foreground">{STRINGS.runs.waitingTitle(alone.length)}</summary>
          <p className="pt-1 pb-4 text-sm text-muted-foreground">{STRINGS.runs.waitingBody}</p>
          <ApprovalsList items={alone} reasons={lines} previews={previews} />
        </details>
      ) : null}

      {/* A pointer, not the queue: it sits after the work that is waiting. */}
      <p className="text-sm text-muted-foreground">
        {STRINGS.pages.approvals.callReviewLead}{" "}
        <Link href="/calls/copilot" className="text-accent-text underline underline-offset-4">
          {STRINGS.pages.approvals.callReviewLink}
        </Link>
        .
      </p>

      {activity.length > 0 ? (
        <section className="space-y-3">
          <SectionHeader
            eyebrow={STRINGS.chrome.handledByReceptionist}
            title="Already handled"
            subhead="These are logged events from this shop, not a second approval queue."
          />
          <div className="space-y-2">
            {activity.map((a) => (
              <ActivityEvent key={a.id} item={a} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  )
}
