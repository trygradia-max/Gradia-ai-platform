"use client"

import * as React from "react"
import Link from "next/link"
import { Check, CircleAlert, ExternalLink, FileText, Loader2, Mail, MessageSquare } from "lucide-react"
import { toast } from "sonner"

import { markQuoteAsSent, markQuoteSharedByOwner, sendQuote, type QuoteListEntry } from "@/app/actions/quotes"
import { Button, buttonVariants } from "@/components/ui/button"
import { formatPriceUsd } from "@/lib/service-pricing"
import { STRINGS } from "@/lib/strings"
import { quotePath } from "@/lib/quotes"
import type { QuoteStatus } from "@/lib/types/database"

/**
 * Quotes tab (C3b) — status-grouped list. Every row has an owner-clickable
 * action: send a draft, open the public page, copy the link.
 */

const S = STRINGS.pages.customers.quoteSend

/** "check" is a draft whose message was already started: it is not waiting to be sent. */
type GroupKey = QuoteStatus | "check"
const groupOf = (q: QuoteListEntry): GroupKey =>
  q.status === "draft" && q.send && q.send !== "unreadable" ? "check" : q.status

const GROUPS: { status: GroupKey; title: string; blurb: string }[] = [
  { status: "check", title: S.heading, blurb: S.blurb },
  { status: "draft", title: "Drafts", blurb: "Priced but not sent — one tap to send." },
  { status: "sent", title: "Sent", blurb: "Waiting on the customer." },
  { status: "viewed", title: "Opened", blurb: "They've looked — a nudge works here." },
  { status: "accepted", title: "Accepted", blurb: "Won — get them scheduled." },
  { status: "booked", title: "Booked", blurb: "Accepted and on the calendar." },
  { status: "declined", title: "Declined", blurb: "Passed this time." },
  { status: "expired", title: "Expired", blurb: "Past their validity date." },
]

function relTime(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000))
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

