import Link from "next/link"
import { CirclePause, Zap } from "lucide-react"

import { RunSwitch } from "@/components/gradia/run-switch"
import { buttonVariants } from "@/components/ui/button"
import type { RunState, RunToday } from "@/lib/data/run-status"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.runs

/** Is Gradia working, what did it finish today, what will it always ask about, and the one button. */
export function RunCard({ state, today, needs = 0 }: { state: RunState; today: RunToday | null; /** Basics still to confirm. It can't be started until there are none. */ needs?: number }) {
  if (!state.run_mode) return null
  const running = state.run_mode === "run"
  const Icon = running ? Zap : CirclePause
  const counts = today
    ? [today.leads && T.count.leads(today.leads), today.quotes && T.count.quotes(today.quotes), today.bookings && T.count.bookings(today.bookings), today.messages && T.count.messages(today.messages)].filter(Boolean)
    : null
  return (
    <section id="gradia" aria-labelledby="run-heading" className="scroll-mt-24 rounded-md border border-border bg-card p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <Icon className={running ? "mt-0.5 size-5 shrink-0 text-status-success-fg" : "mt-0.5 size-5 shrink-0 text-status-warning-fg"} aria-hidden />
          <div className="grid min-w-0 gap-1">
            <h2 id="run-heading" className="text-base font-semibold text-foreground">{running ? T.title : T.pausedTitle}</h2>
            <p className="max-w-prose text-sm text-muted-foreground">{running ? T.onBody : needs > 0 ? T.needsPlaybook : T.pausedBody}</p>
            <p className="pt-1 text-sm text-foreground"><span className="font-medium">{T.today}: </span>{counts === null ? T.todayUnread : counts.length > 0 ? counts.join(" · ") : running ? T.todayNone : T.todayPaused}</p>
            {state.is_demo ? <p className="text-xs text-muted-foreground">{T.demo}</p> : null}
          </div>
        </div>
        {!running && needs > 0 ? <Link href="/playbook" className={buttonVariants({ className: "min-h-11" })}>{T.openPlaybook}</Link> : <RunSwitch running={running} />}
      </div>
      <details className="mt-3 border-t border-border pt-3 text-sm">
        <summary className="cursor-pointer font-medium text-foreground">{T.asksTitle}</summary>
        <ul className="mt-2 grid gap-1 text-muted-foreground sm:grid-cols-2">{T.asks.map((a) => <li key={a}>{a}</li>)}</ul>
      </details>
    </section>
  )
}
