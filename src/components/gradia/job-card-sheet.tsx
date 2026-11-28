"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  AlertTriangle,
  Camera,
  Car,
  Hourglass,
  Loader2,
  MapPin,
  Phone,
} from "lucide-react"
import { toast } from "sonner"

import {
  getJobPhotoUrls,
  setJobPaymentStatus,
  setJobStatus,
  updateJobLogistics,
  uploadJobPhoto,
} from "@/app/actions/jobs"
import { JOB_STATUS_LABEL as STATUS_LABEL, JobStatusLabel } from "@/components/gradia/job-status"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  localDayKey,
  localInstant,
  localMinutesOfDay,
  parseDayKey,
  parseTimeInput,
  timeInputValue,
} from "@/lib/calendar-view"
import { nextActionsFor } from "@/lib/jobs"
import { formatPriceUsd } from "@/lib/service-pricing"
import { STRINGS } from "@/lib/strings"
import type { CalendarJob, CalendarPendingItem } from "@/lib/data/calendar"
import type { JobHoldReason, JobPaymentStatus, JobStatus } from "@/lib/types/database"
import { cn } from "@/lib/utils"

/**
 * The job card (CRM C4a) — one slide-over, every status one tap deep.
 * Mobile jobs show address/maps/travel/access/weather; shop jobs show
 * bay / key tag. checked_in prompts walk-around photos; completed prompts
 * after-photos. Customer-facing follow-ups ride the C5 catalog — nothing
 * sends from here.
 *
 * Schedule slice (2026-11-28): open approvals about the job are listed with
 * links into Approvals, and Move is the keyboard and touch alternative to
 * dragging (WCAG 2.5.7). Move names the customer consequence before the
 * owner acts; the move itself runs through the calendar's existing
 * rescheduleJob flow, conflict warning included.
 */

/** Verb labels for the one-tap transitions ("Check in", not "Checked in"). */
export const NEXT_ACTION_COPY: Partial<Record<JobStatus, string>> = {
  confirmed: "Confirm",
  checked_in: "Check in",
  in_progress: "Start work",
  on_hold: "Hold",
  completed: "Complete",
  paid: "Mark paid",
  closed: "Close out",
}

const HOLD_REASONS: { key: JobHoldReason; label: string }[] = [
  { key: "customer", label: "Waiting on the customer" },
  { key: "weather", label: "Weather" },
  { key: "parts", label: "Waiting on parts/supplies" },
  { key: "payment", label: "Waiting on payment" },
]

type JobCardProps = {
  /** Open approvals about this job; null when they couldn't be checked. */
  pending: CalendarPendingItem[] | null
  onClose: () => void
  onChanged: (id: string, status: JobStatus) => void
  /** Moves the job through the calendar's reschedule flow. */
  onMove?: (id: string, start: Date) => void
}

export function JobCardSheet({
  job,
  ...props
}: JobCardProps & { job: CalendarJob | null }) {
  if (!job) {
    return (
      <Sheet open={false} onOpenChange={() => props.onClose()}>
        <SheetContent side="right" />
      </Sheet>
    )
  }
  // key={job.id} remounts the body per job — all local state resets cleanly.
  return <JobCardBody key={job.id} job={job} {...props} />
}

