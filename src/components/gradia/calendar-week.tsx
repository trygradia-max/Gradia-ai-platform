"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  CloudRain,
  MapPin,
  Plus,
} from "lucide-react"
import { toast } from "sonner"

import { blockTime, rescheduleJob } from "@/app/actions/jobs"
import { STRINGS } from "@/lib/strings"
import { JobCardSheet } from "@/components/gradia/job-card-sheet"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { laneLayout } from "@/lib/calendar-lanes"
import { CALENDAR_NOTICE_MS, calendarNotice } from "@/lib/calendar-notice"
import { JOB_STATUSES, nextActionsFor } from "@/lib/jobs"
import { capacityMinutesOnWeekday } from "@/lib/working-hours"
import {
  addDaysToKey,
  formatDateKey,
  formatTime,
  fromZonedInputValue,
  minutesIntoDay,
  parseDateKey,
  shopDate,
  weekdayOfKey,
  zonedTimeToInstant,
  type DateKey,
} from "@/lib/shop-day"
import { deviceTimeZone, timeZoneLabel } from "@/lib/shop-time-zone"
import { setJobStatus } from "@/app/actions/jobs"
import type { CalendarDay, CalendarJob, CalendarWeek } from "@/lib/data/calendar"
import { googleEventsOnDay, type GoogleEventOnDay, type GoogleWeek } from "@/lib/google-week"
import type { JobStatus } from "@/lib/types/database"
import { cn } from "@/lib/utils"

/**
 * Calendar (CRM C4b). Desktop: week grid, status-colored blocks, bay chips,
 * drag-to-reschedule (the move is the owner's; the customer heads-up stages
 * an approval), block time, capacity warning past working hours. Mobile:
 * the day list in drive order — one-tap status, maps link. Status is always
 * dot + label, never color alone.
 */

const GRID_START_HOUR = 7
const GRID_END_HOUR = 19
const PX_PER_MIN = 1.1
const ALL_DAY_ROW_PX = 26

const STATUS_TONE: Record<JobStatus, { dot: string; block: string }> = {
  booked: { dot: "bg-status-info-fg", block: "border-status-info-fg/40" },
  confirmed: { dot: "bg-status-info-fg", block: "border-status-info-fg/40" },
  checked_in: { dot: "bg-primary", block: "border-primary/40" },
  in_progress: { dot: "bg-primary", block: "border-primary/50" },
  on_hold: { dot: "bg-status-warning-fg", block: "border-status-warning-fg/50" },
  completed: { dot: "bg-status-success-fg", block: "border-status-success-fg/40" },
  paid: { dot: "bg-status-success-fg", block: "border-status-success-fg/50" },
  closed: { dot: "bg-muted-foreground/50", block: "border-border/50" },
}

const STATUS_LABEL = Object.fromEntries(JOB_STATUSES.map((s) => [s.key, s.label])) as Record<
  JobStatus,
  string
>

const noop = () => () => {}

function warnIfCalendarUnconfirmed(unconfirmed: boolean | undefined) {
  const notice = calendarNotice("reschedule_appointment", unconfirmed)
  if (notice) toast.warning(notice, { duration: CALENDAR_NOTICE_MS })
}

type GoogleProps = {
  /** The shop's own Google events. Streams in after Gradia's jobs. */
  google?: Promise<GoogleWeek>
  googleAvailable?: boolean
}

export function CalendarWeekView({ initial, ...google }: { initial: CalendarWeek } & GoogleProps) {
  // Week-specific dialogs and pending drag operations cannot follow navigation.
  return <Week key={initial.weekKey} initial={initial} {...google} />
}

/** null until the first answer. A refresh keeps the last answer on screen until the next one lands. */
function useGoogleWeek(promise: Promise<GoogleWeek> | undefined): GoogleWeek | null {
  const [week, setWeek] = React.useState<GoogleWeek | null>(null)
  React.useEffect(() => {
    if (!promise) return
    let current = true
    promise.then(
      (value) => { if (current) setWeek(value) },
      () => { if (current) setWeek({ state: "unavailable" }) }
    )
    return () => { current = false }
  }, [promise])
  return week
}

