import {
  Archive,
  Circle,
  CircleArrowRight,
  CircleCheck,
  CircleDollarSign,
  CircleDot,
  CirclePause,
  CirclePlay,
  type LucideIcon,
} from "lucide-react"

import { JOB_STATUSES } from "@/lib/jobs"
import type { JobStatus } from "@/lib/types/database"
import { cn } from "@/lib/utils"

/**
 * Job status, shown as a distinct icon shape plus its label — never color
 * alone (BUILD_REFERENCE §1). Routine states stay neutral; only states that
 * need attention or mark a finished job carry a semantic status token.
 */

export const JOB_STATUS_LABEL = Object.fromEntries(
  JOB_STATUSES.map((s) => [s.key, s.label])
) as Record<JobStatus, string>

const STATUS_ICON: Record<JobStatus, { Icon: LucideIcon; tone: string }> = {
  booked: { Icon: Circle, tone: "text-muted-foreground" },
  confirmed: { Icon: CircleDot, tone: "text-status-success-fg" },
  checked_in: { Icon: CircleArrowRight, tone: "text-status-info-fg" },
  in_progress: { Icon: CirclePlay, tone: "text-status-info-fg" },
  on_hold: { Icon: CirclePause, tone: "text-status-warning-fg" },
  completed: { Icon: CircleCheck, tone: "text-status-success-fg" },
  paid: { Icon: CircleDollarSign, tone: "text-status-success-fg" },
  closed: { Icon: Archive, tone: "text-muted-foreground" },
}

export function JobStatusIcon({
  status,
  className,
}: {
  status: JobStatus
  className?: string
}) {
  const { Icon, tone } = STATUS_ICON[status]
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", tone, className)} />
}

/** Icon + label, for places with room for the word. */
export function JobStatusLabel({
  status,
  className,
}: {
  status: JobStatus
  className?: string
}) {
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <JobStatusIcon status={status} />
      {JOB_STATUS_LABEL[status]}
    </span>
  )
}
