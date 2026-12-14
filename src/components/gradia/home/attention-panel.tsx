import Link from "next/link"
import { CalendarPlus, CircleAlert, CircleDashed, ClipboardCheck, Info, Pencil, TriangleAlert, X, type LucideIcon } from "lucide-react"

import { Panel, PanelUnavailable, WorkRow, panelButton } from "@/components/gradia/operating-panel"
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill"
import type { AttentionItem, AttentionKind, AttentionView } from "@/lib/operating-home"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.home.attention
const VISIBLE = 5

const BADGE: Record<AttentionKind, { tone: StatusPillTone; icon: LucideIcon }> = {
  unconfirmed: { tone: "warn", icon: CircleAlert },
  conflict: { tone: "bad", icon: X },
  accepted: { tone: "warn", icon: CalendarPlus },
  unchecked: { tone: "warn", icon: TriangleAlert },
  edit: { tone: "warn", icon: Pencil },
  approval: { tone: "warn", icon: ClipboardCheck },
  identity: { tone: "accent", icon: Info },
  unfiled: { tone: "warn", icon: CircleDashed },
}

function Row({ item }: { item: AttentionItem }) {
  const { tone, icon: Icon } = BADGE[item.kind]
  return (
    <WorkRow
      title={item.title}
      facts={[item.why, item.next].filter((f): f is { label: string; text: string } => f !== null)}
      detail={
        <>
          {item.detail}
          {item.also ? (
            <>
              {" · "}
              <Link href={item.also.href} className="text-accent-text underline underline-offset-4">
                {item.also.label}
              </Link>
            </>
          ) : null}
        </>
      }
      badge={
        <StatusPill tone={tone} size="default" className="py-0.5" icon={<Icon className="size-3" aria-hidden />}>
          {T.badge[item.kind]}
        </StatusPill>
      }
    >
      {/* A link to the source record. Approving happens there, with the full evidence. */}
      <Link href={item.href} className={panelButton()}>
        {item.action}
        <span className="sr-only">: {item.title}, {item.detail}</span>
      </Link>
    </WorkRow>
  )
}

export function AttentionPanel({ view }: { view: AttentionView }) {
  return (
    <Panel id="attention" title={T.title} subtitle={T.subtitle}>
      {view.status === "unavailable" ? (
        <PanelUnavailable title={T.unavailableTitle} body={T.unavailableBody} action={{ label: T.openApprovals, href: "/approvals" }} />
      ) : view.items.length === 0 && view.accepted === null ? null : view.items.length === 0 ? (
        <div className="space-y-1 border-t border-border px-4 py-5">
          <p className="text-base font-medium text-foreground">{T.emptyTitle}</p>
          <p className="text-xs text-muted-foreground">{T.emptyBody}</p>
        </div>
      ) : (
        <>
          <ul>
            {view.items.slice(0, VISIBLE).map((item) => (
              <Row key={item.key} item={item} />
            ))}
          </ul>
          {view.items.length > VISIBLE ? (
            <details className="border-t border-border">
              <summary className="flex min-h-11 cursor-pointer items-center px-4 text-xs font-medium text-accent-text outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50">
                {T.more(view.items.length - VISIBLE)}
              </summary>
              <ul>
                {view.items.slice(VISIBLE).map((item) => (
                  <Row key={item.key} item={item} />
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
      {view.status === "ready" && view.accepted === null ? (
        <p className="flex flex-wrap items-center gap-x-3 border-t border-border px-4 py-2 text-xs text-muted-foreground">
          {T.acceptedUnread}
          <Link href="/customers?tab=quotes" className="inline-flex min-h-11 items-center text-accent-text underline underline-offset-4 md:min-h-6">
            {T.openQuotes}
          </Link>
        </p>
      ) : null}
      {view.status === "ready" && view.hasMore ? (
        <p className="flex flex-wrap items-center gap-x-3 border-t border-border px-4 py-2 text-xs text-muted-foreground">
          {T.partial}
          <Link href="/approvals" className="inline-flex min-h-11 items-center text-accent-text underline underline-offset-4 md:min-h-6">
            {T.seeAll}
          </Link>
        </p>
      ) : null}
    </Panel>
  )
}
