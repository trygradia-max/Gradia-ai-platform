import type { ReactNode } from "react"
import Link from "next/link"

import { AttentionPanel } from "@/components/gradia/home/attention-panel"
import { RecentPanel } from "@/components/gradia/home/recent-panel"
import { AgentPanel, ChannelsPanel, MoneyPanel } from "@/components/gradia/home/side-panels"
import { TodayPanel } from "@/components/gradia/home/today-panel"
import { WrapUpPanel } from "@/components/gradia/home/wrap-up-panel"
import { MetricCard, PageHeading, panelButton } from "@/components/gradia/operating-panel"
import type { OperatingHome } from "@/lib/data/operating-home"
import { attentionCount, formatCents, type Amount } from "@/lib/operating-home"
import { formatDay } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.home
const M = T.metrics

function reviewDetail(view: OperatingHome["attention"]): string {
  if (view.status === "unavailable") return T.unavailableBody
  if (view.conflicts > 0) return M.conflicts(view.conflicts)
  if (view.unconfirmed > 0) return M.unconfirmed(view.unconfirmed)
  if (view.accepted) return M.accepted(view.accepted)
  if (view.approvals > 0) return M.waiting(view.approvals)
  if (view.identity > 0) return M.identity(view.identity)
  return view.unfiled > 0 ? M.unfiled(view.unfiled) : M.reviewClear
}

const dollars = (a: Amount | null) => (!a ? T.unavailable : a.cents === null ? M.noAmount : formatCents(a.cents))

function bookedDetail(a: Amount | null): string {
  if (!a) return T.unavailableBody
  if (a.count === 0) return M.bookedNone
  if (a.priced === 0) return M.bookedUnpriced(a.count)
  return a.priced < a.count ? M.bookedPartial(a.priced, a.count) : M.bookedJobs(a.count)
}

function quotesDetail(a: Amount | null): string {
  if (!a) return T.unavailableBody
  if (a.count === 0) return M.quotesNone
  return a.priced < a.count ? M.quotesPartial(a.priced, a.count) : M.quotesCount(a.count)
}

/** Operating Home. Server-rendered; every disclosure is a native element. */
export function OperatingHomeView({
  home,
  addLead,
  startingPoint,
  run,
}: {
  home: OperatingHome
  addLead?: ReactNode
  startingPoint?: ReactNode
  /** The one switch, where Gradia is released to this shop. */
  run?: ReactNode
}) {
  const needs = attentionCount(home.attention)
  const booked = home.booked?.all ?? null
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <PageHeading
        title={T.title}
        summary={T.summary(
          formatDay(new Date(home.observedAt), home.zone),
          home.today ? T.jobsScheduled(home.today.total) : T.jobsUnknown,
          needs === null ? T.itemsUnknown : T.itemsNeedYou(needs)
        )}
        actions={
          <>
            {addLead}
            <Link href="/activity" className={panelButton()}>
              {T.viewActivity}
            </Link>
            <Link href="/approvals" className={panelButton("default")}>
              {T.reviewApprovals}
            </Link>
          </>
        }
      />
      {home.zoneFallback ? (
        <p className="text-xs text-status-warning-fg">{T.zoneFallback}</p>
      ) : (
        <p className="text-xs text-muted-foreground" data-testid="home-zone">
          {STRINGS.timeZone.shownIn(home.zoneLabel)}
          {home.zoneConfirmed ? null : (
            <>
              {" · "}
              <Link href="/settings#time-zone" className="text-accent-text underline-offset-2 hover:underline">
                {STRINGS.timeZone.unconfirmedHint}
              </Link>
            </>
          )}
        </p>
      )}

      {run}

      <section aria-label={M.label} className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <MetricCard label={M.review} value={needs ?? T.unavailable} detail={reviewDetail(home.attention)} href="/approvals" />
        <MetricCard
          label={M.calls}
          value={home.callsToday === null ? T.unavailable : String(home.callsToday)}
          detail={home.callsToday === null ? T.unavailableBody : M.callsSource}
        />
        <MetricCard label={M.booked} value={dollars(booked)} detail={bookedDetail(booked)} />
        <MetricCard label={M.quotes} value={dollars(home.openQuotes)} detail={quotesDetail(home.openQuotes)} />
      </section>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          <AttentionPanel view={home.attention} />
          {home.wrapUp && home.wrapUp.length > 0 ? <WrapUpPanel jobs={home.wrapUp} zone={home.zone} /> : null}
          <TodayPanel today={home.today} zone={home.zone} />
          <RecentPanel activity={home.activity} zone={home.zone} />
        </div>
        <div className="min-w-0 space-y-6">
          <AgentPanel home={home} />
          <MoneyPanel home={home} />
          <ChannelsPanel home={home} />
          {startingPoint}
        </div>
      </div>
    </div>
  )
}
