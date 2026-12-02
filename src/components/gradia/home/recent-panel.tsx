import Link from "next/link"

import { Panel, PanelBody, PanelNote, PanelUnavailable, panelButton } from "@/components/gradia/operating-panel"
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill"
import type { ActivityOutcome } from "@/lib/data/activity"
import type { OperatingHome } from "@/lib/data/operating-home"
import { formatShortDate, formatTime } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import { Check, CircleAlert, ClipboardCheck, Minus, type LucideIcon } from "lucide-react"

const T = STRINGS.pages.home.recent
const VISIBLE = 4

const OUTCOME: Record<ActivityOutcome, { tone: StatusPillTone; icon: LucideIcon; label: string }> = {
  handled: { tone: "good", icon: Check, label: STRINGS.pages.activity.outcome.handled },
  "needs-you": { tone: "warn", icon: ClipboardCheck, label: STRINGS.pages.activity.outcome.needsYou },
  dropped: { tone: "muted", icon: Minus, label: STRINGS.pages.activity.outcome.dropped },
  unresolved: { tone: "bad", icon: CircleAlert, label: STRINGS.pages.activity.outcome.unresolved },
}

export function RecentPanel({ activity, zone }: { activity: OperatingHome["activity"]; zone: string }) {
  if (!activity) {
    return (
      <Panel id="recent" title={T.title}>
        <PanelUnavailable title={STRINGS.pages.home.unavailable} body={STRINGS.pages.home.unavailableBody} />
      </Panel>
    )
  }
  return (
    <Panel id="recent" title={T.title} subtitle={T.subtitle}>
      <PanelBody>
        {activity.incomplete ? (
          <p role="alert" className="text-xs text-status-warning-fg">{T.incomplete}</p>
        ) : null}
        {activity.items.length > 0 ? (
          <ul className="w-full">
            {activity.items.slice(0, VISIBLE).map((item) => {
              const { tone, icon: Icon, label } = OUTCOME[item.outcome]
              return (
                <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <span className="min-w-0 flex-1 basis-48 text-xs break-words text-foreground">
                    {item.href ? (
                      <Link href={item.href} className="inline-flex min-h-11 items-center md:min-h-6 underline-offset-4 hover:underline">{item.title}</Link>
                    ) : (
                      item.title
                    )}
                    {/* What it produced, read from the record it created. */}
                    {item.result ? <span className="font-data block text-muted-foreground">{item.result}</span> : null}
                  </span>
                  <time dateTime={item.at} className="font-data text-xs text-muted-foreground">
                    {formatShortDate(item.at, zone)}, {formatTime(item.at, zone)}
                  </time>
                  <StatusPill tone={tone} size="default" className="py-0.5" icon={<Icon className="size-3" aria-hidden />}>
                    {label}
                  </StatusPill>
                </li>
              )
            })}
          </ul>
        ) : activity.incomplete ? null : (
          <PanelNote>{T.empty}</PanelNote>
        )}
        <Link href="/activity" className={panelButton()}>
          {T.seeAll}
        </Link>
      </PanelBody>
    </Panel>
  )
}