function Week({ initial, google, googleAvailable = false }: { initial: CalendarWeek } & GoogleProps) {
  const googleWeek = useGoogleWeek(google)
  const googleEvents = googleWeek?.state === "ok" ? googleWeek.events : []
  const router = useRouter()
  const [jobs, setJobs] = React.useState(initial.jobs)
  const [serverJobs, setServerJobs] = React.useState(initial.jobs)
  const [openJobId, setOpenJobId] = React.useState<string | null>(null)
  const [blockOpen, setBlockOpen] = React.useState(false)
  const [dragId, setDragId] = React.useState<string | null>(null)
  // P0-004: a drag onto a busy slot warns and asks for a recorded reason.
  const [conflictMove, setConflictMove] = React.useState<{
    id: string
    iso: string
    labels: string[]
  } | null>(null)

  // Every day, time and drop below is in the SHOP's zone, never the device's.
  const zone = initial.zone
  const days = initial.days
  const allDayRows = Math.max(0, ...days.map((day) => googleEventsOnDay(googleEvents, day).filter((g) => g.allDay).length))
  const openJob = jobs.find((j) => j.id === openJobId) ?? null
  const device = React.useSyncExternalStore(noop, deviceTimeZone, () => null)

  // A same-week refresh preserves the open card but replaces optimistic edits
  // with the server's bookings, blocks and calendar links before painting.
  if (serverJobs !== initial.jobs) {
    setServerJobs(initial.jobs)
    setJobs(initial.jobs)
  }
  const needsCalendarCheck = jobs.filter((job) =>
    job.calendarLinkMissing && !job.isBlock && (job.status === "booked" || job.status === "confirmed")
  )

  const prevWeek = addDaysToKey(initial.weekKey, -7)
  const nextWeek = addDaysToKey(initial.weekKey, 7)

  function jobsOn(day: CalendarDay): CalendarJob[] {
    return jobs
      .filter((j) => shopDate(new Date(j.scheduledAt), zone) === day.key)
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
  }

  function bookedMinutes(day: CalendarDay): number {
    return jobsOn(day).reduce((sum, j) => sum + j.durationMinutes, 0)
  }

  async function dropOn(day: CalendarDay, e: React.DragEvent) {
    const id = e.dataTransfer.getData("text/job-id") || dragId
    setDragId(null)
    if (!id) return
    const job = jobs.find((j) => j.id === id)
    if (!job) return

    // Vertical drop position → time of day, snapped to 30 minutes.
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const minutesFromTop = Math.max(0, (e.clientY - rect.top) / PX_PER_MIN)
    const snapped = Math.round((GRID_START_HOUR * 60 + minutesFromTop) / 30) * 30
    const date = parseDateKey(day.key)
    if (!date) return
    const newStart = zonedTimeToInstant(date.year, date.month, date.day, snapped, zone)

    const proposedTime = newStart.toISOString()
    setJobs((cur) =>
      cur.map((j) => (j.id === id ? { ...j, scheduledAt: proposedTime } : j))
    )
    const result = await rescheduleJob(id, proposedTime)
    if (!result.ok) {
      setJobs((cur) => cur.map((j) => j.id === id && j.scheduledAt === proposedTime
        ? { ...j, scheduledAt: job.scheduledAt } : j))
      if (result.conflict) {
        // Warn-confirm (P0-004): the move is parked until the owner gives a
        // reason; cancelling leaves everything unchanged.
        setConflictMove({
          id,
          iso: newStart.toISOString(),
          labels: result.conflict.labels,
        })
        return
      }
      toast.error(result.error)
      return
    }
    toast.success(
      result.notificationStaged
        ? "Moved — a heads-up text is waiting in Approvals."
        : "Moved."
    )
    warnIfCalendarUnconfirmed(result.calendarUnconfirmed)
    router.refresh()
  }

  async function confirmConflictMove(reason: string) {
    const move = conflictMove
    if (!move) return
    setConflictMove(null)
    const job = jobs.find((j) => j.id === move.id)
    if (!job) return
    setJobs((cur) =>
      cur.map((j) => (j.id === move.id ? { ...j, scheduledAt: move.iso } : j))
    )
    const result = await rescheduleJob(move.id, move.iso, {
      overrideReason: reason,
    })
    if (!result.ok) {
      setJobs((cur) => cur.map((j) => j.id === move.id && j.scheduledAt === move.iso
        ? { ...j, scheduledAt: job.scheduledAt } : j))
      toast.error(result.error)
      return
    }
    toast.success(STRINGS.conflicts.overrideRecorded)
    warnIfCalendarUnconfirmed(result.calendarUnconfirmed)
    router.refresh()
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Link
            href={`/calendar?week=${prevWeek}`}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:text-foreground"
            aria-label="Previous week"
          >
            <ChevronLeft className="size-4" aria-hidden />
          </Link>
          <p className="text-sm font-medium text-foreground">
            Week of {formatDateKey(initial.weekKey, { month: "long", day: "numeric" })}
          </p>
          <Link
            href={`/calendar?week=${nextWeek}`}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:text-foreground"
            aria-label="Next week"
          >
            <ChevronRight className="size-4" aria-hidden />
          </Link>
        </div>
        <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => setBlockOpen(true)}>
          <Plus className="size-4" aria-hidden />
          Block time
        </Button>
      </div>

      <ZoneLine week={initial} device={device} />
      {google ? <GoogleLine week={googleWeek} available={googleAvailable} weekKey={initial.weekKey} /> : null}

      {needsCalendarCheck.length > 0 ? (
        <section aria-label="Check Google Calendar" className="flex items-start gap-3 rounded-lg border border-status-warning-fg/30 bg-card px-4 py-3">
          <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-status-warning-fg" />
          <div className="min-w-0">
            <h2 className="text-sm font-medium">Check Google Calendar</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {needsCalendarCheck.length === 1
                ? "This job is booked in Gradia. Add it to Google Calendar only if it’s missing."
                : "These jobs are booked in Gradia. Add only the ones missing from Google Calendar."}
            </p>
            <ul className="mt-1 max-h-40 overflow-y-auto">
              {needsCalendarCheck.map((job) => (
                <li key={job.id}>
                  <button type="button" onClick={() => setOpenJobId(job.id)}
                    className="rounded py-1.5 text-left text-sm font-medium text-accent-text underline underline-offset-4">
                    {job.customerName || job.serviceName || "Job"} · {formatDateKey(shopDate(new Date(job.scheduledAt), zone), { weekday: "short", month: "short", day: "numeric" })} · {formatTime(job.scheduledAt, zone)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {/* Desktop week grid */}
      <div className="hidden grid-cols-7 gap-2 lg:grid">
        {days.map((day) => {
          const list = jobsOn(day)
          const lanes = laneLayout(
            list.map((job) => {
              const { top, height } = blockPosition(job, zone)
              return { id: job.id, start: top, end: top + height }
            })
          )
          const booked = bookedMinutes(day)
          const capacity = capacityMinutesOnWeekday(initial.workingHours, weekdayOfKey(day.key))
          const overCapacity = booked > capacity
          const isToday = day.key === initial.todayKey
          const fromGoogle = googleEventsOnDay(googleEvents, day)
          return (
            <div key={day.key} className="min-w-0">
              <div className="flex items-center justify-between px-1 pb-1.5">
                <p
                  className={cn(
                    "text-xs font-medium",
                    isToday ? "text-accent-text" : "text-foreground"
                  )}
                >
                  {formatDateKey(day.key, { weekday: "short", day: "numeric" })}
                </p>
                {overCapacity ? (
                  <span
                    className="flex items-center gap-1 text-[11px] text-status-warning-fg"
                    title={`${Math.round(booked / 60)}h booked — past your working hours`}
                  >
                    <AlertTriangle className="size-3" aria-hidden />
                    over
                  </span>
                ) : null}
              </div>
              {/* Every day reserves the same room, so the hours line up across the week. */}
              <div style={{ minHeight: allDayRows * ALL_DAY_ROW_PX }}>
              {fromGoogle.filter((g) => g.allDay).map((g) => (
                <p key={g.event.id} style={{ height: ALL_DAY_ROW_PX - 4 }} className="mb-1 truncate rounded-sm border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground" title={googleTitle(g)}>
                  <span className="sr-only">{STRINGS.googleCalendar.fromGoogle}: </span>
                  {googleTitle(g)} · {STRINGS.googleCalendar.allDay}
                </p>
              ))}
              </div>
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  void dropOn(day, e)
                }}
                className={cn(
                  "relative rounded-md border border-border/50 bg-card/40",
                  isToday && "border-primary/30"
                )}
                style={{ height: (GRID_END_HOUR - GRID_START_HOUR) * 60 * PX_PER_MIN }}
              >
                {fromGoogle.filter((g) => !g.allDay).map((g) => (
                  <GoogleBlock key={g.event.id} item={g} zone={zone} />
                ))}
                {list.map((job) => {
                  const { top, height } = blockPosition(job, zone)
                  const { lane, lanes: across } = lanes.get(job.id)!
                  const tone = STATUS_TONE[job.status]
                  return (
                    <button
                      key={job.id}
                      type="button"
                      draggable={!job.isBlock}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/job-id", job.id)
                        setDragId(job.id)
                      }}
                      onClick={() => setOpenJobId(job.id)}
                      style={{ top, height, left: `calc(${(lane / across) * 100}% + 2px)`, width: `calc(${100 / across}% - 4px)` }}
                      className={cn(
                        "absolute flex flex-col items-start justify-start overflow-hidden rounded-lg border bg-card py-1 text-left transition-colors hover:border-border",
                        across > 1 ? "px-1" : "px-2",
                        job.isBlock ? "border-dashed border-border/60 opacity-70" : tone.block
                      )}
                    >
                      <p className={cn("flex max-w-full items-center gap-1 text-[11px] font-medium text-foreground", across > 1 ? "flex-wrap" : "truncate")}>
                        <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} aria-hidden />
                        {formatTime(job.scheduledAt, zone)}
                        {job.bay ? (
                          <span className="rounded border border-border/60 px-1 text-[10px] text-muted-foreground">
                            Bay {job.bay}
                          </span>
                        ) : null}
                        {job.weatherFlag ? (
                          <CloudRain className="size-3 text-status-warning-fg" aria-label="Weather risk" />
                        ) : null}
                      </p>
                      <p className={cn("max-w-full text-[11px] text-muted-foreground", across > 1 ? "break-words" : "truncate")}>
                        {job.isBlock ? job.serviceName : (job.customerName ?? job.serviceName ?? "Job")}
                      </p>
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      {/* Mobile: the whole day, phone-only. Drive order = time order. */}
      <div className="space-y-6 lg:hidden">
        {days.map((day) => {
          const list = jobsOn(day)
          const fromGoogle = googleEventsOnDay(googleEvents, day)
          if (list.length === 0 && fromGoogle.length === 0) return null
          const isToday = day.key === initial.todayKey
          return (
            <section key={day.key} className="space-y-2">
              <p className={cn("text-xs font-medium", isToday ? "text-accent-text" : "text-foreground")}>
                {formatDateKey(day.key, { weekday: "long", month: "short", day: "numeric" })}
              </p>
              {list.map((job) => (
                <MobileJobRow
                  key={job.id}
                  job={job}
                  zone={zone}
                  onOpen={() => setOpenJobId(job.id)}
                  onStatus={(status) =>
                    setJobs((cur) => cur.map((j) => (j.id === job.id ? { ...j, status } : j)))
                  }
                />
              ))}
              {fromGoogle.map((g) => (
                <div key={g.event.id} className="rounded-md border border-dashed border-border px-4 py-3">
                  <p className="text-sm text-foreground">{googleTitle(g)}</p>
                  <p className="text-xs text-muted-foreground">
                    <span className="font-data">
                      {g.allDay ? STRINGS.googleCalendar.allDay : `${formatTime(g.event.startIso, zone)}–${formatTime(g.event.endIso, zone)}`}
                    </span>{" "}
                    · {STRINGS.googleCalendar.fromGoogle}
                  </p>
                </div>
              ))}
            </section>
          )
        })}
        {jobs.length === 0 && googleEvents.length === 0 ? (
          <p className="rounded-md border border-border/60 bg-card px-6 py-12 text-center text-sm text-muted-foreground">
            Nothing on the books this week — approved bookings land here on
            their own.
          </p>
        ) : null}
      </div>

      <JobCardSheet
        job={openJob}
        zone={zone}
        onClose={() => setOpenJobId(null)}
        onChanged={(id, status) =>
          setJobs((cur) => cur.map((j) => (j.id === id ? { ...j, status } : j)))
        }
      />

      <BlockTimeDialog
        open={blockOpen}
        onClose={() => setBlockOpen(false)}
        onCreated={() => {
          setBlockOpen(false)
          router.refresh()
        }}
        weekKey={initial.weekKey}
        zone={zone}
        zoneLabel={initial.zoneLabel}
      />

      <ConflictMoveDialog
        move={conflictMove}
        onCancel={() => setConflictMove(null)}
        onConfirm={confirmConflictMove}
      />
    </div>
  )
}

/** Where a job sits on the week grid. Short jobs keep enough height to read. */
function blockPosition(job: CalendarJob, zone: string) {
  const top = Math.max(0, (minutesIntoDay(job.scheduledAt, zone) - GRID_START_HOUR * 60) * PX_PER_MIN)
  return { top, height: Math.max(34, job.durationMinutes * PX_PER_MIN) }
}

const googleTitle = (g: GoogleEventOnDay) => g.event.title ?? STRINGS.googleCalendar.untitled

/** A Google event on the grid: visible time, not a job. It can't be dragged or opened here. */
function GoogleBlock({ item, zone }: { item: GoogleEventOnDay; zone: string }) {
  const from = Math.max(item.startMinutes, GRID_START_HOUR * 60)
  const to = Math.min(item.endMinutes, GRID_END_HOUR * 60)
  // Outside the drawn hours: pin a slim marker to the nearest edge, so it is never hidden.
  const outside = to <= from
  const top = outside
    ? item.startMinutes < GRID_START_HOUR * 60 ? 0 : (GRID_END_HOUR - GRID_START_HOUR) * 60 * PX_PER_MIN - 18
    : (from - GRID_START_HOUR * 60) * PX_PER_MIN
  const height = outside ? 18 : Math.max(18, (to - from) * PX_PER_MIN)
  const label = `${formatTime(item.event.startIso, zone)} ${googleTitle(item)}`
  return (
    <div
      data-google-event
      title={`${label} (${STRINGS.googleCalendar.fromGoogle})`}
      style={{ top, height }}
      className="absolute inset-x-0.5 overflow-hidden rounded-md border border-dashed border-border bg-muted/30 px-2 py-0.5"
    >
      <p className="truncate text-[11px] text-muted-foreground">
        <span className="sr-only">{STRINGS.googleCalendar.fromGoogle}: </span>
        {label}
      </p>
    </div>
  )
}

/** One line on what the page knows about Google right now. A failed read never looks like a free week. */
function GoogleLine({ week, available, weekKey }: { week: GoogleWeek | null; available: boolean; weekKey: DateKey }) {
  const T = STRINGS.googleCalendar
  if (week?.state === "not_connected") {
    if (!available) return null
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/60 bg-card px-4 py-3">
        <p className="text-sm text-muted-foreground">{T.connectPrompt}</p>
        <a
          href={`/api/aurinko/auth/start?access=calendar&next=${encodeURIComponent(`/calendar?week=${weekKey}`)}`}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          {T.connect}
        </a>
      </div>
    )
  }
  return (
    <p role="status" className={cn("text-xs", week?.state === "unavailable" ? "text-status-warning-fg" : "text-muted-foreground")}>
      {week === null ? T.loading : week.state === "unavailable" ? (
        <>
          <AlertTriangle className="mr-1 inline size-3" aria-hidden />
          {T.unavailable}{" "}
          <Link href="/settings#email" className="underline underline-offset-4">{T.check}</Link>
        </>
      ) : (
        <>
          {T.shown(week.events.length)}
          {week.unplaced > 0 ? ` ${T.unplaced(week.unplaced)}` : ""}
        </>
      )}
    </p>
  )
}

/** P0-004 warn-confirm for drag-reschedule: names the conflicts, requires a
 *  reason (recorded with the override), cancel changes nothing. */
function ConflictMoveDialog({
  move,
  onCancel,
  onConfirm,
}: {
  move: { id: string; iso: string; labels: string[] } | null
  onCancel: () => void
  onConfirm: (reason: string) => void
}) {
  // Keyed remount per move — the reason field always starts empty.
  return (
    <Dialog open={move !== null} onOpenChange={(o) => !o && onCancel()}>
      {move ? (
        <ConflictMoveDialogBody
          key={`${move.id}-${move.iso}`}
          move={move}
          onCancel={onCancel}
          onConfirm={onConfirm}
        />
      ) : null}
    </Dialog>
  )
}

function ConflictMoveDialogBody({
  move,
  onCancel,
  onConfirm,
}: {
  move: { id: string; iso: string; labels: string[] }
  onCancel: () => void
  onConfirm: (reason: string) => void
}) {
  const [reason, setReason] = React.useState("")
  return (
    <DialogContent className="max-w-sm">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 font-display">
          <AlertTriangle className="size-4 text-status-warning-fg" aria-hidden />
          {STRINGS.conflicts.warningTitle}
        </DialogTitle>
        <DialogDescription>
          This time overlaps with what&apos;s already on the books.
        </DialogDescription>
      </DialogHeader>
      <ul className="list-disc space-y-1 pl-5 text-sm text-foreground/90">
        {move.labels.map((label) => (
          <li key={label}>{label}</li>
        ))}
      </ul>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (!reason.trim()) return
          onConfirm(reason.trim())
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="conflict-move-reason">
            {STRINGS.conflicts.overrideReasonLabel}
          </Label>
          <Input
            id="conflict-move-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={STRINGS.conflicts.overrideReasonPlaceholder}
            maxLength={300}
          />
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={reason.trim().length === 0}>
            {STRINGS.conflicts.moveAnyway}
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            {STRINGS.conflicts.keepSlot}
          </Button>
        </div>
      </form>
    </DialogContent>
  )
}

function MobileJobRow({
  job,
  zone,
  onOpen,
  onStatus,
}: {
  job: CalendarJob
  zone: string
  onOpen: () => void
  onStatus: (status: JobStatus) => void
}) {
  const [busy, setBusy] = React.useState(false)
  const tone = STATUS_TONE[job.status]
  const next = nextActionsFor(job.status).find((n) => n !== "on_hold")
  const mapsHref =
    job.locationType === "mobile" && job.address
      ? `https://maps.apple.com/?q=${encodeURIComponent(
          Object.values(job.address).filter(Boolean).join(", ")
        )}`
      : null

  async function tapNext() {
    if (!next) return
    setBusy(true)
    const result = await setJobStatus(job.id, next)
    setBusy(false)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    onStatus(next)
  }

  return (
    <div
      className={cn(
        "rounded-md border bg-card px-3.5 py-3",
        job.isBlock ? "border-dashed border-border/60 opacity-70" : tone.block
      )}
    >
      <button type="button" onClick={onOpen} className="flex w-full items-start justify-between gap-2 text-left">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} aria-hidden />
            {formatTime(job.scheduledAt, zone)}
            <span className="truncate">
              {job.isBlock ? job.serviceName : (job.customerName ?? job.serviceName ?? "Job")}
            </span>
          </p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {STATUS_LABEL[job.status]}
            {job.vehicle ? ` · ${job.vehicle}` : ""}
            {job.serviceName && !job.isBlock ? ` · ${job.serviceName}` : ""}
          </p>
        </div>
      </button>
      {job.isBlock ? null : (
        <div className="mt-2 flex items-center gap-2">
          {next ? (
            <Button type="button" size="sm" className="h-8" disabled={busy} onClick={tapNext}>
              {STATUS_LABEL[next]}
            </Button>
          ) : null}
          {mapsHref ? (
            <a
              href={mapsHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1 rounded-sm border border-border/60 px-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <MapPin className="size-3.5" aria-hidden />
              Maps
            </a>
          ) : null}
        </div>
      )}
    </div>
  )
}

function BlockTimeDialog({
  open,
  onClose,
  onCreated,
  weekKey,
  zone,
  zoneLabel,
}: {
  open: boolean
  onClose: () => void
  onCreated: () => void
  weekKey: DateKey
  zone: string
  zoneLabel: string
}) {
  // datetime-local has no zone: the value is read as the SHOP's wall time.
  const defaultStart = `${weekKey}T09:00`
  const [busy, setBusy] = React.useState(false)
  // P0-004: blocking over an existing booking warns and asks for a reason.
  const [conflictLabels, setConflictLabels] = React.useState<string[] | null>(null)
  const [overrideReason, setOverrideReason] = React.useState("")

  async function submit(formData: FormData) {
    const start = String(formData.get("block-start") ?? "")
    const hours = Number(formData.get("block-hours") ?? 1)
    const label = String(formData.get("block-label") ?? "")
    if (!start) return
    const startAt = fromZonedInputValue(start, zone)
    if (!startAt) {
      toast.error("Choose a start date and time.")
      return
    }
    if (conflictLabels && !overrideReason.trim()) {
      toast.error(STRINGS.conflicts.overrideReasonRequired)
      return
    }
    setBusy(true)
    const result = await blockTime(
      startAt.toISOString(),
      Math.round(hours * 60),
      label || undefined,
      conflictLabels && overrideReason.trim()
        ? { overrideReason: overrideReason.trim() }
        : undefined
    )
    setBusy(false)
    if (!result.ok) {
      if (result.conflict) {
        setConflictLabels(result.conflict.labels)
        return
      }
      toast.error(result.error)
      return
    }
    toast.success(
      conflictLabels ? STRINGS.conflicts.overrideRecorded : "Time blocked."
    )
    setConflictLabels(null)
    setOverrideReason("")
    onCreated()
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setConflictLabels(null)
          setOverrideReason("")
          onClose()
        }
      }}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="font-display">Block time</DialogTitle>
          <DialogDescription>
            Hold space on the calendar — lunch, errands, buffer between jobs.
          </DialogDescription>
        </DialogHeader>
        <form action={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="block-start">Start ({zoneLabel})</Label>
            <Input id="block-start" name="block-start" type="datetime-local" defaultValue={defaultStart} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="block-hours">Hours</Label>
            <Input id="block-hours" name="block-hours" inputMode="decimal" defaultValue="1" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="block-label">Label (optional)</Label>
            <Input id="block-label" name="block-label" placeholder="Lunch" />
          </div>
          {conflictLabels ? (
            <div className="space-y-2 rounded-md border border-status-warning/25 bg-status-warning-bg px-3 py-2.5">
              <p className="flex items-center gap-2 text-xs font-medium text-status-warning-fg">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                {STRINGS.conflicts.warningTitle}
              </p>
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-status-warning-fg">
                {conflictLabels.map((label) => (
                  <li key={label}>{label}</li>
                ))}
              </ul>
              <div className="space-y-1.5">
                <Label htmlFor="block-override-reason" className="text-xs">
                  {STRINGS.conflicts.overrideReasonLabel}
                </Label>
                <Input
                  id="block-override-reason"
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder={STRINGS.conflicts.overrideReasonPlaceholder}
                  maxLength={300}
                />
              </div>
            </div>
          ) : null}
          <Button
            type="submit"
            disabled={busy || (conflictLabels !== null && overrideReason.trim().length === 0)}
            className="w-full"
          >
            {conflictLabels ? STRINGS.conflicts.blockAnyway : "Block it"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Which clock this page uses, said plainly. The device zone is named only
 *  when it differs, so a viewer elsewhere knows the times are the shop's. */
function ZoneLine({ week, device }: { week: CalendarWeek; device: string | null }) {
  const T = STRINGS.timeZone
  if (week.zoneFallback) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-status-warning-fg">
        <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
        {T.fallbackState}{" "}
        <Link href="/settings#time-zone" className="underline underline-offset-2">
          {T.settingsTitle}
        </Link>
      </p>
    )
  }
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground" data-testid="calendar-zone">
      <p>
        {T.shownIn(week.zoneLabel)}
        {week.zoneConfirmed ? null : (
          <>
            {" · "}
            <Link href="/settings#time-zone" className="text-accent-text underline-offset-2 hover:underline">
              {T.unconfirmedHint}
            </Link>
          </>
        )}
      </p>
      {device && device !== week.zone ? <p>{T.deviceDiffers(timeZoneLabel(device))}</p> : null}
    </div>
  )
}
