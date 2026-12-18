import Link from "next/link"
import { CircleHelp, FlaskConical, Phone, PhoneOff, TriangleAlert, type LucideIcon } from "lucide-react"

import { DetailRows, Panel, PanelBody, PanelNote, PanelUnavailable, panelButton } from "@/components/gradia/operating-panel"
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill"
import type { ChannelKey } from "@/lib/channel-readiness"
import type { OperatingHome } from "@/lib/data/operating-home"
import { formatCents, type Amount, type CallSwitchView } from "@/lib/operating-home"
import { formatShortDate, formatTime, inWindow, shopDay } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.home

const CALLS: Record<CallSwitchView, { tone: StatusPillTone; icon: LucideIcon }> = {
  // A switch position, so it never wears the success tone.
  on: { tone: "accent", icon: Phone },
  on_incomplete: { tone: "warn", icon: TriangleAlert },
  off: { tone: "muted", icon: PhoneOff },
  unknown: { tone: "warn", icon: CircleHelp },
}

function waiting(home: OperatingHome): string {
  const a = home.attention
  if (a.status === "unavailable") return T.unavailable
  const parts = [
    a.accepted ? T.agent.waitingAccepted(a.accepted) : null,
    a.approvals > 0 ? T.agent.waitingApprovals(a.approvals) : null,
    a.identity > 0 ? T.agent.waitingIdentity(a.identity) : null,
    a.unfiled > 0 ? T.agent.waitingUnfiled(a.unfiled) : null,
    a.unconfirmed > 0 ? T.agent.waitingUnconfirmed(a.unconfirmed) : null,
  ].filter(Boolean)
  return parts.length ? `${parts.join(" · ")}${a.hasMore ? "+" : ""}` : T.agent.waitingNone
}

function lastActivity(home: OperatingHome): string {
  if (!home.activity) return T.unavailable
  const latest = home.activity.items[0]
  if (!latest) return home.activity.incomplete ? T.unavailable : T.agent.lastNone
  const today = inWindow(latest.at, shopDay(new Date(home.observedAt), home.zone))
  const at = today ? formatTime(latest.at, home.zone) : formatShortDate(latest.at, home.zone)
  return `${latest.title}, ${at}`
}

export function AgentPanel({ home }: { home: OperatingHome }) {
  const { agent } = home
  return (
    <Panel id="agent" title={T.agent.title} subtitle={T.agent.subtitle}>
      {agent ? (
        <PanelBody>
          <div className="flex flex-wrap gap-2">
            <CallsPill view={agent.calls} label={T.agent.calls[agent.calls]} />
            {agent.practice ? (
              <StatusPill tone="muted" size="default" className="py-0.5" icon={<FlaskConical className="size-3" aria-hidden />}>
                {T.agent.practice}
              </StatusPill>
            ) : null}
          </div>
          <DetailRows
            rows={[
              { label: T.agent.permissionLabel, value: T.agent.permission[agent.permission] },
              { label: T.agent.waitingLabel, value: waiting(home) },
              { label: T.agent.lastLabel, value: lastActivity(home) },
            ]}
          />
          <PanelNote>{T.agent.note}</PanelNote>
          <Link href="/agents" className={panelButton()}>
            {T.agent.open}
          </Link>
        </PanelBody>
      ) : (
        <PanelUnavailable title={T.unavailable} body={T.unavailableBody} />
      )}
    </Panel>
  )
}

export function CallsPill({ view, label }: { view: CallSwitchView; label: string }) {
  const { tone, icon: Icon } = CALLS[view]
  return (
    <StatusPill tone={tone} size="default" className="py-0.5" icon={<Icon className="size-3" aria-hidden />}>
      {label}
    </StatusPill>
  )
}

function money(a: Amount | null, tail: (n: number) => string, none: string): string {
  if (!a) return T.unavailable
  if (a.count === 0) return none
  return `${a.cents === null ? T.money.amountUnknown : formatCents(a.cents)} · ${tail(a.count)}`
}

export function MoneyPanel({ home }: { home: OperatingHome }) {
  const { booked, openQuotes } = home
  const partial = [booked?.all, openQuotes].some((a) => a && a.priced < a.count)
  return (
    <Panel id="money" title={T.money.title} subtitle={T.money.subtitle}>
      <PanelBody>
        <DetailRows
          rows={[
            { label: T.money.booked, value: money(booked?.all ?? null, T.money.jobs, T.metrics.bookedNone) },
            { label: T.money.fromCalls, value: money(booked?.fromCalls ?? null, T.money.ofThose, T.money.noneLinked) },
            { label: T.money.openQuotes, value: money(openQuotes, () => T.money.notCounted, T.metrics.quotesNone) },
          ]}
        />
        <PanelNote>{T.money.note}</PanelNote>
        {partial ? <PanelNote>{T.money.partial}</PanelNote> : null}
      </PanelBody>
    </Panel>
  )
}

const CHANNELS: ChannelKey[] = ["calls", "texting", "email", "meta"]

export function ChannelsPanel({ home }: { home: OperatingHome }) {
  const { channels } = home
  return (
    <Panel id="channels" title={T.channels.title} subtitle={T.channels.subtitle}>
      <PanelBody>
        {channels ? (
          <>
            <DetailRows
              rows={CHANNELS.map((key) => ({
                label: T.channels.names[key],
                value: STRINGS.pages.setup.channelState[channels[key].state],
              }))}
            />
            <details className="w-full">
              <summary className="flex min-h-11 cursor-pointer items-center text-xs font-medium text-accent-text outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:min-h-6">
                {T.channels.details}
              </summary>
              <DetailRows rows={CHANNELS.map((key) => ({ label: T.channels.names[key], value: channels[key].message }))} />
            </details>
          </>
        ) : (
          <p role="alert" className="text-xs text-status-warning-fg">{T.channels.unavailable}</p>
        )}
        <Link href="/setup" className={panelButton()}>
          {T.channels.openSetup}
        </Link>
      </PanelBody>
    </Panel>
  )
}
