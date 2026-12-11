import { Check, CircleDot, CircleHelp, Lock, TriangleAlert, type LucideIcon } from "lucide-react"

import { Panel, PanelNote } from "@/components/gradia/operating-panel"
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill"
import type { JourneyStage, JourneyState, SetupJourney } from "@/lib/setup-journey"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

const T = STRINGS.pages.setup.journey

const STATE: Record<JourneyState, { tone: StatusPillTone; icon: LucideIcon; marker: string }> = {
  done: { tone: "good", icon: Check, marker: "bg-status-success-bg text-status-success-fg" },
  needs_you: { tone: "warn", icon: CircleDot, marker: "bg-status-warning-bg text-status-warning-fg" },
  attention: { tone: "bad", icon: TriangleAlert, marker: "bg-status-danger-bg text-status-danger-fg" },
  not_yet: { tone: "muted", icon: Lock, marker: "bg-muted text-muted-foreground" },
  unknown: { tone: "warn", icon: CircleHelp, marker: "bg-status-warning-bg text-status-warning-fg" },
}

function StageRow({ stage, current }: { stage: JourneyStage; current: boolean }) {
  const { tone, icon: Icon, marker } = STATE[stage.state]
  return (
    <li
      className={cn("flex gap-3 border-t border-border px-4 py-3", current && "bg-muted")}
      aria-current={current ? "step" : undefined}
      data-stage={stage.id}
      data-state={stage.state}
    >
      <span className={cn("font-data flex size-6 shrink-0 items-center justify-center rounded-full text-xs", marker)} aria-hidden>
        {stage.state === "done" ? <Check className="size-3.5" /> : stage.n}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-base font-medium text-foreground">
            <span className="sr-only">{T.stepLabel(stage.n)}: </span>
            {stage.title}
          </p>
          <StatusPill tone={tone} size="default" className="shrink-0 py-0.5" icon={<Icon className="size-3" aria-hidden />}>
            {stage.badge}
          </StatusPill>
        </div>
        <p className="text-xs break-words text-muted-foreground">{stage.detail}</p>
        {current && stage.body ? <p className="text-xs break-words text-foreground">{stage.body}</p> : null}
      </div>
    </li>
  )
}

/**
 * The path to a first lead. Read-only: the one place to act is the page's primary
 * action (the current stage's action), so this list offers no second button.
 */
export function SetupJourneyPanel({ journey }: { journey: SetupJourney }) {
  return (
    <Panel id="setup-journey" title={T.title} subtitle={T.subtitle}>
      <ol aria-label={T.listLabel}>
        {journey.stages.map((stage) => (
          <StageRow key={stage.id} stage={stage} current={stage.id === journey.current} />
        ))}
      </ol>
      <div className="border-t border-border px-4 py-3">
        <PanelNote>{T.prove.note}</PanelNote>
      </div>
    </Panel>
  )
}
