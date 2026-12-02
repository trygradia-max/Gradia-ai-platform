"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { approveFromDashboard, rejectFromDashboard } from "@/app/actions/approvals"
import { Button } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"
import type { PendingActionType } from "@/lib/types/database"

const A = STRINGS.pages.approvals

/**
 * Approve or drop a proposal that has no editor (a draft quote, a requested move
 * or cancellation). It runs the same approval engine as the queue. On success the
 * same address re-renders as the decided record, so the result is in view.
 */
export function ProposalReview({
  id,
  actionType,
  children,
}: {
  id: string
  actionType: PendingActionType
  children: React.ReactNode
}) {
  const router = useRouter()
  const [busy, setBusy] = React.useState<null | "approve" | "drop">(null)
  const [error, setError] = React.useState<string | null>(null)

  async function decide(approve: boolean) {
    if (busy) return
    setBusy(approve ? "approve" : "drop")
    setError(null)
    try {
      const result = await (approve ? approveFromDashboard(id) : rejectFromDashboard(id))
      if (!result.ok) {
        setError(result.error)
        return
      }
      toast.success(
        result.alreadyDecided
          ? STRINGS.toasts.alreadyDecided
          : approve
            ? A.done[actionType]
            : STRINGS.toasts.approvalDropped
      )
      router.refresh()
    } catch {
      setError(A.review.unverified)
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="space-y-5 rounded-md bg-card p-5 ring-1 ring-border sm:p-6">
      {children}
      {error ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          {error}
        </p>
      ) : null}
      <div className="flex flex-col gap-2 border-t border-border pt-5 sm:flex-row sm:items-center">
        <Button type="button" disabled={busy !== null} onClick={() => decide(true)} className="h-11 gap-2 sm:px-5">
          {busy === "approve" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {A.cta[actionType]}
        </Button>
        <Button type="button" variant="outline" disabled={busy !== null} onClick={() => decide(false)} className="h-11 gap-2">
          {busy === "drop" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          Drop it
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{A.review.changeHint}</p>
    </section>
  )
}
