"use client"

import * as React from "react"
import { CalendarCheck, CheckCircle2, Loader2 } from "lucide-react"

import { respondToQuote } from "@/app/actions/quote-response"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { QuoteOpenTimes } from "@/lib/data/quote-times"
import { formatDateKey, formatTime } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import type { QuoteStatus } from "@/lib/types/database"
import { cn } from "@/lib/utils"

/**
 * Accept / decline panel on the public quote page. Accepting with a time
 * stages a booking request the shop approves — the page never promises a
 * confirmed slot (calendar writes stay human-approved).
 */
export function QuoteResponsePanel({
  token,
  status,
  initialBookingStaged = false,
  expired,
  calendarLink,
  openTimes,
  shopPhone,
  booksItself = false,
}: {
  token: string
  status: QuoteStatus
  initialBookingStaged?: boolean
  expired: boolean
  calendarLink: string | null
  /** Times the shop could do. Null means ask for a preferred time instead. */
  openTimes?: Promise<QuoteOpenTimes | null>
  shopPhone: string | null
  /** Gradia books an open time here without anyone confirming it first. */
  booksItself?: boolean
}) {
  const [state, setState] = React.useState<QuoteStatus>(status)
  const [busy, setBusy] = React.useState(false)
  const [bookingStaged, setBookingStaged] = React.useState(initialBookingStaged)
  const [when, setWhen] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)
  // undefined while the calendar is being read.
  const [offered, setOffered] = React.useState<QuoteOpenTimes | null | undefined>(openTimes ? undefined : null)
  React.useEffect(() => {
    if (!openTimes) return
    let current = true
    openTimes.then(
      (value) => { if (current) setOffered(value) },
      () => { if (current) setOffered(null) }
    )
    return () => { current = false }
  }, [openTimes])
  const [ownTime, setOwnTime] = React.useState(false)
  const T = STRINGS.quotePublic

  async function respond(response: "accept" | "decline") {
    setBusy(true)
    setError(null)
    try {
      const iso = response === "accept" && when ? new Date(when).toISOString() : null
      const result = await respondToQuote(token, response, iso)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setState(result.status)
      setBookingStaged(result.bookingStaged)
    } catch {
      // A lost response does not tell us whether the shop received it.
      setError("We couldn’t confirm your response. Refresh this page to check its status.")
    } finally {
      setBusy(false)
    }
  }

  if (state === "booked") {
    return (
      <section className="rounded-2xl border border-border/60 bg-card p-6 text-center">
        <CheckCircle2 className="mx-auto size-6 text-status-success-fg" aria-hidden />
        <p className="mt-2 font-display text-lg text-foreground">Your appointment was booked.</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {shopPhone ? `For changes, call or text ${shopPhone}.` : "Contact the shop if you need to make a change."}
        </p>
      </section>
    )
  }

  if (expired || state === "expired") return null

  // A draft cannot be answered yet, so it offers no button that would refuse.
  if (state === "draft") {
    return (
      <section className="rounded-2xl border border-border/60 bg-card p-6 text-center">
        <p className="text-sm text-muted-foreground">{STRINGS.quotePublic.notReady}</p>
      </section>
    )
  }

  if (state === "accepted") {
    return (
      <section className="rounded-2xl border border-border/60 bg-card p-6 text-center">
        <CheckCircle2 className="mx-auto size-6 text-status-success-fg" aria-hidden />
        <p className="mt-2 font-display text-lg text-foreground">
          You&apos;re in — quote accepted.
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {bookingStaged
            ? booksItself && !ownTime
              ? T.bookingNow
              : "The shop received your preferred time. Your appointment is waiting for confirmation."
            : calendarLink
              ? "Grab a time that works below."
              : `We'll reach out shortly to schedule.${shopPhone ? ` Or call us at ${shopPhone}.` : ""}`}
        </p>
        {calendarLink && !bookingStaged ? (
          <a
            href={calendarLink}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 inline-flex h-11 items-center gap-2 rounded-sm bg-primary px-5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            <CalendarCheck className="size-4" aria-hidden />
            Pick a time
          </a>
        ) : null}
      </section>
    )
  }

  if (state === "declined") {
    return (
      <section className="rounded-2xl border border-border/60 bg-card p-6 text-center">
        <p className="font-display text-lg text-foreground">No problem.</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Thanks for letting us know — the door&apos;s open if plans change.
        </p>
      </section>
    )
  }

  return (
    <section className="space-y-4 rounded-2xl border border-border/60 bg-card p-6">
      {calendarLink ? null : offered === undefined ? (
        <p role="status" className="text-sm text-muted-foreground">{T.checkingTimes}</p>
      ) : offered && !ownTime ? (
        <fieldset className="space-y-3" disabled={busy}>
          <legend className="text-sm font-medium text-foreground">{T.pickTime}</legend>
          {offered.days.map((day) => (
            <div key={day.key} className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                {formatDateKey(day.key, { weekday: "long", month: "short", day: "numeric" })}
              </p>
              <div className="flex flex-wrap gap-2">
                {day.times.map((iso) => (
                  <button
                    key={iso}
                    type="button"
                    aria-pressed={when === iso}
                    onClick={() => setWhen(when === iso ? "" : iso)}
                    className={cn(
                      "font-data min-h-11 rounded-sm border px-3 text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                      when === iso
                        ? "border-primary bg-primary/12 text-foreground"
                        : "border-border text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {formatTime(iso, offered.zone)}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">{(booksItself ? T.timesNoteBooked : T.timesNote)(offered.zoneName)}</p>
          <button
            type="button"
            onClick={() => { setWhen(""); setOwnTime(true) }}
            className="inline-flex min-h-11 items-center text-sm text-accent-text underline-offset-4 hover:underline"
          >
            {T.otherTime}
          </button>
        </fieldset>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="quote-when">When works best? (optional)</Label>
          <Input
            id="quote-when"
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            The shop will review your preferred time before confirming the appointment.
          </p>
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          type="button"
          size="lg"
          className="h-11 gap-2 sm:flex-1"
          disabled={busy}
          onClick={() => respond("accept")}
        >
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {when ? "Accept quote and request time" : "Accept quote"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="h-11"
          disabled={busy}
          onClick={() => respond("decline")}
        >
          Not this time
        </Button>
      </div>
      {error ? <p role="alert" className="text-sm text-status-danger-fg">{error}</p> : null}
    </section>
  )
}
