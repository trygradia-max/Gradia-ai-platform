import { CircleAlert, CircleCheck, Clock, FlaskConical, Plug } from "lucide-react"

import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill"
import type { DemoChannelRow, DemoLabel } from "@/lib/demo-workspace"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.demoWorkspace

/** Status is always icon plus text, never colour alone. */
const LOOK: Record<DemoLabel, { tone: StatusPillTone; Icon: typeof Clock }> = {
  real: { tone: "good", Icon: CircleCheck },
  simulated: { tone: "accent", Icon: FlaskConical },
  blocked: { tone: "bad", Icon: CircleAlert },
  not_configured: { tone: "muted", Icon: Plug },
  waiting: { tone: "warn", Icon: Clock },
}

export function DemoWorkspaceCard({ rows }: { rows: DemoChannelRow[] }) {
  return (
    <div className="space-y-3 rounded-xl border border-border/40 bg-card/30 px-4 py-3" data-testid="demo-workspace">
      <div>
        <p className="text-sm font-medium text-foreground">{T.title}</p>
        <p className="max-w-prose text-xs text-muted-foreground">{T.intro}</p>
      </div>
      <ul className="space-y-2">
        {rows.map((row) => {
          const { tone, Icon } = LOOK[row.label]
          return (
            <li key={row.id} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
              <div className="flex shrink-0 items-center gap-2 sm:w-64">
                <StatusPill tone={tone} size="sm">
                  <Icon className="mr-1 size-3" aria-hidden />
                  {T.labels[row.label]}
                </StatusPill>
                <span className="text-sm text-foreground">{row.title}</span>
              </div>
              <p className="text-xs text-muted-foreground">{row.detail}</p>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
