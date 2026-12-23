import Link from "next/link"
import { notFound } from "next/navigation"
import {
  ArrowLeft,
  Briefcase,
  CalendarDays,
  Car,
  ClipboardCheck,
  FileText,
  Mail,
  Phone,
  type LucideIcon,
} from "lucide-react"

import { CustomerMergeDialog } from "@/components/gradia/customer-merge-dialog"
import { CustomerSummaryCard } from "@/components/gradia/customer-summary-card"
import { DoNotContactToggle } from "@/components/gradia/do-not-contact-toggle"
import { HeatBadge } from "@/components/gradia/heat-badge"
import { InteractionTimeline } from "@/components/gradia/interaction-timeline"
import { SmsQuickReply } from "@/components/gradia/sms-quick-reply"
import { getMarketingChoices } from "@/app/actions/marketing-choice"
import { DetailSection } from "@/components/gradia/detail-section"
import { MarketingChoices } from "@/components/gradia/marketing-choices"
import { SectionHeader } from "@/components/gradia/section-header"
import {
  buildHeatContext,
  computeHeatScore,
  type HeatScore,
} from "@/lib/scoring"
import {
  StatusPill,
  type StatusPillTone,
} from "@/components/ui/status-pill"
import { connectionStatus } from "@/lib/data/connections"
import {
  getCustomerDetailForCurrentShop,
  type CustomerDetail,
  type CustomerQuoteLine,
} from "@/lib/data/customers"
import { SIZE_CLASS_LABELS } from "@/lib/service-menu"
import { formatPriceUsd } from "@/lib/service-pricing"
import { requireShop } from "@/lib/shop"
import { formatDateTime, resolveTimeZone } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import type {
  AppointmentRow,
  LeadRow,
  LeadStatus,
  QuoteStatus,
  ShopRow,
} from "@/lib/types/database"

export const dynamic = "force-dynamic"

const LEAD_STATUS_TONE: Record<LeadStatus, StatusPillTone> = {
  new: "accent",
  quoted: "warn",
  booked: "good",
}

const LEAD_STATUS_LABEL: Record<LeadStatus, string> = {
  new: "New",
  quoted: "Quoted",
  booked: "Booked",
}

