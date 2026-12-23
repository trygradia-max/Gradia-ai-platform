import Link from "next/link"
import {
  Check, ChevronDown, Circle, CircleDot, CircleHelp, CircleMinus, Clock3, Info, Lock, TriangleAlert, type LucideIcon,
} from "lucide-react"

import { CallsPill } from "@/components/gradia/home/side-panels"
import { SetupJourneyPanel } from "@/components/gradia/setup-journey-panel"
import { DetailRows, PageHeading, Panel, PanelBody, PanelNote, panelButton } from "@/components/gradia/operating-panel"
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill"
import type { IntakeSource } from "@/lib/intake-sources"
import type { SetupReadiness, SetupState, SetupStep } from "@/lib/setup-readiness"
import type { SetupJourney } from "@/lib/setup-journey"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

const T = STRINGS.pages.setup

const STATE: Record<SetupState, { tone: StatusPillTone; icon: LucideIcon; marker: string }> = {
  complete: { tone: "good", icon: Check, marker: "bg-status-success-bg text-status-success-fg" },
  in_review: { tone: "warn", icon: Clock3, marker: "bg-status-info-bg text-status-info-fg" },
  test_ready: { tone: "accent", icon: Info, marker: "bg-status-info-bg text-status-info-fg" },
  needs_you: { tone: "warn", icon: CircleDot, marker: "bg-status-warning-bg text-status-warning-fg" },
  attention: { tone: "bad", icon: TriangleAlert, marker: "bg-status-danger-bg text-status-danger-fg" },
  not_started: { tone: "muted", icon: Circle, marker: "bg-muted text-muted-foreground" },
  locked: { tone: "muted", icon: Lock, marker: "bg-muted text-muted-foreground" },
  unavailable: { tone: "muted", icon: CircleMinus, marker: "bg-muted text-muted-foreground" },
  unknown: { tone: "warn", icon: CircleHelp, marker: "bg-status-warning-bg text-status-warning-fg" },
}

function RowBody({ step }: { step: SetupStep }) {
  const { tone, icon: Icon, marker } = STATE[step.state]
  return (
    <>
      <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full", marker)} aria-hidden>
        <Icon className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block text-base font-medium text-foreground">{step.title}</span>
        <span className="block text-xs break-words text-muted-foreground">{step.detail}</span>
      </span>
      <StatusPill tone={tone} size="default" className="shrink-0 py-0.5" icon={<Icon className="size-3" aria-hidden />}>
        {step.badge}
      </StatusPill>
    </>
  )
}

const ROW = "flex items-center gap-3 px-4 py-3"

function StepRow({ step, open }: { step: SetupStep; open: boolean }) {
  if (!step.hold) {
    return (
      <li className={cn(ROW, "border-t border-border")} data-step={step.id} data-state={step.state}>
        <RowBody step={step} />
        <span className="size-4 shrink-0" aria-hidden />
      </li>
    )
  }
  return (
    <li className="border-t border-border" data-step={step.id} data-state={step.state}>
      <details open={open} className="group/step">
        <summary
          className={cn(
            ROW,
            "cursor-pointer list-none outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden"
          )}
        >
          <RowBody step={step} />
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-open/step:rotate-180" aria-hidden />
        </summary>
        <div className="flex flex-col items-start gap-2 bg-muted p-4">
          <p className="text-base font-medium text-foreground">{T.holdTitle}</p>
          <p className="text-xs text-muted-foreground">{step.hold.body}</p>
          <Link href={step.hold.href} className={panelButton()}>
            {step.hold.action}
          </Link>
        </div>
      </details>
    </li>
  )
}

/** One way an inquiry can arrive: what has been shown to work, and the one place to act. */
function SourceRow({ source }: { source: IntakeSource }) {
  const { tone, icon: Icon, marker } = STATE[source.state]
  return (
    <li className="flex gap-3 border-t border-border px-4 py-3" data-source={source.id} data-state={source.state}>
      <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full", marker)} aria-hidden>
        <Icon className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-base font-medium text-foreground">{source.title}</p>
          <StatusPill tone={tone} size="default" className="shrink-0 py-0.5" icon={<Icon className="size-3" aria-hidden />}>
            {source.badge}
          </StatusPill>
        </div>
        <p className="text-xs break-words text-muted-foreground">{source.detail}</p>
        {source.action ? (
          <Link
            href={source.action.href}
            className="inline-flex min-h-11 items-center text-xs text-accent-text underline underline-offset-4 md:min-h-6"
          >
            {source.action.label}
          </Link>
        ) : null}
      </div>
    </li>
  )
}

/**
 * Setup. The path to a first lead comes first and owns the page's one primary
 * action; the checklist below says what else is on record, the Test card says
 * whether a test call can be placed, and the Live card says which switches are on.
 * Nothing here sends, calls, activates or changes a setting.
 */
