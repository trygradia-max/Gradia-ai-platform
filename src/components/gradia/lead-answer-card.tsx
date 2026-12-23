"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { CircleAlert, Loader2, Mail, MessageSquare, Save } from "lucide-react"
import { toast } from "sonner"

import { approveLeadAnswer, previewLeadAnswer } from "@/app/actions/lead-answer"
import { ReviewCard } from "@/components/gradia/review-card"
import { Button } from "@/components/ui/button"
import { StatusPill } from "@/components/ui/status-pill"
import type { LeadAnswerView } from "@/lib/data/lead-answer"
import { SIZE_CLASS_LABELS } from "@/lib/service-menu"
import { formatPriceUsd } from "@/lib/service-pricing"
import { STRINGS } from "@/lib/strings"
import type { VehicleSizeClass } from "@/lib/types/database"
import { cn } from "@/lib/utils"

const T = STRINGS.pages.inquiry.answer

/**
 * One new lead, ready to answer: who they are, the price from the shop's menu, the
 * exact reply, and one approval. Picking a service or size re-prices on the server,
 * and the approval is bound to the price and wording on screen.
 */
export function LeadAnswerCard({ initial, commandId }: { initial: LeadAnswerView; commandId: string }) {
  const router = useRouter()
  const [view, setView] = React.useState(initial)
  const [serviceId, setServiceId] = React.useState(initial.serviceId)
  const [size, setSize] = React.useState(initial.size)
  const [busy, setBusy] = React.useState<"price" | "send" | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  // Only the newest choice may replace what is on screen.
  const latest = React.useRef(0)

  const { answer, channel, asked } = view
  const sizes = view.services.find((s) => s.id === serviceId)?.sizes ?? []
  const target = { shopId: view.shopId, workflowId: view.workflowId, revision: view.revision }

  async function choose(nextService: string | null, nextSize: VehicleSizeClass | null) {
    if (busy === "send") return
    const turn = ++latest.current
    setServiceId(nextService)
    setSize(nextSize)
    setProblem(null)
    setBusy("price")
    let next: LeadAnswerView | null = null
    try {
      next = await previewLeadAnswer({ ...target, serviceId: nextService, size: nextSize })
    } catch {
      next = null
    }
    if (turn !== latest.current) return
    setBusy(null)
    if (next) setView(next)
    else {
      setView((current) => ({ ...current, answer: null }))
      setProblem(T.unpriced)
    }
  }

  async function approve() {
    if (busy || !answer || !serviceId) return
    setBusy("send")
    setProblem(null)
    try {
      const result = await approveLeadAnswer({ ...target, serviceId, size, commandId, digest: answer.digest })
      if (result.status === "changed") {
        if (result.view) setView(result.view)
        else setView((current) => ({ ...current, answer: null }))
        setProblem(result.message)
      } else if (result.status === "failed") {
        setProblem(result.message)
      } else {
        // The lead now has a record: that page shows what happened to it.
        if (result.status === "held") toast.warning(result.message, { duration: 15_000 })
        else toast.success(result.message)
        router.push(`/customers/${result.customerId}`)
        return
      }
    } catch {
      setProblem(T.result.uncertainAll)
    }
    setBusy(null)
  }

  const Icon = channel === "sms" ? MessageSquare : channel === "email" ? Mail : Save
  return (
    <ReviewCard
      eyebrow={T.eyebrow}
      title={view.name || T.noName}
      status={
        <StatusPill tone="warn" icon={<CircleAlert className="size-3.5" aria-hidden />}>
          {answer ? T.ready : T.needsYou}
        </StatusPill>
      }
      evidence={
        <>
          <p className="font-data">{[view.phone, view.email].filter(Boolean).join(" · ")}</p>
          <dl className="grid gap-1">
            {([["service", asked.service], ["vehicle", asked.vehicle], ["message", asked.message]] as const).map(([key, value]) =>
              value ? (
                <div key={key} className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground">{T.asked[key]}</dt>
                  <dd className="min-w-0 whitespace-pre-wrap break-words text-foreground">{value}</dd>
                </div>
              ) : null
            )}
          </dl>
        </>
      }
      actions={
        <Button type="button" className="min-h-11 gap-2" disabled={!answer || busy !== null} onClick={() => void approve()}>
          {busy === "send" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Icon className="size-4" aria-hidden />}
          {busy === "send" ? T.sending : channel ? T.approve[channel] : T.saveOnly}
        </Button>
      }
    >
      {view.services.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {T.noMenu}{" "}
          <a href="/settings#services" className="text-accent-text underline underline-offset-4">{T.addMenu}</a>
        </p>
      ) : (
        <div className="grid gap-1.5">
          <label htmlFor="lead-answer-service" className="text-sm font-medium text-foreground">{T.service}</label>
          <select
            id="lead-answer-service"
            value={serviceId ?? ""}
            disabled={busy === "send"}
            onChange={(e) => void choose(e.target.value || null, null)}
            className="h-11 w-full rounded-sm border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:max-w-sm"
          >
            <option value="">{T.pickService}</option>
            {view.services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
      )}
      {sizes.length > 0 ? (
        <fieldset className="grid gap-1.5" disabled={busy === "send"}>
          <legend className="mb-1.5 text-sm font-medium text-foreground">{T.size}</legend>
          <div className="flex flex-wrap gap-2">
            {sizes.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={size === option}
                onClick={() => void choose(serviceId, option)}
                className={cn(
                  "min-h-11 rounded-sm border px-3 text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                  size === option ? "border-primary bg-primary/12 text-foreground" : "border-border text-muted-foreground hover:text-foreground"
                )}
              >
                {SIZE_CLASS_LABELS[option]}
              </button>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div aria-live="polite" aria-busy={busy === "price"}>
        {busy === "price" ? (
          <p className="text-sm text-muted-foreground">{T.pricing}</p>
        ) : answer ? (
          <div className="space-y-2 rounded-md border border-border/60 bg-muted/15 px-4 py-3">
            <p className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="label-eyebrow text-muted-foreground">{channel ? T.replyLabel[channel] : T.replyPreview}</span>
              <span className="font-data text-base font-semibold text-foreground">{formatPriceUsd(answer.totalCents)}</span>
            </p>
            {channel !== "sms" ? <p className="text-sm font-medium text-foreground">{answer.subject}</p> : null}
            <p className="whitespace-pre-wrap break-words text-sm text-foreground">{answer.body}</p>
            {answer.openings.length === 0 && channel !== "sms" ? <p className="text-xs text-muted-foreground">{T.noOpenings}</p> : null}
          </div>
        ) : null}
      </div>
      {!channel ? <p className="text-sm text-muted-foreground">{T.noChannel}</p> : null}
      {problem ? <p role="alert" className="text-sm text-status-danger-fg">{problem}</p> : null}
    </ReviewCard>
  )
}
