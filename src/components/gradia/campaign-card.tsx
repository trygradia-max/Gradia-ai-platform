"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Megaphone } from "lucide-react"

import { approveFromDashboard } from "@/app/actions/approvals"
import { Button } from "@/components/ui/button"
import { runCampaign, type Campaign, type CampaignRun } from "@/lib/campaigns"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.campaign
const SAMPLES = 2

/** One decision for a whole campaign. Each message is still approved, checked and logged on its own. */
export function CampaignCard({ campaign, expanded, onToggle, onSent }: {
  campaign: Campaign
  expanded: boolean
  onToggle: () => void
  onSent: (id: string) => void
}) {
  const router = useRouter()
  const [asking, setAsking] = React.useState(false)
  const [progress, setProgress] = React.useState<{ done: number; total: number } | null>(null)
  const [run, setRun] = React.useState<CampaignRun | null>(null)
  const stop = React.useRef(false)
  const { items, sendable } = campaign
  const flagged = items.length - sendable.length

  async function send() {
    if (progress) return
    const ids = sendable.map((i) => i.id)
    stop.current = false
    setAsking(false)
    setRun(null)
    setProgress({ done: 0, total: ids.length })
    const result = await runCampaign(
      ids,
      (id) => approveFromDashboard(id).catch(() => ({ ok: false as const, error: STRINGS.toasts.decisionFailed })),
      { stopped: () => stop.current, onSent, onProgress: (done) => setProgress({ done, total: ids.length }) }
    )
    setProgress(null)
    setRun(result)
    router.refresh()
  }

  return (
    <section aria-label={T.title(items.length)} className="space-y-4 rounded-md border border-border bg-card p-5 sm:p-6">
      <header className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <Megaphone className="size-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 space-y-0.5">
          <p className="label-eyebrow text-muted-foreground">{T.eyebrow} · {T.by[campaign.kind]}</p>
          <h2 className="text-base font-semibold text-foreground">{T.title(items.length)}</h2>
          {campaign.reason ? <p className="text-sm text-muted-foreground">{campaign.reason}</p> : null}
        </div>
      </header>
      {expanded ? null : (
        <ul className="space-y-2">
          {items.slice(0, SAMPLES).map((item) => {
            const p = item.payload as { customer_name?: string | null; body?: string }
            return (
              <li key={item.id} className="rounded-sm bg-muted/50 px-3 py-2 text-sm">
                <p className="text-xs text-muted-foreground">{p.customer_name?.trim() || STRINGS.pages.teamApprovals.someone}</p>
                <p className="whitespace-pre-wrap break-words text-foreground">{p.body}</p>
              </li>
            )
          })}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">{T.check}</p>
      {flagged > 0 ? <p className="text-sm text-status-warning-fg">{T.flagged(flagged)}</p> : null}
      {progress ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="font-data text-sm text-foreground">{T.progress(Math.min(progress.done + 1, progress.total), progress.total)}</p>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => { stop.current = true }}>{T.stop}</Button>
        </div>
      ) : asking ? (
        <div className="space-y-2 rounded-sm border border-border p-3" role="group" aria-label={T.sure(sendable.length)}>
          <p className="text-sm text-muted-foreground">{T.sureNote}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="min-h-11" onClick={() => void send()}>{T.sure(sendable.length)}</Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setAsking(false)}>{T.keep}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {sendable.length > 0 ? <Button type="button" className="min-h-11" onClick={() => setAsking(true)}>{T.approve(sendable.length)}</Button> : null}
          <Button type="button" variant="outline" className="min-h-11" aria-expanded={expanded} onClick={onToggle}>{expanded ? T.hide : T.show(items.length)}</Button>
        </div>
      )}
      {run ? (
        <div role="status" className="space-y-1 text-sm">
          <p className="text-foreground">{run.stopped ? T.stopped(run.sent, run.left) : T.result(run.sent, run.failed + run.left)}</p>
          {run.reasons.length > 0 ? (
            <>
              <p className="text-muted-foreground">{T.why}</p>
              <ul className="list-disc pl-5 text-muted-foreground">{run.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
