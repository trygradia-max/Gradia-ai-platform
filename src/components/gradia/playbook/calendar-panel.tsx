"use client"

import * as React from "react"
import { CalendarDays, Check, Loader2, RefreshCw } from "lucide-react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { learnFromMyCalendar, setOnlyGradia } from "@/app/actions/playbook"
import { CalendarPicker } from "@/components/gradia/playbook/calendar-picker"
import { Button, buttonVariants } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.playbook.calendar
export type CalendarFacts = { connected: boolean; available: boolean; onlyGradia: boolean; demo: boolean; /** Connected, but nobody has said which calendars are the shop's. */ choose: boolean; names: string[]; lastRead: string | null }

/** Connect once and Gradia reads the last year by itself. `auto` starts that as soon as this shows a new connection. */
export function CalendarPanel({ facts, back, onLearned }: { facts: CalendarFacts; /** Where Google returns to. */ back: string; onLearned?: () => void }) {
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const [note, setNote] = React.useState<string | null>(null)
  const [picking, setPicking] = React.useState(false)
  const started = React.useRef(false)

  const learn = React.useCallback(async () => {
    setBusy(true)
    setNote(null)
    const result = await learnFromMyCalendar().catch(() => ({ state: "unreadable" as const }))
    setBusy(false)
    if (result.state === "choose") return setPicking(true)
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
  if (facts.connected && picking) {
    return <CalendarPicker onCancel={facts.choose ? undefined : () => setPicking(false)} onSaved={() => { setPicking(false); void learn() }} />
  }
  if (facts.connected && facts.choose) {
    // Connected, but which calendars are the shop's is still open. Nothing here says it's being checked yet.
    return (
      <div className="grid gap-3">
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">{busy || !note ? <><Loader2 className="size-4 animate-spin" aria-hidden />{T.listing}</> : note}</p>
        {busy || !note ? null : <Button type="button" variant="outline" className="min-h-11 gap-2 justify-self-start" onClick={() => void learn()}><RefreshCw className="size-4" aria-hidden />{T.learn}</Button>}
      </div>
    )
  }
  if (facts.connected) {
    return (
      <div className="grid gap-3">
        <p className="flex items-start gap-2 text-sm text-foreground"><Check className="mt-0.5 size-4 shrink-0 text-status-success-fg" aria-hidden />{facts.names.length > 1 ? T.reads(facts.names) : T.connected}</p>
        <p role="status" className="text-sm text-muted-foreground">{busy ? T.learning : (note ?? (facts.lastRead ? T.lastRead(facts.lastRead) : null))}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="min-h-11 gap-2" disabled={busy} onClick={() => void learn()}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}{T.learn}
          </Button>
          <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setPicking(true)}>{T.changePick}</Button>
        </div>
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
