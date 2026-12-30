"use client"

import * as React from "react"
import { Check } from "lucide-react"

import { allowZapier } from "@/app/actions/zapier"
import { Button, buttonVariants } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"
import type { ConnectRequest } from "@/lib/zapier/connect"

const T = STRINGS.zapier.allow

export function AllowZapier({ shop, request, cancelUrl }: { shop: { id: string; name: string }; request: ConnectRequest; cancelUrl: string }) {
  const [busy, setBusy] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)

  async function allow() {
    if (busy) return
    setBusy(true)
    setProblem(null)
    const result = await allowZapier({ shopId: shop.id, request }).catch(() => ({ ok: false as const, message: T.failed }))
    // Stays busy while the browser leaves, so a second tap can't start a second sign-in.
    if (result.ok) return window.location.assign(result.url)
    setProblem(result.message)
    setBusy(false)
  }

  return (
    <>
      <div className="space-y-2">
        <h1 className="text-xl font-semibold">{T.heading(shop.name)}</h1>
        <p className="text-sm text-muted-foreground">{T.body}</p>
      </div>
      <ul className="space-y-2 text-sm">
        {T.can.map((line) => (
          <li key={line} className="flex items-start gap-2">
            <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            {line}
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">{T.cannot}</p>
      {problem ? <p role="alert" className="rounded-md bg-status-danger-bg px-4 py-3 text-sm text-status-danger-fg">{problem}</p> : null}
      <div className="flex flex-wrap gap-3">
        <Button type="button" className="h-11 px-6" disabled={busy} onClick={allow}>{busy ? T.allowing : T.allow}</Button>
        <a href={cancelUrl} className={buttonVariants({ variant: "outline", className: "h-11 px-6" })}>{T.cancel}</a>
      </div>
    </>
  )
}
