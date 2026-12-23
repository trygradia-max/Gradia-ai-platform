"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Ban, Check, CircleDashed, X } from "lucide-react"
import { toast } from "sonner"

import { recordMarketingChoice } from "@/app/actions/marketing-choice"
import { Button } from "@/components/ui/button"
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill"
import { METHODS_FOR, type MarketingChoice, type MarketingMethod } from "@/lib/marketing-choice"
import { formatShortDate } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.customers.marketing
const PILL: Record<MarketingChoice["state"], { tone: StatusPillTone; Icon: typeof Check }> = {
  yes: { tone: "good", Icon: Check },
  no: { tone: "muted", Icon: X },
  stopped: { tone: "bad", Icon: Ban },
  not_asked: { tone: "muted", Icon: CircleDashed },
  no_contact: { tone: "muted", Icon: CircleDashed },
}

/** One customer's yes or no to marketing, per channel. A yes always names how it was given. */
export function MarketingChoices({ shopId, customerId, zone, choices }: {
  shopId: string
  customerId: string
  zone: string
  choices: MarketingChoice[] | null
}) {
  if (!choices) return <p className="text-sm text-muted-foreground">{T.unread}</p>
  return (
    <div className="divide-y divide-border">
      {choices.map((choice) => (
        <ChoiceRow key={`${choice.channel}:${choice.destination}:${choice.state}:${choice.at}`} shopId={shopId} customerId={customerId} zone={zone} choice={choice} />
      ))}
    </div>
  )
}

function ChoiceRow({ shopId, customerId, zone, choice }: { shopId: string; customerId: string; zone: string; choice: MarketingChoice }) {
  const router = useRouter()
  const { channel, destination, state } = choice
  const [method, setMethod] = React.useState<MarketingMethod | "">("")
  const [asking, setAsking] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  // Reused when an answer is lost, so one decision is recorded once.
  const command = React.useRef<{ key: string; id: string } | null>(null)
  const { tone, Icon } = PILL[state]
  const id = `marketing-method-${channel}`

  async function save(agreed: boolean) {
    if (busy || !destination || (agreed && !method)) return
    const key = JSON.stringify([agreed, method])
    if (command.current?.key !== key) command.current = { key, id: crypto.randomUUID() }
    setBusy(true)
    setProblem(null)
    const result = await recordMarketingChoice({
      shopId, customerId, channel, destination, agreed, method: agreed ? method : null, commandId: command.current.id,
    }).catch(() => ({ ok: false, message: T.result.uncertain }))
    setBusy(false)
    if (!result.ok) return setProblem(result.message)
    toast.success(result.message)
    router.refresh()
  }

  return (
    <div className="space-y-3 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{T.channel[channel]}</p>
          <p className="text-xs text-muted-foreground">
            {destination ? <span className="font-data">{destination}</span> : T.noContact[channel]}
            {choice.at && (state === "yes" || state === "no") ? ` · ${formatShortDate(choice.at, zone)}` : ""}
            {state === "yes" && choice.source ? ` · ${T.source[choice.source]}` : ""}
          </p>
        </div>
        <StatusPill tone={tone} icon={<Icon className="size-3.5" aria-hidden />}>{T.state[state]}</StatusPill>
      </div>
      {state === "stopped" ? <p className="text-sm text-muted-foreground">{T.stoppedNote[channel]}</p> : null}
      {state !== "stopped" && destination ? (
        asking ? (
          <div className="grid gap-2">
            <label htmlFor={id} className="text-sm text-foreground">{T.how}</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                id={id}
                value={method}
                disabled={busy}
                onChange={(e) => setMethod(e.target.value as MarketingMethod | "")}
                className="h-11 rounded-sm border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <option value="">{T.pickMethod}</option>
                {METHODS_FOR[channel].map((m) => <option key={m} value={m}>{T.method[m]}</option>)}
              </select>
              <Button type="button" variant="outline" className="min-h-11" disabled={busy || !method} onClick={() => void save(true)}>{T.saveYes}</Button>
              <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => setAsking(false)}>{T.cancel}</Button>
            </div>
            <p className="text-xs text-muted-foreground">{T.proof}</p>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {state !== "yes" ? <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setAsking(true)}>{T.saidYes}</Button> : null}
            {state !== "no" ? <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void save(false)}>{T.saidNo}</Button> : null}
          </div>
        )
      ) : null}
      {problem ? <p role="alert" className="text-sm text-status-danger-fg">{problem}</p> : null}
    </div>
  )
}
