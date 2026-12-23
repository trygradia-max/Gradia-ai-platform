"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { approveDelegatedMessage, rejectDelegatedMessage } from "@/app/actions/delegated-approvals"
import { Button } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.teamApprovals

export function DelegatedApproveButton({ shopId, actionId, reviewHash, label }: {
  shopId: string; actionId: string; reviewHash: string; label: string
}) {
  const router = useRouter()
  const [message, setMessage] = useState("")
  const [submitted, setSubmitted] = useState<"approve" | "reject" | null>(null)
  const [pending, startTransition] = useTransition()
  const decide = (decision: "approve" | "reject") => {
    if (submitted || pending) return
    setSubmitted(decision)
    startTransition(async () => {
      try {
        const command = { shopId, actionId, reviewHash }
        const result = decision === "approve" ? await approveDelegatedMessage(command) : await rejectDelegatedMessage(command)
        setMessage(result.message)
        if (result.ok) router.refresh()
      } catch {
        setMessage(T.uncertain)
      }
    })
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="h-11" disabled={Boolean(submitted) || pending} onClick={() => decide("approve")}>
          {pending && submitted === "approve" ? T.working : label}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-11 hover:text-status-danger-fg"
          disabled={Boolean(submitted) || pending}
          onClick={() => decide("reject")}
        >
          {pending && submitted === "reject" ? T.working : T.reject}
        </Button>
      </div>
      {message ? <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{message}</p> : null}
    </div>
  )
}
