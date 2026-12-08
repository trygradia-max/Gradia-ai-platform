"use client"

import { useState, useTransition } from "react"
import { AlertTriangle, CheckCircle2, Clock, ShieldAlert } from "lucide-react"

import { prepareCallProposals } from "@/app/actions/call-copilot-prepare"
import { Button } from "@/components/ui/button"
import type { PrepareResult, PrepareTone } from "@/lib/call-review/prepare-result"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

const TONE: Record<PrepareTone, { className: string; Icon: typeof CheckCircle2 }> = {
  good: { className: "bg-status-success-bg text-status-success-fg", Icon: CheckCircle2 },
  info: { className: "bg-status-info-bg text-status-info-fg", Icon: Clock },
  warn: { className: "bg-status-warning-bg text-status-warning-fg", Icon: AlertTriangle },
  bad: { className: "bg-status-danger-bg text-status-danger-fg", Icon: ShieldAlert },
}

/**
 * The interactive part of "Prepare proposals". It holds NO authority: it sends the call id and nothing else, it never
 * retries on its own, and it reports only what the server returned. Nothing is shown as ready before the server's answer;
 * the page then re-renders from a fresh read (new proposals appear below, still waiting for approval).
 */
export function PreparePanel({
  callId, note, label, primary, partial,
}: {
  callId: string
  /** Why preparing is not offered right now; when set, no button is shown. */
  note: string | null
  label: string
  /** The page's one primary action only while there are no proposals yet. */
  primary: boolean
  partial: boolean
}) {
  const s = STRINGS.pages.callReview.prepare
  const [pending, startTransition] = useTransition()
  const [result, setResult] = useState<PrepareResult | null>(null)

  const prepare = () => {
    setResult(null)
    startTransition(async () => {
      try {
        setResult(await prepareCallProposals({ callId }))
      } catch {
        setResult({ ok: false, tone: "bad", message: s.notFinished, notes: [] })
      }
    })
  }

  const tone = result ? TONE[result.tone] : null
  return (
    <div className="space-y-2 pt-2">
      {note ? (
        <p role="note" className="text-sm text-muted-foreground">{note}</p>
      ) : (
        <div className="flex flex-col items-start gap-1">
          <Button type="button" variant={primary ? "default" : "outline"} className="min-h-11" disabled={pending} aria-busy={pending} onClick={prepare}>
            {pending ? s.preparing : label}
          </Button>
          <span className="text-xs text-muted-foreground">{s.hint}</span>
          {partial ? <span className="text-xs text-muted-foreground">{s.partialHint}</span> : null}
        </div>
      )}
      <div aria-live="polite">
        {result && tone ? (
          <div role={result.ok ? "status" : "alert"} className={cn("space-y-1 rounded-sm px-3 py-2 text-sm", tone.className)}>
            <p className="flex items-start gap-2">
              <tone.Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>{result.message}</span>
            </p>
            {result.notes.map((n) => <p key={n} className="pl-6 text-xs">{n}</p>)}
          </div>
        ) : null}
      </div>
    </div>
  )
}
