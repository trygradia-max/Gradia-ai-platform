"use client"

import * as React from "react"

import { confirmUnsubscribe } from "@/app/actions/unsubscribe"
import { Button } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.unsubscribe

export function UnsubscribePanel({ token, shopName }: { token: string; shopName: string }) {
  const [state, setState] = React.useState<"ask" | "working" | "done" | "failed">("ask")

  async function stop() {
    setState("working")
    const result = await confirmUnsubscribe(token).catch(() => ({ ok: false }))
    setState(result.ok ? "done" : "failed")
  }

  if (state === "done") {
    return (
      <div role="status" className="space-y-2">
        <h1 className="text-xl font-semibold">{T.doneTitle}</h1>
        <p className="text-base text-muted-foreground">{T.done(shopName)}</p>
      </div>
    )
  }
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h1 className="text-xl font-semibold">{T.ask(shopName)}</h1>
        <p className="text-base text-muted-foreground">{T.body}</p>
      </div>
      <Button type="button" className="min-h-11 w-full" disabled={state === "working"} onClick={stop}>
        {state === "working" ? T.working : T.action}
      </Button>
      {state === "failed" ? <p role="alert" className="text-xs text-status-danger-fg">{T.failed}</p> : null}
    </div>
  )
}
