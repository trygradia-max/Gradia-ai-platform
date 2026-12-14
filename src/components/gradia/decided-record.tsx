import Link from "next/link"
import { CircleAlert, CircleCheck, Minus, TriangleAlert } from "lucide-react"

import { buttonVariants } from "@/components/ui/button"
import { StatusPill } from "@/components/ui/status-pill"
import type { DecisionOutcome } from "@/lib/data/decision-result"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

const D = STRINGS.pages.approvals.decided

/**
 * A decided proposal: what was decided, when, and the record it produced, with a
 * way to open that record. Status is icon + text; nothing here can approve again.
 */
export function DecidedRecord({ kindLabel, outcome }: { kindLabel: string; outcome: DecisionOutcome }) {
  const status =
    outcome.kind === "dropped"
      ? { tone: "muted" as const, icon: Minus, label: D.dropped }
      : outcome.kind === "unconfirmed"
        ? { tone: "bad" as const, icon: CircleAlert, label: D.unconfirmed }
        : { tone: "good" as const, icon: CircleCheck, label: D.approved }
  const Icon = status.icon
  return (
    <section aria-labelledby="decision-title" className="space-y-4 rounded-md bg-card p-5 ring-1 ring-border sm:p-6">
      <div className="space-y-2">
        <p className="label-eyebrow text-muted-foreground">{kindLabel}</p>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="decision-title" className="text-xl font-semibold text-foreground">
            {outcome.kind === "result" ? outcome.title : status.label}
          </h2>
          <StatusPill tone={status.tone} size="default" icon={<Icon className="size-3" aria-hidden />}>
            {status.label}
          </StatusPill>
        </div>
        {outcome.decidedAt ? <p className="text-xs text-muted-foreground">{D.at(outcome.decidedAt)}</p> : null}
      </div>

      {outcome.kind === "dropped" ? <p className="text-sm text-muted-foreground">{D.droppedBody}</p> : null}
      {outcome.kind === "unconfirmed" ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          {D.unconfirmedBody}
        </p>
      ) : null}
      {outcome.kind === "result" ? (
        <div className="space-y-3">
          {outcome.facts.length > 0 ? (
            <div>
              <p className="text-xs font-medium text-muted-foreground">{D.resultHeading}</p>
              <p className="font-data text-base text-foreground">{outcome.facts.join(" · ")}</p>
            </div>
          ) : null}
          {outcome.note && outcome.attention ? (
            <p role="alert" className="flex gap-2 text-sm text-status-warning-fg">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {outcome.note}
            </p>
          ) : outcome.note ? (
            <p className="text-sm text-muted-foreground">{outcome.note}</p>
          ) : null}
          {outcome.links.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {outcome.links.map((link, i) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className={cn(buttonVariants({ variant: i === 0 ? "default" : "outline" }), "min-h-11")}
                >
                  {link.label}
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
