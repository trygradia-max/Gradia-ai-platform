import type { ReactNode } from "react"
import Link from "next/link"
import { Check, CircleDashed } from "lucide-react"

import { PageHeading } from "@/components/gradia/operating-panel"
import { CalendarPanel } from "@/components/gradia/playbook/calendar-panel"
import { ConfirmMenu, WeeklyToggle } from "@/components/gradia/playbook/small-controls"
import { HoursForm } from "@/components/gradia/playbook/hours-form"
import { MenuFiller } from "@/components/gradia/playbook/menu-filler"
import { Noticed } from "@/components/gradia/playbook/noticed"
import { OffersPanel } from "@/components/gradia/playbook/offers-panel"
import { buttonVariants } from "@/components/ui/button"
import type { PlaybookView as PlaybookData } from "@/lib/data/playbook"
import type { Basic } from "@/lib/playbook"
import { dayOffLabel } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import { formatWorkingHours } from "@/lib/working-hours"

const T = STRINGS.playbook
const BASICS: readonly Basic[] = ["calendar", "menu", "hours"]

/** One page for everything Gradia works from. What still needs a yes is first, and each piece is fixed where it's read. */
export function PlaybookView({ p, readerOn, emailOn }: { p: PlaybookData; readerOn: boolean; emailOn: boolean }) {
  const left = p.missing.length
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <PageHeading title={T.title} summary={T.summary} />

      <section aria-labelledby="ready-heading" className="rounded-md border border-border bg-card p-4 shadow-sm sm:p-5">
        <h2 id="ready-heading" className="flex items-center gap-2 text-base font-semibold text-foreground">
          {left === 0 ? <Check className="size-5 text-status-success-fg" aria-hidden /> : null}{left === 0 ? T.ready.title : T.needs(left)}
        </h2>
        {left === 0 ? <p className="text-sm text-muted-foreground">{T.ready.body}</p> : (
          <ul className="mt-3 grid gap-3">
            {BASICS.map((key) => {
              const done = !p.missing.includes(key)
              const say = key === "calendar" && p.calendar.choose ? T.basics.pick : T.basics[key]
              return (
                <li key={key} className="flex items-start gap-3">
                  {done ? <Check className="mt-0.5 size-4 shrink-0 text-status-success-fg" aria-label="Done" /> : <CircleDashed className="mt-0.5 size-4 shrink-0 text-status-warning-fg" aria-label="To do" />}
                  <div className="min-w-0">
                    {done ? <p className="text-sm text-muted-foreground">{say.title}</p> : <><a href={`#${key}`} className="text-sm font-medium text-accent-text underline-offset-4 hover:underline">{say.title}</a><p className="text-sm text-muted-foreground">{say.body}</p></>}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <Noticed items={p.noticed} />

      <Section id="calendar" title={T.calendar.title}><CalendarPanel facts={p.calendar} back="/playbook#calendar" /></Section>

      <Section id="menu" title={T.menu.title} body={p.services.length > 0 && !p.menuConfirmed ? T.menu.confirmBody : undefined}>
        {p.services.length === 0 ? <><p className="mb-4 text-sm text-muted-foreground">{T.menu.empty}</p><MenuFiller readerOn={readerOn} /></> : (
          <div className="grid gap-4">
            <ul className="divide-y divide-border">
              {p.services.map((s) => (
                <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2 text-sm">
                  <span className="font-medium text-foreground">{s.name}</span>
                  <span className={s.ready ? "text-muted-foreground" : "text-status-warning-fg"}>{s.ready ? <>{s.price} · {s.time}</> : T.menu.needs}</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              {p.menuConfirmed ? null : <ConfirmMenu ready={p.services.some((s) => s.ready)} />}
              <Link href="/settings#services" className={buttonVariants({ variant: "outline", className: "min-h-11" })}>{T.menu.edit}</Link>
            </div>
            <details className="border-t border-border pt-3">
              <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium text-foreground">{T.menu.add}</summary>
              <div className="pt-2"><MenuFiller readerOn={readerOn} /></div>
            </details>
          </div>
        )}
      </Section>

      <Section id="hours" title={T.hours.title}>{p.missing.includes("hours") ? <HoursForm key={JSON.stringify(p.hours)} initial={p.hours} today={p.today} /> : (
          <>
            <p className="text-sm text-foreground">{formatWorkingHours(p.hours.hours)}</p>
            <p className="text-sm text-muted-foreground">{[T.hours.atOnce(p.hours.bays), p.hours.openHolidays ? T.hours.openHolidays : T.hours.closedHolidays, ...p.hours.daysOff.map((d) => `${T.hours.daysOff}: ${dayOffLabel(d)}`)].join(". ")}.</p>
            <details className="mt-3 border-t border-border pt-3">
              <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium text-foreground">{T.hours.change}</summary>
              <div className="pt-2"><HoursForm key={JSON.stringify(p.hours)} initial={p.hours} today={p.today} /></div>
            </details>
          </>
        )}</Section>

      <Section id="offers" title={T.offers.title} body={T.offers.body}><OffersPanel offers={p.offers} services={p.services} today={p.today} /></Section>

      <Section id="winning" title={T.winning.title} body={T.winning.body(180)}>
        {p.winning === null ? <p className="text-sm text-muted-foreground">{T.winning.unread}</p> : p.winning.length === 0 ? <p className="text-sm text-muted-foreground">{T.winning.none}</p> : (
          <ul className="divide-y divide-border">{p.winning.map((w) => <li key={w.service} className="flex items-baseline justify-between gap-4 py-2 text-sm"><span className="font-medium text-foreground">{w.service}</span><span className="font-data text-muted-foreground">{T.winning.won(w.won, w.of)}</span></li>)}</ul>
        )}
      </Section>

      <Section id="rules" title={T.rules.title} body={T.rules.body}>
        {p.rules.length === 0 ? <p className="text-sm text-muted-foreground">{T.rules.none}</p> : <ul className="grid gap-2 text-sm text-foreground">{p.rules.map((r) => <li key={r}>{r}</li>)}</ul>}
        <Link href="/settings#knowledge" className={buttonVariants({ variant: "outline", className: "mt-3 min-h-11" })}>{T.rules.open}</Link>
      </Section>

      <Section id="weekly" title={T.weekly.title} body={T.weekly.body}><WeeklyToggle on={p.weekly} sending={emailOn} /></Section>

      <Link href="/setup" className="inline-flex min-h-11 items-center text-sm text-accent-text underline-offset-4 hover:underline">{T.details}</Link>
    </div>
  )
}

function Section({ id, title, body, children }: { id: string; title: string; body?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-20 rounded-md border border-border bg-card p-4 shadow-sm sm:p-5">
      <h2 id={`${id}-heading`} className="text-base font-semibold text-foreground">{title}</h2>
      {body ? <p className="text-sm text-muted-foreground">{body}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  )
}
