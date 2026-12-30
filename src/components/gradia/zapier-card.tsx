"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Cable } from "lucide-react"
import { toast } from "sonner"

import { disconnectZapier, type ZapierState } from "@/app/actions/zapier"
import { Button, buttonVariants } from "@/components/ui/button"
import { StatusPill } from "@/components/ui/status-pill"
import { formatDateTime } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.zapier.card

/** The software the shop already runs on. Connecting happens on Zapier's side, so this is one button. */
export function ZapierCard({ state, zone }: { state: ZapierState; zone: string }) {
  const router = useRouter()
  const [busy, start] = React.useTransition()

  function disconnect() {
    if (busy) return
    start(async () => {
      const result = await disconnectZapier().catch(() => ({ ok: false, message: T.disconnectFailed }))
      toast[result.ok ? "success" : "error"](result.message)
      router.refresh()
    })
  }

  return (
    <section id="shop-software" aria-label={T.title} className="scroll-mt-24 space-y-4 rounded-md border border-border bg-card p-5">
      <div className="flex items-start gap-3">
        <Cable className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-medium text-foreground">{T.title}</h2>
            {state.connected ? <StatusPill tone={state.lastReceivedAt ? "good" : "muted"}>{state.lastReceivedAt ? T.receiving : T.waiting}</StatusPill> : null}
          </div>
          <p className="max-w-prose text-sm text-muted-foreground">{state.connected ? (state.lastReceivedAt ? T.last(formatDateTime(state.lastReceivedAt, zone)) : T.nothingYet) : T.body}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-3">
        <a href={state.url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "outline", className: "h-10" })}>{state.connected ? T.manage : T.connect}</a>
        {state.connected ? <Button type="button" variant="ghost" className="h-10" disabled={busy} onClick={disconnect}>{busy ? T.disconnecting : T.disconnect}</Button> : null}
      </div>
      <p className="max-w-prose text-xs text-muted-foreground">{T.cost}</p>
    </section>
  )
}
