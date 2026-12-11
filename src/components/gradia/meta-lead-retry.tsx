"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { retryMetaLeadDetails } from "@/app/actions/meta-lead-ads"
import { Button } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.connections.metaLeads

export function MetaLeadRetry({ shopId, workflowId }: { shopId: string; workflowId: string }) {
  const router = useRouter()
  const [busy, start] = React.useTransition()
  const [result, setResult] = React.useState<{ ok: boolean; message: string } | null>(null)
  return (
    <div className="space-y-2 border-t border-border pt-4">
      <p className="text-sm text-muted-foreground">{T.retryHelp}</p>
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        disabled={busy}
        onClick={() => start(async () => {
          try {
            setResult(await retryMetaLeadDetails({ shopId, workflowId }))
          } catch {
            setResult({ ok: false, message: T.uncertain })
          }
          router.refresh()
        })}
      >
        {busy ? T.retrying : T.retry}
      </Button>
      {result ? <p role={result.ok ? "status" : "alert"} className="text-sm">{result.message}</p> : null}
    </div>
  )
}
