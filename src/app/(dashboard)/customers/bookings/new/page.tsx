import type { ReactNode } from "react"
import Link from "next/link"
import { z } from "zod"

import { EmptyState } from "@/components/gradia/empty-state"
import { ErrorState } from "@/components/gradia/error-state"
import { LeadBookingForm } from "@/components/gradia/lead-booking-form"
import { DetailRows } from "@/components/gradia/operating-panel"
import { SectionHeader } from "@/components/gradia/section-header"
import { buttonVariants } from "@/components/ui/button"
import { readLeadBooking, type LeadBookingRead } from "@/lib/data/lead-booking"
import type { BookingSource } from "@/lib/lead-booking"
import { formatPriceUsd } from "@/lib/service-pricing"
import { requireShop } from "@/lib/shop"
import { formatDateTime, shopDate, toZonedInputValue, zoneDisplayName } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"

export const dynamic = "force-dynamic"

const B = STRINGS.pages.customers.leadBooking
const S = B.states

const action = (href: string, label: string) => (
  <Link href={href} className={buttonVariants({ className: "min-h-11" })}>
    {label}
  </Link>
)

function Body({ source, read }: { source: BookingSource | null; read: LeadBookingRead | null }): ReactNode {
  if (!source || !read || read.status === "missing") {
    return <EmptyState title={S.chooseTitle} description={S.chooseBody} action={action("/customers", B.back)} />
  }
  if (read.status === "unreadable" || read.booking.state.kind === "unreadable") {
    return <ErrorState title={S.unreadableTitle} description={S.unreadableBody} />
  }
  const { booking } = read
  const { state } = booking
  if (state.kind === "booked") {
    return (
      <EmptyState
        title={S.bookedTitle}
        description={S.bookedBody(formatDateTime(state.scheduledAt, booking.zone))}
        action={action(`/calendar?week=${shopDate(new Date(state.scheduledAt), booking.zone)}`, B.openCalendar)}
      />
    )
  }
  if (state.kind === "waiting") {
    return <EmptyState title={B.waitingTitle} description={B.waitingBody} action={action(`/approvals/${state.approvalId}`, B.review)} />
  }
  if (!booking.phone && !booking.email) {
    return (
      <EmptyState
        title={S.noContactTitle}
        description={S.noContactBody}
        action={booking.customerId ? action(`/customers/${booking.customerId}`, S.openRecord) : action("/customers", B.back)}
      />
    )
  }
  const now = new Date()
  return (
    <div className="space-y-6">
      <div className="rounded-md border border-border bg-card px-4 py-2">
        <DetailRows
          rows={[
            { label: B.facts.who, value: booking.name },
            { label: B.facts.contact, value: <span className="font-data">{[booking.phone, booking.email].filter(Boolean).join(" · ")}</span> },
            { label: B.facts.vehicle, value: booking.car.label ?? B.facts.noVehicle },
            ...(booking.quote
              ? [{ label: B.facts.quote, value: <span className="font-data">{formatPriceUsd(booking.quote.totalCents)}</span> }]
              : []),
            ...(booking.askedFor
              ? [{ label: B.facts.asked, value: <span className="font-data">{formatDateTime(booking.askedFor, booking.zone, { withZone: true })}</span> }]
              : []),
          ]}
        />
      </div>
      <LeadBookingForm
        source={source}
        choices={booking.choices}
        suggested={booking.suggested}
        start={booking.askedFor && Date.parse(booking.askedFor) > now.getTime() ? toZonedInputValue(booking.askedFor, booking.zone) : ""}
        earliest={toZonedInputValue(now, booking.zone)}
        zoneName={zoneDisplayName(booking.zone)}
        calendarConnected={booking.calendarConnected}
      />
    </div>
  )
}

/**
 * Books a lead (?lead=…) or a quote (?quote=…) from inside the shop. It prepares a card for
 * Approvals and changes nothing else; every fact is read here, never passed in.
 */
export default async function NewBookingPage({ searchParams }: { searchParams: Promise<{ lead?: string | string[]; quote?: string | string[] }> }) {
  const params = await searchParams
  const shop = await requireShop()
  const id = z.string().uuid()
  const lead = id.safeParse(params.lead)
  const quote = id.safeParse(params.quote)
  const source = lead.success ? { leadId: lead.data } : quote.success ? { quoteId: quote.data } : null
  const read = source ? await readLeadBooking(await createClient(), shop.id, source) : null
  return (
    <div className="mx-auto w-full max-w-2xl space-y-8">
      <SectionHeader level={1} eyebrow={B.eyebrow} title={B.title} subhead={B.subhead} />
      <Body source={source} read={read} />
    </div>
  )
}