function JobCardBody({
  job,
  pending,
  onClose,
  onChanged,
  onMove,
}: JobCardProps & { job: CalendarJob }) {
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const [holdOpen, setHoldOpen] = React.useState(false)
  const [holdReason, setHoldReason] = React.useState<JobHoldReason>("customer")
  const [photos, setPhotos] = React.useState<{ before: string[]; after: string[] } | null>(null)
  const [status, setStatus] = React.useState<JobStatus | null>(null)
  const beforeInput = React.useRef<HTMLInputElement | null>(null)
  const afterInput = React.useRef<HTMLInputElement | null>(null)

  React.useEffect(() => {
    let cancelled = false
    void getJobPhotoUrls(job.id).then((p) => {
      if (!cancelled) setPhotos(p)
    })
    return () => {
      cancelled = true
    }
  }, [job.id])

  const current = status ?? job.status

  async function tap(next: JobStatus, reason?: JobHoldReason) {
    setBusy(true)
    const result = await setJobStatus(job.id, next, reason ?? null)
    setBusy(false)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    setStatus(next)
    setHoldOpen(false)
    onChanged(job.id, next)
    if (next === "checked_in") {
      toast.info("Checked in — grab the walk-around photos below.")
    } else if (next === "completed") {
      toast.info("Done — add after-photos; follow-ups run per your automations.")
    } else {
      toast.success(`${STATUS_LABEL[next]}.`)
    }
    router.refresh()
  }

  async function pay(next: JobPaymentStatus) {
    const result = await setJobPaymentStatus(job.id, next)
    if (!result.ok) toast.error(result.error)
    else toast.success(next === "paid" ? "Marked paid." : `Payment: ${next}.`)
  }

  async function addPhoto(phase: "before" | "after", file: File | null) {
    if (!file) return
    const fd = new FormData()
    fd.append("photo", file)
    const result = await uploadJobPhoto(job.id, phase, fd)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    setPhotos((prev) => ({
      before: phase === "before" ? [...(prev?.before ?? []), result.url] : (prev?.before ?? []),
      after: phase === "after" ? [...(prev?.after ?? []), result.url] : (prev?.after ?? []),
    }))
  }

  const when = new Date(job.scheduledAt)
  const mapsHref =
    job.locationType === "mobile" && job.address
      ? `https://maps.apple.com/?q=${encodeURIComponent(
          Object.values(job.address).filter(Boolean).join(", ")
        )}`
      : null

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="font-display">
            {job.isBlock ? "Blocked time" : (job.customerName ?? "Job")}
          </SheetTitle>
          <SheetDescription>
            {when.toLocaleString(undefined, {
              weekday: "short",
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
            {job.serviceName ? ` · ${job.serviceName}` : ""}
            {` · ${job.durationMinutes} min`}
          </SheetDescription>
        </SheetHeader>

        {job.isBlock ? null : (
          <div className="space-y-6 px-4 pb-8">
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {job.customerPhone ? (
                <a
                  href={`tel:${job.customerPhone}`}
                  className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
                >
                  <Phone className="size-3.5" aria-hidden />
                  {job.customerPhone}
                </a>
              ) : null}
              {job.vehicle ? (
                <span className="inline-flex items-center gap-1">
                  <Car className="size-3.5" aria-hidden />
                  {job.vehicle}
                </span>
              ) : null}
            </div>

            <WaitingOnYou pending={pending} />

            {/* Status — where the job is, and the one-tap next steps. */}
            <div className="space-y-2">
              <p className="label-eyebrow text-muted-foreground/70">Status</p>
              <JobStatusLabel status={current} className="text-sm font-medium text-foreground" />
              <div className="flex flex-wrap gap-2">
                {nextActionsFor(current).map((next) =>
                  next === "on_hold" ? (
                    <Button
                      key={next}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => setHoldOpen((v) => !v)}
                    >
                      {NEXT_ACTION_COPY[next] ?? STATUS_LABEL[next]}
                    </Button>
                  ) : (
                    <Button
                      key={next}
                      type="button"
                      size="sm"
                      variant={next === "completed" || next === "paid" ? "default" : "outline"}
                      disabled={busy}
                      onClick={() => tap(next)}
                      className="gap-1.5"
                    >
                      {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                      {NEXT_ACTION_COPY[next] ?? STATUS_LABEL[next]}
                    </Button>
                  )
                )}
              </div>
              {holdOpen ? (
                <div className="flex items-center gap-2 pt-1">
                  <Select
                    value={holdReason}
                    onValueChange={(v) => v && setHoldReason(v as JobHoldReason)}
                  >
                    <SelectTrigger className="h-8 w-56 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {HOLD_REASONS.map((r) => (
                        <SelectItem key={r.key} value={r.key}>
                          {r.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button type="button" size="sm" className="h-8" onClick={() => tap("on_hold", holdReason)}>
                    Hold it
                  </Button>
                </div>
              ) : null}
            </div>

            {onMove ? <MoveJob job={job} onMove={onMove} /> : null}

            {/* Payment — manual toggle only (P9), links to Stripe elsewhere. */}
            <div className="space-y-2">
              <p className="label-eyebrow text-muted-foreground/70">Payment</p>
              <div className="flex gap-1 rounded-lg border border-border/60 p-0.5">
                {(["unpaid", "deposit", "paid"] as JobPaymentStatus[]).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => pay(p)}
                    className={cn(
                      "flex-1 rounded-md px-2 py-1 text-xs capitalize transition-colors",
                      job.paymentStatus === p
                        ? "bg-muted font-medium text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            {/* Location-specific fields (spec §C4: render only what applies). */}
            {job.locationType === "mobile" ? (
              <div className="space-y-2">
                <p className="label-eyebrow text-muted-foreground/70">On location</p>
                {mapsHref ? (
                  <a
                    href={mapsHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-sm text-accent-text underline-offset-4 hover:underline"
                  >
                    <MapPin className="size-4" aria-hidden />
                    Open in Maps
                  </a>
                ) : (
                  <p className="text-sm text-muted-foreground">No address on file.</p>
                )}
                {job.travelFeeCents ? (
                  <p className="text-sm text-muted-foreground">
                    Travel fee <span className="font-data">{formatPriceUsd(job.travelFeeCents)}</span>
                  </p>
                ) : null}
                <MobileAccessRow job={job} />
              </div>
            ) : (
              <ShopFieldsRow job={job} />
            )}

            {/* Photos — walk-around at check-in, after-shots at completion. */}
            <div className="space-y-2">
              <p className="label-eyebrow text-muted-foreground/70">Photos</p>
              <div className="grid grid-cols-2 gap-3">
                <PhotoColumn
                  title="Walk-around"
                  urls={photos?.before ?? []}
                  highlight={current === "checked_in"}
                  onPick={() => beforeInput.current?.click()}
                />
                <PhotoColumn
                  title="After"
                  urls={photos?.after ?? []}
                  highlight={current === "completed"}
                  onPick={() => afterInput.current?.click()}
                />
              </div>
              <input
                ref={beforeInput}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => addPhoto("before", e.target.files?.[0] ?? null)}
              />
              <input
                ref={afterInput}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => addPhoto("after", e.target.files?.[0] ?? null)}
              />
            </div>

            {job.internalNote && !job.isBlock ? (
              <p className="rounded-lg bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                {job.internalNote}
              </p>
            ) : null}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}

/** Open approvals about this job. Each one links to its card in Approvals;
 *  nothing here approves, edits, or sends. */
function WaitingOnYou({ pending }: { pending: CalendarPendingItem[] | null }) {
  const s = STRINGS.pages.calendar
  if (pending === null) {
    return (
      <p className="flex items-start gap-2 text-sm text-status-warning-fg">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>
          {s.jobWaitingUnavailable}{" "}
          <Link href="/approvals" className="text-accent-text underline-offset-4 hover:underline">
            {s.openApprovals}
          </Link>
        </span>
      </p>
    )
  }
  if (pending.length === 0) return null
  return (
    <section aria-labelledby="job-waiting-heading" className="space-y-2">
      <p id="job-waiting-heading" className="label-eyebrow flex items-center gap-1.5 text-status-warning-fg">
        <Hourglass className="size-3" aria-hidden />
        {s.approvalsHeading}
      </p>
      <ul className="space-y-1.5">
        {pending.map((item) => {
          const what =
            item.kind === "text"
              ? s.pendingKind.text(item.customerName)
              : item.kind === "email"
                ? s.pendingKind.email(item.customerName)
                : s.pendingKind[item.kind]
          return (
            <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
              <span className="text-foreground">
                {what}
                {item.purpose ? (
                  <span className="text-muted-foreground"> · {s.messagePurpose[item.purpose]}</span>
                ) : null}
              </span>
              <Link
                href={`/approvals/${item.id}`}
                className="text-accent-text underline-offset-4 hover:underline"
              >
                {s.reviewInApprovals}
                <span className="sr-only">: {what}</span>
              </Link>
            </li>
          )
        })}
      </ul>
      <p className="text-xs text-muted-foreground">{s.jobWaitingNote}</p>
    </section>
  )
}

/**
 * Move without dragging. The consequence line mirrors rescheduleJob: a
 * heads-up text is staged (never sent) only when the customer has a phone
 * number on file and the new time is still ahead.
 */
function MoveJob({
  job,
  onMove,
}: {
  job: CalendarJob
  onMove: (id: string, start: Date) => void
}) {
  const s = STRINGS.pages.calendar
  const start = new Date(job.scheduledAt)
  const [open, setOpen] = React.useState(false)
  const [date, setDate] = React.useState(() => localDayKey(start))
  const [time, setTime] = React.useState(() => timeInputValue(localMinutesOfDay(start)))
  const [error, setError] = React.useState<string | null>(null)
  const dateRef = React.useRef<HTMLInputElement | null>(null)

  React.useEffect(() => {
    if (open) dateRef.current?.focus()
  }, [open])

  const day = parseDayKey(date)
  const minutes = parseTimeInput(time)
  const target = day !== null && minutes !== null ? localInstant(day, minutes) : null
  const consequence =
    target === null
      ? null
      : !job.customerPhone
        ? s.moveNoPhone
        : target.getTime() <= new Date().getTime()
          ? s.moveInPast
          : s.moveHeadsUp(job.customerName ?? "the customer")
  const consequenceId = `move-consequence-${job.id}`

  if (!open) {
    return (
      <div className="space-y-2">
        <p className="label-eyebrow text-muted-foreground/70">{s.move}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          {s.moveHeading}
        </Button>
      </div>
    )
  }

  return (
    <form
      aria-label={s.moveHeading}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (target === null) {
          setError(s.moveInvalid)
          return
        }
        if (target.getTime() === start.getTime()) {
          setError(s.moveUnchanged)
          return
        }
        onMove(job.id, target)
      }}
    >
      <p className="label-eyebrow text-muted-foreground/70">{s.moveHeading}</p>
      <div className="flex flex-wrap gap-3">
        <div className="space-y-1">
          <Label htmlFor={`move-date-${job.id}`} className="text-xs">
            {s.moveDate}
          </Label>
          <Input
            ref={dateRef}
            id={`move-date-${job.id}`}
            type="date"
            required
            value={date}
            onChange={(e) => {
              setDate(e.target.value)
              setError(null)
            }}
            className="h-9 w-40"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`move-time-${job.id}`} className="text-xs">
            {s.moveTime}
          </Label>
          <Input
            id={`move-time-${job.id}`}
            type="time"
            required
            step={900}
            value={time}
            onChange={(e) => {
              setTime(e.target.value)
              setError(null)
            }}
            className="h-9 w-32"
          />
        </div>
      </div>
      {consequence ? (
        <p id={consequenceId} className="text-sm text-muted-foreground">
          {consequence}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" aria-describedby={consequence ? consequenceId : undefined}>
          {s.moveSubmit}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
          {s.moveCancel}
        </Button>
      </div>
    </form>
  )
}

function PhotoColumn({
  title,
  urls,
  highlight,
  onPick,
}: {
  title: string
  urls: string[]
  highlight: boolean
  onPick: () => void
}) {
  return (
    <div
      className={cn(
        "space-y-2 rounded-xl border p-2.5",
        highlight ? "border-border-strong bg-muted/40" : "border-border/50"
      )}
    >
      <p className="text-xs font-medium text-foreground">{title}</p>
      {urls.length > 0 ? (
        <div className="grid grid-cols-3 gap-1.5">
          {urls.map((u, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={i}
              src={u}
              alt={`${title} photo ${i + 1}`}
              className="aspect-square rounded-md object-cover"
            />
          ))}
        </div>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onPick}
        className="h-8 w-full gap-1.5"
      >
        <Camera className="size-3.5" aria-hidden />
        Add photo
      </Button>
    </div>
  )
}

function MobileAccessRow({ job }: { job: CalendarJob }) {
  const [saving, setSaving] = React.useState(false)
  const access = (job.accessNotes ?? {}) as Record<string, unknown>
  const [water, setWater] = React.useState(Boolean(access.water))
  const [power, setPower] = React.useState(Boolean(access.power))
  const [weather, setWeather] = React.useState(job.weatherFlag)

  async function save(patch: { water?: boolean; power?: boolean; weatherFlag?: boolean }) {
    setSaving(true)
    const result = await updateJobLogistics(job.id, patch)
    setSaving(false)
    if (!result.ok) toast.error(result.error)
  }

  return (
    <div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={water}
          disabled={saving}
          onChange={(e) => {
            setWater(e.target.checked)
            void save({ water: e.target.checked })
          }}
          className="size-4 accent-primary"
        />
        Water on site
      </label>
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={power}
          disabled={saving}
          onChange={(e) => {
            setPower(e.target.checked)
            void save({ power: e.target.checked })
          }}
          className="size-4 accent-primary"
        />
        Power on site
      </label>
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={weather}
          disabled={saving}
          onChange={(e) => {
            setWeather(e.target.checked)
            void save({ weatherFlag: e.target.checked })
          }}
          className="size-4 accent-primary"
        />
        Weather risk
      </label>
    </div>
  )
}

function ShopFieldsRow({ job }: { job: CalendarJob }) {
  const [bay, setBay] = React.useState(job.bay ?? "")
  const [keyTag, setKeyTag] = React.useState(job.keyTag ?? "")

  async function save() {
    const result = await updateJobLogistics(job.id, { bay, keyTag })
    if (!result.ok) toast.error(result.error)
    else toast.success("Saved.")
  }

  return (
    <div className="space-y-2">
      <p className="label-eyebrow text-muted-foreground/70">In the shop</p>
      <div className="flex items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor={`bay-${job.id}`} className="text-xs">
            Bay
          </Label>
          <Input
            id={`bay-${job.id}`}
            value={bay}
            onChange={(e) => setBay(e.target.value)}
            placeholder="1"
            className="h-8 w-16"
          />
        </div>
        <div className="flex-1 space-y-1">
          <Label htmlFor={`key-${job.id}`} className="text-xs">
            Key tag
          </Label>
          <Input
            id={`key-${job.id}`}
            value={keyTag}
            onChange={(e) => setKeyTag(e.target.value)}
            placeholder="Hook 4"
            className="h-8"
          />
        </div>
        <Button type="button" size="sm" variant="outline" className="h-8" onClick={save}>
          Save
        </Button>
      </div>
    </div>
  )
}