export function SetupReadinessView({ setup, journey }: { setup: SetupReadiness; journey: SetupJourney }) {
  const { test, live } = setup
  const J = T.journey
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <PageHeading
        title={T.title}
        summary={journey.summary}
        actions={
          journey.next ? (
            <Link href={journey.next.href} className={panelButton("default")}>
              {journey.next.label}
            </Link>
          ) : (
            <Link href="/dashboard" className={panelButton()}>
              {J.doneAction}
            </Link>
          )
        }
      />

      <SetupJourneyPanel journey={journey} />

      <Link href="/settings#integrations" className="flex min-h-14 items-center justify-between gap-4 rounded-xl bg-card px-5 py-4 ring-1 ring-border transition-colors hover:bg-raised">
        <span className="space-y-1">
          <span className="block font-medium">Already using another system?</span>
          <span className="block text-sm text-muted-foreground">Customer imports are optional. Start with new inquiries or bring over contacts from Jobber, Housecall Pro or Urable.</span>
        </span>
        <span className="shrink-0 text-sm font-medium text-accent-text">View tools →</span>
      </Link>

      <Panel id="setup-sources" title={T.sources.title} subtitle={T.sources.subtitle}>
        <ul>
          {setup.sources.map((source) => (
            <SourceRow key={source.id} source={source} />
          ))}
        </ul>
      </Panel>

      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-foreground">{T.checklistTitle}</h2>
        <p className="text-xs text-muted-foreground">
          {[T.checklistSummary(setup.complete, setup.total), setup.unknown > 0 ? T.summaryUnknown(setup.unknown) : null].filter(Boolean).join(" ")}
        </p>
      </div>

      <div
        role="progressbar"
        aria-label={T.progressLabel}
        aria-valuemin={0}
        aria-valuemax={setup.total}
        aria-valuenow={setup.complete}
        aria-valuetext={T.progressValue(setup.complete, setup.total)}
        className="flex h-2 overflow-hidden rounded-full bg-muted"
      >
        <div className="bg-primary" style={{ width: `${(setup.complete / setup.total) * 100}%` }} />
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-6">
          {setup.groups.map((group) => (
            <Panel key={group.id} id={`setup-${group.id}`} title={group.title} subtitle={T.groupComplete(group.complete, group.steps.length)}>
              <ul>
                {group.steps.map((step) => (
                  <StepRow key={step.id} step={step} open={step.id === setup.current} />
                ))}
              </ul>
            </Panel>
          ))}
        </div>

        <div className="min-w-0 space-y-6">
          <Panel id="setup-test" title={T.test.title} subtitle={T.test.subtitle}>
            <PanelBody>
              <StatusPill
                tone={test.state === "ready" ? "accent" : test.state === "unknown" ? "warn" : "muted"}
                size="default"
                className="py-0.5"
                icon={test.state === "unknown" ? <CircleHelp className="size-3" aria-hidden /> : <Info className="size-3" aria-hidden />}
              >
                {T.test.state[test.state]}
              </StatusPill>
              <DetailRows
                rows={[
                  { label: T.test.callsLabel, value: T.test.calls },
                  { label: T.test.messagesLabel, value: T.test.messages },
                  { label: T.test.calendarLabel, value: T.test.calendar },
                  ...(test.missing.length ? [{ label: T.test.missingLabel, value: test.missing.join(", ") }] : []),
                  { label: T.test.lastLabel, value: test.lastRun },
                ]}
              />
              <PanelNote>{T.test.note}</PanelNote>
              <Link href="/settings#voice" className={panelButton()}>
                {T.test.open}
              </Link>
            </PanelBody>
          </Panel>

          <Panel id="setup-live" title={T.live.title} subtitle={T.live.subtitle}>
            <PanelBody>
              <CallsPill view={live.calls} label={T.live.state[live.calls]} />
              <DetailRows
                rows={[
                  { label: T.live.callsLabel, value: live.callsDetail },
                  { label: T.live.messagesLabel, value: live.messagesDetail },
                  { label: T.live.bookingsLabel, value: T.live.bookings },
                ]}
              />
              <PanelNote>{T.live.note}</PanelNote>
            </PanelBody>
          </Panel>

          <details className="group/optional overflow-hidden rounded-md border border-border bg-card">
            <summary className="flex cursor-pointer list-none items-center gap-3 p-4 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block text-base font-medium text-foreground">{T.optionalTitle}</span>
                <span className="block text-xs text-muted-foreground">{T.optionalSubtitle}</span>
              </span>
              <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-open/optional:rotate-180" aria-hidden />
            </summary>
            <ul>
              {setup.optional.map((channel) => (
                <li key={channel.key} className="space-y-1 border-t border-border px-4 py-3">
                  <p className="text-base font-medium text-foreground">
                    {channel.title} <span className="text-xs font-normal text-muted-foreground">· {channel.label}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">{channel.detail}</p>
                  <Link href={channel.href} className="inline-flex min-h-11 items-center text-xs text-accent-text underline underline-offset-4 md:min-h-6">
                    {T.optionalManage(channel.title)}
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        </div>
      </div>
    </div>
  )
}
