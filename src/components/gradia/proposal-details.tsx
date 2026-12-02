import type { ReactNode } from "react"
import Link from "next/link"

import type { ProposalCustomer, QuotePreview } from "@/lib/data/proposal-context"
import { readAppointmentChange, readQuoteProposal } from "@/lib/proposal-view"
import { formatPriceUsd } from "@/lib/service-pricing"
import { formatShortDate, formatTime } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import type { PendingActionRow } from "@/lib/types/database"

const A = STRINGS.pages.approvals
const R = A.review

type CustomerLookup = { status: "found"; customer: ProposalCustomer } | { status: "none" | "unreadable" }

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 py-2 text-sm sm:flex-row sm:gap-3">
      <dt className="shrink-0 text-muted-foreground sm:w-36">{label}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </div>
  )
}

/**
 * Why the proposal exists, who it is about, and what approving does. The "why"
 * renders only from the decision log; the customer link only for one exact match.
 */
export function ProposalContext({
  type,
  why,
  customer,
}: {
  type: PendingActionRow["action_type"]
  why: string | null
  customer: CustomerLookup
}) {
  return (
    <dl className="divide-y divide-border rounded-md bg-card px-5 ring-1 ring-border sm:px-6">
      {why ? <Row label={A.why}>{why}</Row> : null}
      <Row label={R.customer}>
        {customer.status === "found" ? (
          <Link href={`/customers/${customer.customer.id}`} className="text-accent-text underline underline-offset-4">
            {A.openCustomer}
            {customer.customer.name ? `: ${customer.customer.name}` : ""}
          </Link>
        ) : customer.status === "unreadable" ? (
          <span className="text-status-warning-fg">{STRINGS.pages.customers.record.unreadable}</span>
        ) : (
          <span className="text-muted-foreground">{A.noCustomer}</span>
        )}
      </Row>
      <Row label={A.ifApproved}>{STRINGS.help.approvals[type]}</Row>
    </dl>
  )
}

/** The exact content of a proposal that is reviewed as shown (no editor). */
export function ProposalFacts({
  item,
  preview,
  zone,
}: {
  item: Pick<PendingActionRow, "action_type" | "payload">
  preview: QuotePreview | null
  zone: string
}) {
  const when = (iso: string) => `${formatShortDate(iso, zone)}, ${formatTime(iso, zone)}`
  if (item.action_type === "create_quote") {
    const q = readQuoteProposal(item.payload)
    return (
      <dl>
        <Row label={R.customer}>{q.customerName ?? "Unknown customer"}</Row>
        {q.phone ? <Row label={R.phone}><span className="font-data">{q.phone}</span></Row> : null}
        {q.vehicle ? <Row label={R.vehicle}>{q.vehicle}</Row> : null}
        <Row label={R.services}>
          {preview && preview.lines.length > 0 ? (
            <ul className="space-y-0.5">
              {preview.lines.map((line) => (
                <li key={line.name} className="flex flex-wrap justify-between gap-x-4">
                  <span>{line.name}</span>
                  <span className="font-data">{formatPriceUsd(line.cents)}</span>
                </li>
              ))}
            </ul>
          ) : q.services.length ? (
            q.services.join(", ")
          ) : (
            R.servicesNone
          )}
          <span className="mt-1 block text-xs text-muted-foreground">
            {!preview
              ? A.quote.pricedOnApproval
              : preview.lines.length === 0
                ? A.quote.noneMatched
                : A.quote.priceToday(preview.size)}
          </span>
          {preview && preview.unmatched.length > 0 && preview.lines.length > 0 ? (
            <span className="mt-1 block text-xs text-status-warning-fg">
              {A.quote.unmatched(preview.unmatched.join(", "))}
            </span>
          ) : null}
        </Row>
        {q.notes ? <Row label={R.note}>{q.notes}</Row> : null}
      </dl>
    )
  }
  const c = readAppointmentChange(item.payload)
  const availability = (item.payload as { availability?: { conflicts?: { severity?: string }[] } }).availability
  const blocked = Boolean(availability?.conflicts?.some((x) => x.severity === "blocking"))
  return (
    <dl>
      <Row label={R.customer}>{c.customerName ?? "Unknown customer"}</Row>
      {c.phone ? <Row label={R.phone}><span className="font-data">{c.phone}</span></Row> : null}
      <Row label={R.service}>{c.service ?? "Booking"}</Row>
      {c.currentAt ? <Row label={R.currentTime}>{when(c.currentAt)}</Row> : null}
      {item.action_type === "reschedule_appointment" && (c.requestedAt || c.requestedText) ? (
        <Row label={R.requestedTime}>
          {c.requestedAt ? when(c.requestedAt) : c.requestedText}
          {blocked ? (
            <span className="mt-1 block text-xs text-status-warning-fg">
              {STRINGS.conflicts.warningTitle}.{" "}
              <Link href="/approvals" className="underline underline-offset-4">
                {A.decided.backToQueue}
              </Link>
            </span>
          ) : null}
        </Row>
      ) : null}
      {c.reason ? <Row label={R.note}>{c.reason}</Row> : null}
    </dl>
  )
}