export function QuotesList({ quotes }: { quotes: QuoteListEntry[] | null }) {
  const [sending, setSending] = React.useState<string | null>(null)
  const [rows, setRows] = React.useState(quotes ?? [])
  const [copied, setCopied] = React.useState<string | null>(null)
  const change = (id: string, patch: Partial<QuoteListEntry>) =>
    setRows((prev) => prev.map((q) => (q.id === id ? { ...q, ...patch } : q)))

  async function sendDraft(id: string, via: "sms" | "email") {
    setSending(id)
    const result = await sendQuote(id, via)
    setSending(null)
    if (!result.ok) {
      toast[result.held ? "info" : "error"](
        result.held ? `Waiting in Approvals: ${result.error}` : result.error
      )
      // The row says where the message stands, so it is not offered as unsent again.
      if (result.send) change(id, { send: result.send })
      return
    }
    toast.success(via === "sms" ? S.sentByText : S.sentByEmail)
    change(id, { status: "sent", send: null })
  }

  async function markSent(id: string, mark: typeof markQuoteAsSent) {
    setSending(id)
    const result = await mark(id)
    setSending(null)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.success(S.marked)
    change(id, { status: "sent", send: null })
  }

  function copyLink(q: QuoteListEntry) {
    if (!q.public_token) return
    void navigator.clipboard.writeText(`${window.location.origin}${quotePath(q.public_token)}`)
    const waiting = q.send && q.send !== "unreadable" && q.send.state === "waiting"
    toast.success(waiting ? S.copiedWaiting : S.copied)
    // A draft's link refuses an answer, so the owner is asked whether they are sending it themselves.
    if (q.status === "draft" && !waiting) setCopied(q.id)
  }

  if (!quotes) {
    return (
      <p role="alert" className="flex items-center gap-2 rounded-md border border-border/60 bg-card px-4 py-6 text-sm text-status-warning-fg">
        <CircleAlert className="size-4 shrink-0" aria-hidden />
        {S.listUnreadable}
      </p>
    )
  }

  if (rows.length === 0) {
    return (
      <div className="rounded-md border border-border/60 bg-card px-6 py-16 text-center">
        <FileText className="mx-auto size-6 text-muted-foreground" aria-hidden />
        <p className="mt-3 font-display text-xl text-foreground">
          No quotes <span className="italic">yet</span>.
        </p>
        <p className="mx-auto mt-1.5 max-w-sm text-sm text-muted-foreground">
          Price a job once and send it as a link — the customer can accept and
          book from their phone.
        </p>
        <Link
          href="/customers/quotes/new"
          className="mt-4 inline-flex h-10 items-center rounded-sm bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
        >
          New quote
        </Link>
      </div>
    )
  }

  return (
    <div className="space-y-8">
      {GROUPS.map((g) => {
        const items = rows.filter((q) => groupOf(q) === g.status)
        if (items.length === 0) return null
        return (
          <section key={g.status} className="space-y-3">
            <div>
              <p className="label-eyebrow text-muted-foreground/70">
                {g.title} · {items.length}
              </p>
              <p className="text-sm text-muted-foreground">
                {items.some((q) => q.send === "unreadable") ? S.unreadableDrafts : g.blurb}
              </p>
            </div>
            <ul className="divide-y divide-border/60 rounded-md border border-border/60">
              {items.map((q) => {
                const send = q.send && q.send !== "unreadable" ? q.send : null
                return (
                <li
                  key={q.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">
                      {q.customer_name ?? "Customer"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-data">{formatPriceUsd(q.total_cents)}</span>
                      {" · "}
                      {(q.line_items ?? []).length} item
                      {(q.line_items ?? []).length === 1 ? "" : "s"}
                      {" · "}
                      {relTime(q.created_at)}
                      {/* Who drafted it is on record; where the request came from is not. */}
                      {q.created_by === "agent" ? ` · ${STRINGS.pages.customers.draftedByGradia}` : ""}
                    </p>
                    {send ? (
                      <p className="mt-1 flex max-w-xl gap-1.5 text-sm text-status-warning-fg">
                        <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                        {S.state[send.state][send.via]}
                      </p>
                    ) : q.status === "draft" && !q.reach.sms && !q.reach.email ? (
                      <p className="mt-1 max-w-xl text-sm text-muted-foreground">{S.noReach}</p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {send?.state === "unmarked" ? (
                      <Button type="button" size="sm" className="min-h-11 gap-1.5 sm:min-h-8" disabled={sending === q.id} onClick={() => markSent(q.id, markQuoteAsSent)}>
                        {sending === q.id ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Check className="size-3.5" aria-hidden />}
                        {S.mark}
                      </Button>
                    ) : send ? (
                      <Link href={`/approvals/${send.actionId}`} className={buttonVariants({ size: "sm", className: "min-h-11 sm:min-h-8" })}>
                        {send.state === "waiting" ? S.openApproval : S.openRecord}
                      </Link>
                    ) : q.status === "draft" ? (
                      (["sms", "email"] as const).filter((via) => q.reach[via]).map((via, i) => {
                        const Icon = sending === q.id ? Loader2 : via === "sms" ? MessageSquare : Mail
                        return (
                          <Button
                            key={via}
                            type="button"
                            size="sm"
                            variant={i === 0 ? "default" : "outline"}
                            className="min-h-11 gap-1.5 sm:min-h-8"
                            disabled={sending === q.id}
                            onClick={() => sendDraft(q.id, via)}
                          >
                            <Icon className={sending === q.id ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden />
                            {via === "sms" ? S.byText : S.byEmail}
                          </Button>
                        )
                      })
                    ) : null}
                    {q.status === "draft" && !send && !q.reach.sms && !q.reach.email ? (
                      <Link href={`/customers/${q.customer_id}`} className={buttonVariants({ size: "sm", className: "min-h-11 sm:min-h-8" })}>
                        {S.openCustomer}
                      </Link>
                    ) : null}
                    {q.status === "accepted" ? (
                      <Link href={`/customers/bookings/new?quote=${q.id}`} className={buttonVariants({ size: "sm", className: "h-8" })}>
                        {STRINGS.pages.customers.leadBooking.book}
                      </Link>
                    ) : null}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8"
                      onClick={() => copyLink(q)}
                    >
                      Copy link
                    </Button>
                    {q.public_token ? (
                      <Link
                        href={quotePath(q.public_token)}
                        target="_blank"
                        className="text-muted-foreground transition-colors hover:text-foreground"
                        aria-label="Open the public quote page"
                      >
                        <ExternalLink className="size-4" aria-hidden />
                      </Link>
                    ) : null}
                  </div>
                  {copied === q.id && q.status === "draft" && send?.state !== "unmarked" ? (
                    <div role="status" className="flex basis-full flex-wrap items-center justify-between gap-2 rounded-sm bg-muted/40 px-3 py-2">
                      <p className="text-sm text-foreground">{S.sharedAsk}</p>
                      <Button type="button" variant="outline" size="sm" className="min-h-11 gap-1.5 sm:min-h-8" disabled={sending === q.id} onClick={() => markSent(q.id, markQuoteSharedByOwner)}>
                        <Check className="size-3.5" aria-hidden />
                        {S.mark}
                      </Button>
                    </div>
                  ) : null}
                </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
