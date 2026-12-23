import Link from "next/link"
import { unstable_rethrow } from "next/navigation"
import { CircleAlert, OctagonX } from "lucide-react"

import type { UsageState } from "@/app/actions/billing"
import { buttonVariants } from "@/components/ui/button"
import { loadUsage } from "@/lib/data/usage"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.packages

/** What the owner has to know right now about their limits, worst first. Null when there is room, or it can't be read. */
export function limitNotice(u: UsageState): { stopped: boolean; title: string; body: string } | null {
  if (u.plan === "past_due") return { stopped: true, title: T.pausedTitle, body: T.pausedBody }
  if (u.plan !== "active" || !Number.isFinite(u.credits.used)) return null
  if (u.credits.over) return { stopped: true, title: T.stoppedTitle, body: T.stoppedBody }
  if (u.voiceAddon && u.minutes.over) return { stopped: true, title: T.minutesTitle, body: T.minutesBody }
  if (u.credits.warn) return { stopped: false, title: T.lowTitle(u.human.texts), body: T.lowBody }
  return null
}

/** On every page, so running out is never a surprise and never silent. */
export async function LimitNotice() {
  let notice: ReturnType<typeof limitNotice> = null
  try {
    notice = limitNotice(await loadUsage())
  } catch (err) {
    unstable_rethrow(err)
  }
  if (!notice) return null
  const Icon = notice.stopped ? OctagonX : CircleAlert
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-3 sm:px-6 lg:px-8">
      <div className="flex min-w-0 items-start gap-3">
        <Icon className={notice.stopped ? "mt-0.5 size-4 shrink-0 text-status-danger-fg" : "mt-0.5 size-4 shrink-0 text-status-warning-fg"} aria-hidden />
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{notice.title}</p>
          <p className="text-sm text-muted-foreground">{notice.body}</p>
        </div>
      </div>
      <Link href="/billing" className={buttonVariants({ variant: "outline", className: "min-h-11" })}>{T.openBilling}</Link>
    </div>
  )
}