export default async function CustomerDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const detail = await getCustomerDetailForCurrentShop(id)
  if (!detail) notFound()

  const { customer, interactions, leads, appointments, vehicles, quotes, proposals } = detail

  // Determine if Quick Reply should appear: shop has Twilio number
  // AND customer has a phone we can text. Pulled separately so we
  // don't bloat the bundle when the conditions aren't met.
  const shopCtx = await requireShop()
  const supabase = await createClient()
  const { data: shopRow } = await supabase
    .from("shops")
    .select("twilio_phone_number, timezone")
    .eq("id", shopCtx.id)
    .single()
  const shop = shopRow as Pick<ShopRow, "twilio_phone_number" | "timezone"> | null
  const { zone } = resolveTimeZone(shop?.timezone)
  const marketing = await getMarketingChoices(customer.id)
  // One connection truth (UX-001): same predicate as Home/Settings.
  const canSms = Boolean(connectionStatus(shop).sms.connected && customer.phone)

  // Heat of the customer's hottest active lead. Operator looks at this
  // first ("should I prioritize this person right now?").
  let hottest: HeatScore | null = null
  if (leads.length > 0) {
    const activeLeads = leads.filter((l) => l.status !== "booked")
    const target = activeLeads.length > 0 ? activeLeads : leads
    const context = await buildHeatContext(supabase, shopCtx.id, target)
    for (const lead of target) {
      const score = computeHeatScore(lead, context)
      if (!hottest || score.score > hottest.score) hottest = score
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-10">
      <header className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/customers"
            className="group inline-flex min-h-11 items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft
              className="size-3.5 transition-transform duration-200 group-hover:-translate-x-0.5"
              aria-hidden
            />
            Back to customers
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/customers/quotes/new?customer=${customer.id}`}
              className="inline-flex min-h-11 items-center rounded-sm bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover"
            >
              New quote
            </Link>
            <DoNotContactToggle
              customerId={customer.id}
              initial={customer.do_not_contact}
            />
            <CustomerMergeDialog
              winnerId={customer.id}
              winnerName={customer.name}
            />
          </div>
        </div>
        <SectionHeader
          level={1}
          eyebrow="Customer"
          title={
            <span className="inline-flex flex-wrap items-center gap-3">
              {customer.name?.trim() || "Unknown customer"}
              {hottest ? <HeatBadge heat={hottest} showScore /> : null}
            </span>
          }
          subhead="One file. Every channel they've come through, every touchpoint we've had with them."
        />
      </header>

      <WaitingOnYou proposals={proposals} />

      <IdentityCard customer={customer} vehicles={vehicles} />

      {/* C6b — one-tap Whisper summary (metered, DB facts only). */}
      <CustomerSummaryCard customerId={customer.id} />

      {/* minmax(0, …): long text wraps or truncates inside its column instead of widening the page. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <InteractionTimeline interactions={interactions} />
        <PipelineCard leads={leads} appointments={appointments} quotes={quotes} zone={zone} />
      </div>

      <DetailSection eyebrow={M.eyebrow} title={M.title} subhead={M.subhead}>
        <MarketingChoices shopId={shopCtx.id} customerId={customer.id} zone={zone} choices={marketing} />
      </DetailSection>

      {canSms ? (
        <SmsQuickReply
          toPhone={customer.phone!}
          customerName={customer.name}
          customerId={customer.id}
        />
      ) : null}
    </div>
  )
}

const M = STRINGS.pages.customers.marketing
const R = STRINGS.pages.customers.record
const RA = STRINGS.pages.approvals

/** Proposals about this person that wait on the owner: the record's next step. */
function WaitingOnYou({ proposals }: { proposals: CustomerDetail["proposals"] }) {
  if (proposals === null) {
    return (
      <p role="alert" className="rounded-md bg-status-warning-bg px-4 py-3 text-sm text-status-warning-fg">
        {R.waitingUnreadable}
      </p>
    )
  }
  if (proposals.length === 0) return null
  return (
    <section aria-labelledby="waiting-title" className="rounded-md bg-card ring-1 ring-border">
      <h2 id="waiting-title" className="flex items-center gap-2 px-5 pt-4 text-base font-medium text-foreground">
        <ClipboardCheck className="size-4 text-status-warning-fg" aria-hidden />
        {R.waitingTitle}
      </h2>
      <ul className="px-5 pb-2">
        {proposals.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 last:border-0">
            <span className="text-sm text-foreground">{STRINGS.pages.home.attention.approvalTitle[p.action_type]}</span>
            <Link
              href={`/approvals/${p.id}`}
              className="inline-flex min-h-11 items-center rounded-sm border border-input px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent md:min-h-9"
            >
              {R.waitingReview}
              <span className="sr-only">: {RA.review.kind[p.action_type]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

type IdentityRow = {
  icon: LucideIcon
  label: string
  value: string | null
}

function IdentityCard({
  customer,
  vehicles,
}: {
  customer: {
    phone: string | null
    email: string | null
    jobber_client_id: string | null
  }
  vehicles: CustomerDetail["vehicles"]
}) {
  const rows: IdentityRow[] = [
    { icon: Phone, label: "Phone", value: customer.phone },
    { icon: Mail, label: "Email", value: customer.email },
  ]
  // Vehicles are part of who this is: quotes are priced from the saved size.
  for (const v of vehicles ?? []) {
    const name = [v.year, v.make, v.model].filter(Boolean).join(" ")
    rows.push({
      icon: Car,
      label: R.vehicle,
      value: [name || "Vehicle", v.color?.toLowerCase(), v.size_class ? SIZE_CLASS_LABELS[v.size_class] : R.sizeUnknown]
        .filter(Boolean)
        .join(" · "),
    })
  }
  if (vehicles === null) rows.push({ icon: Car, label: R.vehicle, value: R.unreadable })
  if (customer.jobber_client_id) {
    rows.push({
      icon: Briefcase,
      label: "Jobber",
      value: "Synced",
    })
  }
  const filledRows = rows.filter(
    (r) => r.value && r.value.trim().length > 0
  )

  return (
    <DetailSection
      eyebrow="Identity"
      title="How we reach them."
      subhead="One record. Every channel we've linked to this person."
    >
      {filledRows.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">
          No channels linked yet — they&apos;ll show up here the first
          time they call, text, or DM us.
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {filledRows.map((r) => {
            const Icon = r.icon
            return (
              <li
                key={r.label}
                className="flex items-center gap-3 rounded-md bg-muted/15 px-3 py-2.5 ring-1 ring-border"
              >
                <div className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-background text-muted-foreground ring-1 ring-border">
                  <Icon className="size-3.5" aria-hidden />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="label-eyebrow text-muted-foreground">
                    {r.label}
                  </p>
                  <p className="font-data text-sm font-medium break-words text-foreground">
                    {r.value}
                  </p>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </DetailSection>
  )
}

const QUOTE_TONE: Record<QuoteStatus, StatusPillTone> = {
  draft: "muted",
  sent: "accent",
  viewed: "accent",
  accepted: "good",
  booked: "good",
  declined: "muted",
  expired: "muted",
}

function QuotesList({ quotes, zone }: { quotes: CustomerQuoteLine[] | null; zone: string }) {
  return (
    <div className="space-y-2.5 border-t border-border pt-5">
      <div className="flex items-center justify-between gap-2">
        <p className="label-eyebrow text-muted-foreground">{R.quotes}</p>
        {quotes ? <p className="font-data text-xs text-muted-foreground">{quotes.length}</p> : null}
      </div>
      {quotes === null ? (
        <p role="alert" className="text-sm text-status-warning-fg">{R.unreadable}</p>
      ) : quotes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{R.quotesNone}</p>
      ) : (
        <ul className="grid grid-cols-1 gap-2">
          {quotes.map((q) => (
            <li key={q.id}>
              <Link
                href="/customers?tab=quotes"
                className="flex items-center gap-3 rounded-md bg-muted/15 px-3 py-2.5 ring-1 ring-border transition-colors hover:bg-accent"
              >
                <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="font-data block text-sm text-foreground">
                    {q.is_range ? "Range" : formatPriceUsd(q.total_cents)}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {formatDateTime(q.created_at, zone)}
                    {q.created_by === "agent" ? ` · ${STRINGS.pages.customers.draftedByGradia}` : ""}
                  </span>
                </span>
                <StatusPill tone={QUOTE_TONE[q.status]} className="shrink-0">
                  {RA.quote.status[q.status] ?? q.status}
                </StatusPill>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function PipelineCard({
  leads,
  appointments,
  quotes,
  zone,
}: {
  leads: LeadRow[]
  appointments: AppointmentRow[]
  quotes: CustomerQuoteLine[] | null
  /** The shop's clock. */
  zone: string
}) {
  const totalCount = leads.length + appointments.length

  return (
    <DetailSection
      eyebrow="Pipeline"
      title="What we've worked."
      subhead={
        totalCount === 0
          ? "Nothing in motion yet."
          : `${leads.length} lead${leads.length === 1 ? "" : "s"}, ${appointments.length} on the books.`
      }
    >
      <div className="space-y-5">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="label-eyebrow text-muted-foreground">Leads</p>
            <p className="font-data text-xs text-muted-foreground">{leads.length}</p>
          </div>
          {leads.length === 0 ? (
            <p className="text-sm text-muted-foreground">No leads yet.</p>
          ) : (
            <ul className="grid grid-cols-1 gap-2">
              {leads.map((l) => (
                <li
                  key={l.id}
                  className="flex items-center justify-between gap-3 rounded-md bg-muted/15 px-3 py-2.5 ring-1 ring-border"
                >
                  <span className="truncate text-sm text-foreground">
                    {l.pin_notes?.trim() || l.car_info?.trim() || "Lead"}
                  </span>
                  <StatusPill tone={LEAD_STATUS_TONE[l.status]} className="shrink-0">
                    {LEAD_STATUS_LABEL[l.status]}
                  </StatusPill>
                </li>
              ))}
            </ul>
          )}
        </div>

        <QuotesList quotes={quotes} zone={zone} />

        <div className="space-y-2.5 border-t border-border pt-5">
          <div className="flex items-center justify-between gap-2">
            <p className="label-eyebrow text-muted-foreground">Appointments</p>
            <p className="font-data text-xs text-muted-foreground">
              {appointments.length}
            </p>
          </div>
          {appointments.length === 0 ? (
            <p className="text-sm text-muted-foreground">None on the books.</p>
          ) : (
            <ul className="grid grid-cols-1 gap-2">
              {appointments.map((a) => (
                <li
                  key={a.id}
                  className="flex items-center gap-3 rounded-md bg-muted/15 px-3 py-2.5 ring-1 ring-border"
                >
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-status-success-bg text-status-success-fg ring-1 ring-status-success/25">
                    <CalendarDays className="size-3.5" aria-hidden />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-foreground">
                      {a.service_name?.trim() || "Detail"}
                      {a.duration_minutes ? (
                        <span className="text-muted-foreground">
                          {" "}· {a.duration_minutes} min
                        </span>
                      ) : null}
                    </p>
                    <p className="font-data text-xs text-muted-foreground">
                      {formatDateTime(a.scheduled_at, zone)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </DetailSection>
  )
}
