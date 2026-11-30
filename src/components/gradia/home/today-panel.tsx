import Link from "next/link"
import { CalendarClock, Check, CircleCheck, CirclePause, Info, type LucideIcon } from "lucide-react"

import { Panel, PanelBody, PanelUnavailable, panelButton } from "@/components/gradia/operating-panel"
import type { TodayJob } from "@/lib/operating-home"
import { formatTimeRange } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import type { JobStatus } from "@/lib/types/database"
import { cn } from "@/lib/utils"

const T = STRINGS.pages.home.today
const VISIBLE = 6

const STATUS: Record<JobStatus, { icon: LucideIcon; className: string }> = {
  booked: { icon: CalendarClock, className: "text-muted-foreground" },
  confirmed: { icon: Check, className: "text-status-success-fg" },
  checked_in: { icon: Info, className: "text-status-info-fg" },
  in_progress: { icon: Info, className: "text-status-info-fg" },
  on_hold: { icon: CirclePause, className: "text-status-warning-fg" },
  completed: { icon: CircleCheck, className: "text-muted-foreground" },
  paid: { icon: CircleCheck, className: "text-muted-foreground" },
  closed: { icon: CircleCheck, className: "text-muted-foreground" },
}

function JobBlock({ job, zone }: { job: TodayJob; zone: string }) {
  const { icon: Icon, className } = STATUS[job.status]
  const active = job.status === "in_progress" || job.status === "checked_in"
  return (
    <li
      className={cn(
        "space-y-0.5 rounded-sm border border-l-[3px] px-3 py-2",
        active ? "border-status-info bg-status-info-bg" : "border-border bg-card"
      )}
    >
      <p className="font-data truncate text-xs text-muted-foreground">
        <time dateTime={job.scheduledAt}>{formatTimeRange(job.scheduledAt, job.durationMinutes, zone)}</time>
      </p>
      <p className="truncate text-base font-medium text-foreground">
        {[job.customerName ?? T.noCustomer, job.vehicle].filter(Boolean).join(" · ")}
      </p>
      <p className="truncate text-xs text-muted-foreground">
        {[job.serviceName ?? T.noService, job.assignee].filter(Boolean).join(" · ")}
      </p>
      <p className={cn("flex items-center gap-1 text-xs font-medium", className)}>
        <Icon className="size-3 shrink-0" aria-hidden />
        {T.status[job.status]}
      </p>
    </li>
  )
}

export function TodayPanel({ today, zone }: { today: { total: number; open: TodayJob[] } | null; zone: string }) {
  if (!today) {
    return (
      <Panel id="today" title={T.title}>
        <PanelUnavailable title={T.unavailableTitle} body={T.unavailableBody} action={{ label: T.calendar, href: "/calendar" }} />
      </Panel>
    )
  }
  const shown = today.open.slice(0, VISIBLE)
  const subtitle =
    today.total === 0 ? T.none : shown.length === 0 ? T.allDone(today.total) : T.summary(today.total, shown.length)
  return (
    <Panel id="today" title={T.title} subtitle={subtitle}>
      <PanelBody>
        {shown.length > 0 ? (
          <ul className="w-full space-y-2">
            {shown.map((job) => (
              <JobBlock key={job.id} job={job} zone={zone} />
            ))}
          </ul>
        ) : null}
        <Link href="/calendar" className={panelButton()}>
          {T.calendar}
        </Link>
      </PanelBody>
    </Panel>
  )
}
