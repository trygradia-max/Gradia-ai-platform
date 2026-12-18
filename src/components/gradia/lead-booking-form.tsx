"use client"

import { useRef, useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { prepareLeadBooking } from "@/app/actions/lead-booking"
import { FormField } from "@/components/gradia/form-field"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { createRequestIdTracker } from "@/lib/agent-os/builder/form"
import type { BookingChoice, BookingSource } from "@/lib/lead-booking"
import { STRINGS } from "@/lib/strings"

const B = STRINGS.pages.customers.leadBooking
const F = B.fields

/** The owner picks the job, time and length. Submitting prepares one card and opens it for approval. */
export function LeadBookingForm({
  source,
  choices,
  suggested,
  start: askedStart = "",
  earliest,
  zoneName,
  calendarConnected,
}: {
  source: BookingSource
  choices: BookingChoice[]
  suggested: string
  /** The time the customer asked for, as a datetime-local value in the shop's zone. The owner can change it. */
  start?: string
  /** Now, as a datetime-local value in the shop's zone. */
  earliest: string
  zoneName: string
  calendarConnected: boolean
}) {
  const lengthOf = (service: string) => choices.find((choice) => choice.service === service)?.minutes ?? null
  const [service, setService] = useState(suggested)
  const [startsAt, setStartsAt] = useState(askedStart)
  const [minutes, setMinutes] = useState(String(lengthOf(suggested) ?? ""))
  const [note, setNote] = useState("")
  const [refusal, setRefusal] = useState<{ message: string; approvalId?: string } | null>(null)
  // One id per set of values: a second click repeats the same request, a corrected time is a new one.
  const requests = useRef(createRequestIdTracker(() => crypto.randomUUID()))
  const [busy, start] = useTransition()
  const router = useRouter()

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy) return
        setRefusal(null)
        const commandId = requests.current.idFor(JSON.stringify([service, startsAt, minutes, note]))
        start(async () => {
          try {
            const result = await prepareLeadBooking({ source, commandId, service, startsAt, minutes: Number(minutes), note })
            if (!result.ok) return setRefusal(result)
            requests.current.settle()
            router.push(`/approvals/${result.approvalId}`)
          } catch {
            setRefusal({ message: B.result.uncertain })
          }
        })
      }}
    >
      {calendarConnected ? null : (
        <div className="space-y-1 rounded-md border border-border bg-status-warning-bg px-4 py-3 text-status-warning-fg">
          <p className="text-sm">{B.calendar.body}</p>
          <Link href="/settings#email" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4 md:min-h-6">
            {B.calendar.action}
          </Link>
        </div>
      )}
      <FormField id="booking-service" label={F.service} hint={choices.length ? undefined : F.serviceNoMenu}>
        {choices.length ? (
          <select
            className="h-11 w-full rounded-sm border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
            value={service}
            required
            disabled={busy}
            onChange={(event) => {
              setService(event.target.value)
              setMinutes(String(lengthOf(event.target.value) ?? ""))
            }}
          >
            <option value="">{F.serviceChoose}</option>
            {choices.map((choice) => (
              <option key={choice.service} value={choice.service}>
                {choice.quoted ? F.serviceQuoted(choice.service) : choice.service}
              </option>
            ))}
          </select>
        ) : (
          <Input className="h-11" value={service} required maxLength={200} disabled={busy} onChange={(event) => setService(event.target.value)} />
        )}
      </FormField>
      <FormField id="booking-start" label={F.start} hint={F.zone(zoneName)}>
        <Input
          type="datetime-local"
          className="h-11"
          value={startsAt}
          min={earliest}
          required
          disabled={busy}
          onChange={(event) => setStartsAt(event.target.value)}
        />
      </FormField>
      <FormField
        id="booking-minutes"
        label={F.minutes}
        hint={!service || !choices.length ? undefined : lengthOf(service) === null ? F.minutesUnknown : F.minutesMenu}
      >
        <Input
          type="number"
          inputMode="numeric"
          className="h-11 font-data"
          value={minutes}
          min={15}
          max={1440}
          required
          disabled={busy}
          onChange={(event) => setMinutes(event.target.value)}
        />
      </FormField>
      <FormField id="booking-note" label={F.note}>
        <Textarea rows={3} value={note} maxLength={1500} disabled={busy} onChange={(event) => setNote(event.target.value)} />
      </FormField>
      <p className="text-sm text-muted-foreground">{B.scope}</p>
      <Button type="submit" className="min-h-11" disabled={busy}>
        {busy ? B.saving : B.submit}
      </Button>
      {refusal ? (
        <div role="alert" className="text-sm text-status-danger-fg">
          <p>{refusal.message}</p>
          {refusal.approvalId ? (
            <Link href={`/approvals/${refusal.approvalId}`} className="inline-flex min-h-11 items-center text-accent-text underline underline-offset-4">
              {B.review}
            </Link>
          ) : null}
        </div>
      ) : null}
    </form>
  )
}
