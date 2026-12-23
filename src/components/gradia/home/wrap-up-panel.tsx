"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Check, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { cancelJob, confirmJobDone } from "@/app/actions/jobs"
import { Panel, panelButton } from "@/components/gradia/operating-panel"
import type { PastJob } from "@/lib/operating-home"
import { formatDateTime } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.home.wrapUp
const TODAY = STRINGS.pages.home.today
const VISIBLE = 4

/** One tap closes out a finished visit, which is what starts everything that follows it. */
export function WrapUpPanel({ jobs, zone }: { jobs: PastJob[]; zone: string }) {
  const router = useRouter()
  const [gone, setGone] = React.useState<ReadonlySet<string>>(() => new Set())
  const [asking, setAsking] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState<string | null>(null)
  const open = jobs.filter((j) => !gone.has(j.id))
  if (open.length === 0) return null

  async function run(id: string, act: () => Promise<{ ok: boolean; error?: string; calendarUnconfirmed?: boolean }>, saved: string) {
    setBusy(id)
    const result = await act().catch(() => ({ ok: false, error: T.failed, calendarUnconfirmed: false }))
    setBusy(null)
    if (!result.ok) return void toast.error(result.error ?? T.failed)
    setGone((now) => new Set(now).add(id))
    setAsking(null)
    toast.success(result.calendarUnconfirmed ? T.calendarNote : saved)
    router.refresh()
  }

  return (
    <Panel id="wrap-up" title={T.title} subtitle={T.subtitle}>
      <ul>
        {open.slice(0, VISIBLE).map((job) => {
          const who = job.customerName ?? TODAY.noCustomer
          const waiting = busy === job.id
          return (
            <li key={job.id} className="flex flex-col gap-3 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="truncate text-base font-medium text-foreground">{[who, job.serviceName ?? TODAY.noService].join(" · ")}</p>
                <p className="font-data text-xs text-muted-foreground">{formatDateTime(job.scheduledAt, zone)}</p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2" aria-label={who} role="group">
                {asking === job.id ? (
                  <>
                    <button type="button" className={panelButton()} disabled={waiting} onClick={() => run(job.id, () => cancelJob({ jobId: job.id, reason: "no_show" }), T.removed)}>{T.noShow}</button>
                    <button type="button" className={panelButton()} disabled={waiting} onClick={() => run(job.id, () => cancelJob({ jobId: job.id, reason: "customer_cancelled" }), T.removed)}>{T.cancelled}</button>
                    <button type="button" className={panelButton()} disabled={waiting} onClick={() => setAsking(null)}>{T.keep}</button>
                  </>
                ) : (
                  <>
                    <button type="button" className={panelButton()} disabled={waiting} onClick={() => run(job.id, () => confirmJobDone(job.id), T.saved)}>
                      {waiting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Check className="size-3.5 text-status-success-fg" aria-hidden />}
                      {T.done}
                    </button>
                    <button type="button" className={panelButton()} disabled={waiting} onClick={() => setAsking(job.id)}>{T.notDone}</button>
                  </>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      {open.length > VISIBLE ? (
        <div className="border-t border-border px-4 py-3">
          <Link href="/calendar" className="text-xs text-accent-text underline-offset-2 hover:underline">{T.more(open.length - VISIBLE)}</Link>
        </div>
      ) : null}
    </Panel>
  )
}
