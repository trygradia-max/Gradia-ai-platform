"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { closeIntake, reopenIntake } from "@/app/actions/intake-pipeline"
import { FormField } from "@/components/gradia/form-field"
import { Button } from "@/components/ui/button"
import { INTAKE_CLOSE_REASONS } from "@/lib/intake-pipeline"
import { STRINGS } from "@/lib/strings"

const S = STRINGS.pages.inquiry.settle

type Target = { shopId: string; workflowId: string; revision: number; commandId: string }

function useSettle() {
  const [message, setMessage] = useState("")
  const [busy, start] = useTransition()
  const router = useRouter()
  const run = (action: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      try {
        const result = await action()
        setMessage(result.ok ? "" : result.message)
        if (result.ok) {
          toast.success(result.message)
          router.refresh()
        }
      } catch {
        setMessage(S.result.uncertain)
      }
    })
  const error = message ? (
    <p role="alert" className="text-sm">
      {message}
    </p>
  ) : null
  return { busy, run, error, clear: () => setMessage("") }
}

const summary =
  "inline-flex min-h-11 cursor-pointer items-center text-sm text-accent-text underline-offset-4 hover:underline"

/** The owner says an inquiry needs no lead. Tucked away: it is never the main action. */
export function IntakeCloseForm(target: Target) {
  const [reason, setReason] = useState("")
  const { busy, run, error, clear } = useSettle()
  return (
    <details className="border-t border-border pt-1">
      <summary className={summary}>{S.closeSummary}</summary>
      <form
        className="space-y-3 pb-1"
        onSubmit={(event) => {
          event.preventDefault()
          if (reason && !busy) run(() => closeIntake({ ...target, reason }))
        }}
      >
        <p className="text-sm text-muted-foreground">{S.closeBody}</p>
        <FormField id={`intake-close-${target.workflowId}`} label={S.closeLabel} className="sm:max-w-xs">
          <select
            className="h-11 w-full rounded-sm border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
            value={reason}
            disabled={busy}
            onChange={(event) => {
              setReason(event.target.value)
              clear()
            }}
          >
            <option value="">{S.closeChoose}</option>
            {INTAKE_CLOSE_REASONS.map((key) => (
              <option key={key} value={key}>
                {S.reasons[key]}
              </option>
            ))}
          </select>
        </FormField>
        <Button type="submit" variant="outline" className="min-h-11" disabled={!reason || busy}>
          {busy ? S.saving : S.close}
        </Button>
        {error}
      </form>
    </details>
  )
}

/** Undoes a close, or clears the link when the inquiry points at the wrong person. */
export function IntakeReopen({ label, primary = false, ...target }: Target & { label: string; primary?: boolean }) {
  const { busy, run, error } = useSettle()
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant={primary ? "default" : "outline"}
        className="min-h-11"
        disabled={busy}
        onClick={() => run(() => reopenIntake(target))}
      >
        {busy ? S.saving : label}
      </Button>
      {error}
    </div>
  )
}

export function IntakeWrongCustomer(target: Target) {
  return (
    <details className="border-t border-border pt-1">
      <summary className={summary}>{S.againSummary}</summary>
      <div className="space-y-3 pb-1">
        <p className="text-sm text-muted-foreground">{S.againBody}</p>
        <IntakeReopen label={S.again} {...target} />
      </div>
    </details>
  )
}
