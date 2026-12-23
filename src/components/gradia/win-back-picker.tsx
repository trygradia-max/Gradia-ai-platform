"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Loader2, Mail, MessageSquareText } from "lucide-react"
import { toast } from "sonner"

import { prepareWinBack } from "@/app/actions/win-back"
import { Panel, PanelBody, PanelNote, panelButton } from "@/components/gradia/operating-panel"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import type { QuietReason } from "@/lib/data/win-back"
import { STRINGS } from "@/lib/strings"
import { WIN_BACK_LIMIT } from "@/lib/win-back"

const T = STRINGS.pages.winBack

export type QuietPerson = { id: string; name: string | null; lastVisit: string; lastService: string | null; channel: "sms" | "email" | null; why: QuietReason | null }

const label = (p: QuietPerson) => p.name?.trim() || STRINGS.pages.home.today.noCustomer

export function WinBackPicker({ shopName, people }: { shopName: string; people: QuietPerson[] }) {
  const router = useRouter()
  const ready = people.filter((p) => p.channel)
  const notReady = people.filter((p) => !p.channel)
  const [picked, setPicked] = React.useState<ReadonlySet<string>>(() => new Set())
  const [message, setMessage] = React.useState<string>(T.defaultMessage)
  const [busy, setBusy] = React.useState(false)
  const [done, setDone] = React.useState<string | null>(null)
  const chosen = ready.filter((p) => picked.has(p.id))
  const all = ready.length > 0 && chosen.length === Math.min(ready.length, WIN_BACK_LIMIT)

  function toggle(id: string) {
    setPicked((now) => {
      const next = new Set(now)
      if (next.has(id)) next.delete(id)
      else if (next.size < WIN_BACK_LIMIT) next.add(id)
      return next
    })
  }

  async function prepare() {
    if (!message.trim()) return void toast.error(T.empty)
    setBusy(true)
    const result = await prepareWinBack({ customerIds: chosen.map((p) => p.id), message }).catch(() => ({ ok: false as const, error: T.failed }))
    setBusy(false)
    if (!result.ok) return void toast.error(result.error)
    setPicked(new Set())
    setDone([T.prepared(result.prepared), result.skipped > 0 ? T.skipped(result.skipped) : null].filter(Boolean).join(" "))
    router.refresh()
  }

  if (people.length === 0) return <p className="rounded-md border border-border bg-card p-6 text-base text-muted-foreground">{T.none}</p>

  const first = chosen[0]
  const preview = first
    ? message
        .replaceAll("{customer_name}", first.name?.trim().split(/\s+/)[0] || "there")
        .replaceAll("{shop_name}", shopName)
        .replaceAll("{last_service}", first.lastService ?? "last visit")
    : null

  return (
    <div className="space-y-6">
      {done ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-status-success-bg px-4 py-3 text-base text-status-success-fg">
          <p>{done}</p>
          <Link href="/approvals" className={panelButton()}>{T.open}</Link>
        </div>
      ) : null}

      <Panel id="win-back-ready" title={T.ready(ready.length)} subtitle={ready.length > 0 ? T.limit(WIN_BACK_LIMIT) : T.readyNone}>
        {ready.length > 0 ? (
          <>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 border-t border-border px-4 text-xs font-medium text-muted-foreground">
              <input type="checkbox" className="size-4 accent-primary" checked={all} onChange={() => setPicked(all ? new Set() : new Set(ready.slice(0, WIN_BACK_LIMIT).map((p) => p.id)))} />
              {T.selectAll}
            </label>
            <ul>
              {ready.map((p) => {
                const Icon = p.channel === "sms" ? MessageSquareText : Mail
                return (
                  <li key={p.id} className="border-t border-border">
                    <label className="flex min-h-14 cursor-pointer items-center gap-3 px-4 py-2 transition-colors duration-(--duration-fast) hover:bg-accent">
                      <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-base font-medium text-foreground">{label(p)}</span>
                        <span className="block text-xs text-muted-foreground">{T.lastVisit(p.lastVisit, p.lastService)}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                        <Icon className="size-3.5" aria-hidden />
                        {T.by[p.channel!]}
                      </span>
                    </label>
                  </li>
                )
              })}
            </ul>
          </>
        ) : null}
      </Panel>

      {ready.length > 0 ? (
        <Panel id="win-back-message" title={T.message}>
          <PanelBody className="items-stretch gap-3">
            <Label htmlFor="win-back-text" className="sr-only">{T.message}</Label>
            <Textarea id="win-back-text" rows={4} maxLength={600} value={message} onChange={(e) => setMessage(e.target.value)} aria-describedby="win-back-help" />
            <div id="win-back-help"><PanelNote>{T.messageHelp}</PanelNote></div>
            <div className="space-y-1 rounded-sm border border-border bg-muted px-3 py-2">
              <p className="text-xs font-medium text-muted-foreground">{T.preview}{first ? `: ${label(first)}` : ""}</p>
              <p className="text-base break-words whitespace-pre-wrap text-foreground">{preview ?? T.previewPick}</p>
            </div>
            <Button type="button" className="min-h-11 self-start" disabled={busy || chosen.length === 0} onClick={prepare}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {T.prepare(chosen.length)}
            </Button>
          </PanelBody>
        </Panel>
      ) : null}

      {notReady.length > 0 ? (
        <Panel id="win-back-not-ready" title={T.notReady(notReady.length)} subtitle={T.notReadyBody}>
          <ul>
            {notReady.map((p) => (
              <li key={p.id} className="flex min-h-14 items-center gap-3 border-t border-border px-4 py-2">
                <span className="min-w-0 flex-1">
                  <Link href={`/customers/${p.id}`} className="block truncate text-base font-medium text-foreground underline-offset-2 hover:underline">{label(p)}</Link>
                  <span className="block text-xs text-muted-foreground">{T.lastVisit(p.lastVisit, p.lastService)}</span>
                </span>
                <span className="max-w-[45%] shrink-0 text-right text-xs text-muted-foreground">{p.why ? T.why[p.why] : null}</span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  )
}
