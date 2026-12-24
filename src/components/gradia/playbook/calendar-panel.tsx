"use client"

import * as React from "react"
import { CalendarDays, Check, Loader2, RefreshCw } from "lucide-react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { learnFromMyCalendar, setOnlyGradia } from "@/app/actions/playbook"
import { Button, buttonVariants } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.playbook.calendar
export type CalendarFacts = { connected: boolean; available: boolean; onlyGradia: boolean; demo: boolean; lastRead: string | null }

/** Connect once and Gradia reads the last year by itself. `auto` starts that as soon as this shows a new connection. */
export function CalendarPanel({ facts, back, onLearned }: { facts: CalendarFacts; /** Where Google returns to. */ back: string; onLearned?: () => void }) {
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const [note, setNote] = React.useState<string | null>(null)
  const started = React.useRef(false)

  const learn = React.useCallback(async () => {
    setBusy(true)
    setNote(null)
    const result = await learnFromMyCalendar().catch(() => ({ state: "unreadable" as const }))
    setBusy(false)
    setNote(result.state === "ok" ? T.learned(result.entries, result.suggestions) : T.unreadable)
    if (result.state === "ok") {
      onLearned?.()
      router.refresh()
    }
  }, [onLearned, router])

  React.useEffect(() => {
    if (!facts.connected || facts.lastRead || started.current) return
    started.current = true
    // Next tick, so the state change isn't part of this render.
    const timer = setTimeout(() => void learn(), 0)
    return () => clearTimeout(timer)
  }, [facts.connected, facts.lastRead, learn])

  async function only(value: boolean) {
    const result = await setOnlyGradia(value).catch(() => ({ ok: false as const, error: STRINGS.playbook.failed }))
    if (!result.ok) return void toast.error(result.error)
    toast.success(STRINGS.playbook.saved)
    onLearned?.()
    router.refresh()
  }

  if (facts.demo && !facts.connected) return <p className="text-sm text-muted-foreground">{T.demo}</p>
  if (facts.connected) {
    return (
      <div className="grid gap-3">
        <p className="flex items-start gap-2 text-sm text-foreground"><Check className="mt-0.5 size-4 shrink-0 text-status-success-fg" aria-hidden />{T.connected}</p>
        <p role="status" className="text-sm text-muted-foreground">{busy ? T.learning : (note ?? (facts.lastRead ? T.lastRead(facts.lastRead) : null))}</p>
        <Button type="button" variant="outline" className="min-h-11 gap-2 justify-self-start" disabled={busy} onClick={() => void learn()}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}{T.learn}
        </Button>
        <p className="text-xs text-muted-foreground">{T.privacy}</p>
      </div>
    )
  }
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">{facts.onlyGradia ? T.onlyGradia : T.none}</p>
      <div className="flex flex-wrap gap-2">
        {facts.available ? (
          <a href={`/api/aurinko/auth/start?access=calendar&next=${encodeURIComponent(back)}`} className={buttonVariants({ variant: facts.onlyGradia ? "outline" : "default", className: "min-h-11 gap-2" })}><CalendarDays className="size-4" aria-hidden />{T.useGoogle}</a>
        ) : <p className="text-sm text-muted-foreground">{STRINGS.connections.notAvailableReason.calendar}</p>}
        {facts.onlyGradia ? null : <Button type="button" variant="outline" className="min-h-11" onClick={() => void only(true)}>{T.noCalendar}</Button>}
      </div>
      {facts.available ? <p className="text-xs text-muted-foreground">{T.privacy}</p> : null}
    </div>
  )
}
