"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { AlertTriangle, Hourglass, MapPin } from "lucide-react"
import { toast } from "sonner"

import { blockTime, rescheduleJob, setJobStatus } from "@/app/actions/jobs"
import { CalendarSkeleton } from "@/components/gradia/calendar-skeleton"
import {
  CalendarTimeGrid,
  formatClock,
  jobBlockLabel,
  type PlacedJob,
} from "@/components/gradia/calendar-time-grid"
import { CalendarToolbar, takeNavFocus } from "@/components/gradia/calendar-toolbar"
import { EmptyState } from "@/components/gradia/empty-state"
import { JobCardSheet, NEXT_ACTION_COPY } from "@/components/gradia/job-card-sheet"
import { JOB_STATUS_LABEL, JobStatusIcon, JobStatusLabel } from "@/components/gradia/job-status"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  calendarHref,
  localDateFromKey,
  localDayKey,
  localInstant,
  localMinutesOfDay,
  rangeDays,
  type CalendarView,
  type DayKey,
} from "@/lib/calendar-view"
import type {
  CalendarApprovals,
  CalendarPendingItem,
  CalendarRange,
} from "@/lib/data/calendar"
import { JOB_STATUSES, nextActionsFor } from "@/lib/jobs"
import { STRINGS } from "@/lib/strings"
import type { JobStatus } from "@/lib/types/database"
import { cn } from "@/lib/utils"

/**
 * Calendar (CRM C4b; schedule slice 2026-11-28). Desktop: a week or day time
 * grid. Phone: the same range as a day-by-day list in drive order. Status is
 * an icon plus its label, never color alone.
 *
 * Owner moves (drag, or Move on the job card) and blocked time stay the
 * owner's direct actions through the existing server actions and conflict
 * warning. Anything that would reach a customer — a reschedule heads-up, a
 * reminder, a proposed booking — waits in Approvals; this screen shows what
 * is waiting and links there, and never approves or sends.
 *
 * Times are drawn in the browser's zone. The page renders only once the
 * browser is in charge (a skeleton until then), so server and browser
 * never disagree about the time of day.
 */

const noopSubscribe = () => () => {}

export function CalendarWeekView({ initial }: { initial: CalendarRange }) {
  const isClient = React.useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  )
  return isClient ? <CalendarBody initial={initial} /> : <CalendarSkeleton />
}

/** Statuses hidden from view, kept while the owner moves between ranges. */
let rememberedHidden: JobStatus[] = []

type ConflictMove = { id: string; iso: string; labels: string[] }

function CalendarBody({ initial }: { initial: CalendarRange }) {
  const router = useRouter()
  const s = STRINGS.pages.calendar
  const { view, anchor, days } = initial
  const todayKey = localDayKey(new Date())

  // Server data is the truth. Local state carries optimistic edits only
  // until the next server render, so a refresh (new blocked time, a status
  // change elsewhere) always shows up.
  const [jobs, setJobs] = React.useState(initial.jobs)
  const [syncedJobs, setSyncedJobs] = React.useState(initial.jobs)
  if (syncedJobs !== initial.jobs) {
    setSyncedJobs(initial.jobs)
    setJobs(initial.jobs)
  }

  const [openJobId, setOpenJobId] = React.useState<string | null>(null)
  const [blockOpen, setBlockOpen] = React.useState(false)
  const [conflictMove, setConflictMove] = React.useState<ConflictMove | null>(null)
  const [statusPanelOpen, setStatusPanelOpen] = React.useState(false)
  const [hidden, setHidden] = React.useState<ReadonlySet<JobStatus>>(
    () => new Set(rememberedHidden)
  )

  // A range the URL didn't name follows this browser's today.
  const correction =
    !initial.explicit && rangeDays(view, todayKey)[0] !== days[0]
      ? calendarHref(view, todayKey)
      : null
  React.useEffect(() => {
    if (correction) router.replace(correction)
  }, [correction, router])

  // Keep keyboard focus on the date control that was pressed.
  React.useEffect(() => {
    const id = takeNavFocus()
    if (id) document.querySelector<HTMLElement>(`[data-calendar-nav="${id}"]`)?.focus()
  }, [initial])

  if (correction) return <CalendarSkeleton />

  const daySet = new Set(days)
  const placed: PlacedJob[] = jobs
    .flatMap((job) => {
      const start = new Date(job.scheduledAt)
      if (Number.isNaN(start.getTime())) return []
      const dayKey = localDayKey(start)
      if (!daySet.has(dayKey)) return []
      const startMin = localMinutesOfDay(start)
      return [{ job, dayKey, start, startMin, endMin: startMin + job.durationMinutes }]
    })
    .sort((a, b) => a.start.getTime() - b.start.getTime())

  const bookedByDay: Record<DayKey, number> = {}
  for (const p of placed) bookedByDay[p.dayKey] = (bookedByDay[p.dayKey] ?? 0) + p.job.durationMinutes

  const visible = placed.filter((p) => p.job.isBlock || !hidden.has(p.job.status))
  const jobTotal = placed.filter((p) => !p.job.isBlock).length
  const jobShown = visible.filter((p) => !p.job.isBlock).length
  const statusCounts = {} as Record<JobStatus, number>
  for (const p of placed) {
    if (!p.job.isBlock) statusCounts[p.job.status] = (statusCounts[p.job.status] ?? 0) + 1
  }

  const approvals = initial.approvals
  const pendingByJob = approvals.status === "ok" ? approvals.byJob : {}
  const waitingByJob: Record<string, number> = {}
  for (const p of placed) {
    const n = pendingByJob[p.job.id]?.length ?? 0
    if (n > 0) waitingByJob[p.job.id] = n
  }
  const proposed =
    approvals.status === "ok"
      ? approvals.proposedBookings.filter(
          (b) => b.startIso !== null && daySet.has(localDayKey(new Date(b.startIso)))
        )
      : []

  const openJob = jobs.find((j) => j.id === openJobId) ?? null

  function toggleStatus(status: JobStatus) {
    const next = new Set(hidden)
    if (next.has(status)) next.delete(status)
    else next.add(status)
    rememberedHidden = [...next]
    setHidden(next)
  }

  function showAll() {
    rememberedHidden = []
    setHidden(new Set())
  }

  function headsUpLine(staged: boolean | undefined) {
    return staged ? s.headsUpStaged : s.headsUpNone
  }

  /** One move path for drag and for Move on the job card. */
  async function moveJob(id: string, newStart: Date) {
    const job = jobs.find((j) => j.id === id)
    if (!job || job.isBlock) return
    const iso = newStart.toISOString()
    if (newStart.getTime() === new Date(job.scheduledAt).getTime()) return
    const prev = jobs
    setJobs((cur) => cur.map((j) => (j.id === id ? { ...j, scheduledAt: iso } : j)))
    const result = await rescheduleJob(id, iso)
    if (!result.ok) {
      setJobs(prev)
      // Warn-confirm (P0-004) only when there is something to override. A
      // failed check or a lost race can't be overridden; say so instead.
      if (result.conflict && result.conflict.labels.length > 0) {
        setConflictMove({ id, iso, labels: result.conflict.labels })
        return
      }
      toast.error(result.error)
      return
    }
    toast.success(`${s.moved} ${headsUpLine(result.notificationStaged)}`)
    router.refresh()
  }

  async function confirmConflictMove(reason: string) {
    const move = conflictMove
    if (!move) return
    setConflictMove(null)
    const prev = jobs
    setJobs((cur) => cur.map((j) => (j.id === move.id ? { ...j, scheduledAt: move.iso } : j)))
    const result = await rescheduleJob(move.id, move.iso, { overrideReason: reason })
    if (!result.ok) {
      setJobs(prev)
      toast.error(result.error)
      return
    }
    toast.success(`${s.movedOverride} ${headsUpLine(result.notificationStaged)}`)
    router.refresh()
  }

  function setStatusLocally(id: string, status: JobStatus) {
    setJobs((cur) => cur.map((j) => (j.id === id ? { ...j, status } : j)))
  }

  return (
    <div className="space-y-4">
      <CalendarToolbar
        view={view}
        anchor={anchor}
        days={days}
        todayKey={todayKey}
        statusPanelOpen={statusPanelOpen}
        hiddenStatusCount={hidden.size}
        onToggleStatusPanel={() => setStatusPanelOpen((v) => !v)}
        onBlockTime={() => setBlockOpen(true)}
      />

      <StatusPanel
        open={statusPanelOpen}
        hidden={hidden}
        counts={statusCounts}
        onToggle={toggleStatus}
      />
      <p role="status" className="sr-only">
        {hidden.size > 0 ? s.showingJobs(jobShown, jobTotal) : ""}
      </p>
      {hidden.size > 0 ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {s.showingJobs(jobShown, jobTotal)}
          <button
            type="button"
            onClick={showAll}
            className="inline-flex min-h-11 items-center text-accent-text underline-offset-4 hover:underline lg:min-h-0"
          >
            {s.showAll}
          </button>
        </p>
      ) : null}

      <ApprovalsStrip
        approvals={approvals}
        proposed={proposed}
        jobsWaiting={Object.keys(waitingByJob).length}
      />

      {initial.jobsTruncated ? (
        <p className="flex items-start gap-2 text-sm text-status-warning-fg">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {s.jobsTruncated}
        </p>
      ) : null}

      {placed.length === 0 ? (
        <EmptyState title={s.emptyTitle[view]} description={s.emptyBody} />
      ) : visible.length === 0 ? (
        <EmptyState
          title={s.filteredEmptyTitle}
          description={s.filteredEmptyBody}
          action={
            <Button type="button" variant="outline" onClick={showAll}>
              {s.showAll}
            </Button>
          }
        />
      ) : (
        <>
          <div className="hidden space-y-2 lg:block" data-calendar-layout="grid">
            <CalendarTimeGrid
              view={view}
              days={days}
              todayKey={todayKey}
              placed={visible}
              bookedByDay={bookedByDay}
              workingHours={initial.workingHours}
              waitingByJob={waitingByJob}
              onOpenJob={setOpenJobId}
              onDropJob={(id, day, minutes) => void moveJob(id, localInstant(day, minutes))}
            />
            <p className="text-xs text-muted-foreground">{s.dragHint}</p>
          </div>
          <div className="lg:hidden" data-calendar-layout="agenda">
            <CalendarAgenda
              view={view}
              days={days}
              todayKey={todayKey}
              placed={visible}
              waitingByJob={waitingByJob}
              onOpen={setOpenJobId}
              onStatus={setStatusLocally}
            />
          </div>
        </>
      )}

      <JobCardSheet
        job={openJob}
        pending={
          openJob === null
            ? []
            : approvals.status === "ok"
              ? (pendingByJob[openJob.id] ?? [])
              : null
        }
        onClose={() => setOpenJobId(null)}
        onChanged={setStatusLocally}
        onMove={(id, start) => {
          setOpenJobId(null)
          void moveJob(id, start)
        }}
      />

      <BlockTimeDialog
        open={blockOpen}
        onClose={() => setBlockOpen(false)}
        onCreated={() => {
          setBlockOpen(false)
          router.refresh()
        }}
        defaultDay={daySet.has(todayKey) ? todayKey : days[0]}
      />

      <ConflictMoveDialog
        move={conflictMove}
        onCancel={() => setConflictMove(null)}
        onConfirm={confirmConflictMove}
      />
    </div>
  )
}

/** Status display options and, at the same time, the key to the icons. */
function StatusPanel({
  open,
  hidden,
  counts,
  onToggle,
}: {
  open: boolean
  hidden: ReadonlySet<JobStatus>
  counts: Record<JobStatus, number>
  onToggle: (status: JobStatus) => void
}) {
  const s = STRINGS.pages.calendar
  return (
    <fieldset
      id="calendar-status-panel"
      hidden={!open}
      className="rounded-md border border-border px-3 py-2"
    >
      <legend className="px-1 text-xs text-muted-foreground">{s.statusLegend}</legend>
      <div className="flex flex-wrap gap-x-5">
        {JOB_STATUSES.map(({ key }) => {
          const n = counts[key] ?? 0
          return (
            <label
              key={key}
              className="inline-flex min-h-11 items-center gap-2 text-sm text-foreground lg:min-h-9"
            >
              <input
                type="checkbox"
                checked={!hidden.has(key)}
                onChange={() => onToggle(key)}
                className="size-4 accent-primary"
              />
              <JobStatusLabel status={key} />
              <span className="font-data text-xs text-muted-foreground" aria-hidden>
                {n}
              </span>
              <span className="sr-only">, {s.statusCount(n)}</span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

/**
 * What is waiting on the owner for these days. Rendered only when there is
 * something to say; an unreadable approvals check says so instead of
 * implying nothing is waiting.
 */
function ApprovalsStrip({
  approvals,
  proposed,
  jobsWaiting,
}: {
  approvals: CalendarApprovals
  proposed: CalendarPendingItem[]
  jobsWaiting: number
}) {
  const s = STRINGS.pages.calendar
  const unavailable = approvals.status === "unavailable"
  const partial = approvals.status === "ok" && approvals.partial
  if (!unavailable && !partial && proposed.length === 0 && jobsWaiting === 0) return null

  return (
    <section
      aria-labelledby="calendar-approvals-heading"
      className="space-y-2 rounded-md border border-border bg-card px-4 py-3"
    >
      <h3
        id="calendar-approvals-heading"
        className="flex items-center gap-1.5 text-sm font-medium text-foreground"
      >
        <Hourglass className="size-3.5 text-status-warning-fg" aria-hidden />
        {s.approvalsHeading}
      </h3>
      {unavailable ? (
        <p className="flex items-start gap-2 text-sm text-status-warning-fg">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {s.approvalsUnavailable}
        </p>
      ) : null}
      {jobsWaiting > 0 ? (
        <p className="text-sm text-muted-foreground">{s.jobsWaiting(jobsWaiting)}</p>
      ) : null}
      {proposed.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-sm text-muted-foreground">{s.proposedBookings(proposed.length)}</p>
          <ul className="space-y-1">
            {proposed.map((item) => {
              const when = new Date(item.startIso as string).toLocaleString(undefined, {
                weekday: "short",
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })
              const who = item.customerName ?? s.pendingKind.booking
              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm"
                >
                  <span className="text-foreground">
                    <span className="tabular-nums">{when}</span> · {who}
                    {item.serviceName ? (
                      <span className="text-muted-foreground"> · {item.serviceName}</span>
                    ) : null}
                  </span>
                  <Link
                    href={`/approvals/${item.id}`}
                    className="inline-flex min-h-11 items-center text-accent-text underline-offset-4 hover:underline lg:min-h-0"
                  >
                    {s.reviewInApprovals}
                    <span className="sr-only">: {`${s.pendingKind.booking}, ${who}, ${when}`}</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
      {partial ? <p className="text-sm text-muted-foreground">{s.approvalsPartial}</p> : null}
      <Link
        href="/approvals"
        className="inline-flex min-h-11 items-center text-sm text-accent-text underline-offset-4 hover:underline lg:min-h-0"
      >
        {s.openApprovals}
      </Link>
    </section>
  )
}

/** Phone layout: each day in drive order (time order). Today always shows. */
function CalendarAgenda({
  view,
  days,
  todayKey,
  placed,
  waitingByJob,
  onOpen,
  onStatus,
}: {
  view: CalendarView
  days: DayKey[]
  todayKey: DayKey
  placed: PlacedJob[]
  waitingByJob: Record<string, number>
  onOpen: (id: string) => void
  onStatus: (id: string, status: JobStatus) => void
}) {
  const s = STRINGS.pages.calendar
  const listDays =
    view === "day" ? days : days.filter((d) => d === todayKey || placed.some((p) => p.dayKey === d))
  return (
    <div className="space-y-6">
      {listDays.map((day) => {
        const rows = placed.filter((p) => p.dayKey === day)
        const isToday = day === todayKey
        const headingId = `agenda-day-${day}`
        return (
          <section key={day} aria-labelledby={headingId} className="space-y-2">
            <h3
              id={headingId}
              className={cn("text-sm font-medium", isToday ? "text-accent-text" : "text-foreground")}
            >
              {localDateFromKey(day).toLocaleDateString(undefined, {
                weekday: "long",
                month: "short",
                day: "numeric",
              })}
            </h3>
            {rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">{s.nothingBooked}</p>
            ) : (
              <ul className="space-y-2">
                {rows.map((p) => (
                  <AgendaRow
                    key={p.job.id}
                    placed={p}
                    waiting={waitingByJob[p.job.id] ?? 0}
                    onOpen={() => onOpen(p.job.id)}
                    onStatus={(status) => onStatus(p.job.id, status)}
                  />
                ))}
              </ul>
            )}
          </section>
        )
      })}
    </div>
  )
}

function AgendaRow({
  placed,
  waiting,
  onOpen,
  onStatus,
}: {
  placed: PlacedJob
  waiting: number
  onOpen: () => void
  onStatus: (status: JobStatus) => void
}) {
  const s = STRINGS.pages.calendar
  const { job, start } = placed
  const [busy, setBusy] = React.useState(false)
  const next = nextActionsFor(job.status).find((n) => n !== "on_hold")
  const mapsHref =
    job.locationType === "mobile" && job.address
      ? `https://maps.apple.com/?q=${encodeURIComponent(
          Object.values(job.address).filter(Boolean).join(", ")
        )}`
      : null
  const title = job.isBlock
    ? (job.serviceName ?? s.blockedTime)
    : (job.customerName ?? job.serviceName ?? s.untitledJob)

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
    <li
      className={cn(
        "rounded-md border bg-card px-3.5 py-3",
        job.isBlock
          ? "border-dashed border-border"
          : job.status === "on_hold"
            ? "border-status-warning-fg/60"
            : "border-border"
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-label={jobBlockLabel(placed, waiting)}
        className="flex min-h-11 w-full items-start text-left"
      >
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            {job.isBlock ? null : <JobStatusIcon status={job.status} />}
            <span className="font-data">{formatClock(start)}</span>
            <span className="truncate">{title}</span>
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {job.isBlock ? s.blockedTime : JOB_STATUS_LABEL[job.status]}
            {job.vehicle ? ` · ${job.vehicle}` : ""}
            {job.serviceName && !job.isBlock ? ` · ${job.serviceName}` : ""}
          </span>
          {waiting > 0 ? (
            <span className="mt-1 flex items-center gap-1 text-xs text-status-warning-fg">
              <Hourglass className="size-3" aria-hidden />
              {s.waitingCount(waiting)}
            </span>
          ) : null}
        </span>
      </button>
      {job.isBlock ? null : (
        <div className="mt-2 flex items-center gap-2">
          {next ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={busy}
              onClick={tapNext}
            >
              {NEXT_ACTION_COPY[next] ?? JOB_STATUS_LABEL[next]}
            </Button>
          ) : null}
          {mapsHref ? (
            <a
              href={mapsHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1 rounded-sm border border-border px-3 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              <MapPin className="size-3.5" aria-hidden />
              {s.maps}
            </a>
          ) : null}
        </div>
      )}
    </li>
  )
}

/** P0-004 warn-confirm for a move: names the conflicts, requires a reason
 *  (recorded with the override), and cancel changes nothing. */
function ConflictMoveDialog({
  move,
  onCancel,
  onConfirm,
}: {
  move: ConflictMove | null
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
  move: ConflictMove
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
        <DialogDescription>{STRINGS.pages.calendar.conflictBody}</DialogDescription>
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

function BlockTimeDialog({
  open,
  onClose,
  onCreated,
  defaultDay,
}: {
  open: boolean
  onClose: () => void
  onCreated: () => void
  /** Today when it is on screen, else the first day shown. */
  defaultDay: DayKey
}) {
  const s = STRINGS.pages.calendar
  // datetime-local wants local "YYYY-MM-DDTHH:mm".
  const defaultStart = `${defaultDay}T09:00`
  const [busy, setBusy] = React.useState(false)
  // P0-004: blocking over an existing booking warns and asks for a reason.
  const [conflictLabels, setConflictLabels] = React.useState<string[] | null>(null)
  const [overrideReason, setOverrideReason] = React.useState("")

  async function submit(formData: FormData) {
    const start = String(formData.get("block-start") ?? "")
    const hours = Number(formData.get("block-hours") ?? 1)
    const label = String(formData.get("block-label") ?? "")
    if (!start) return
    if (conflictLabels && !overrideReason.trim()) {
      toast.error(STRINGS.conflicts.overrideReasonRequired)
      return
    }
    setBusy(true)
    const result = await blockTime(
      new Date(start).toISOString(),
      Math.round(hours * 60),
      label || undefined,
      conflictLabels && overrideReason.trim()
        ? { overrideReason: overrideReason.trim() }
        : undefined
    )
    setBusy(false)
    if (!result.ok) {
      // Only a named conflict can be overridden; a failed check or a lost
      // race is refused with its own explanation.
      if (result.conflict && result.conflict.labels.length > 0) {
        setConflictLabels(result.conflict.labels)
        return
      }
      toast.error(result.error)
      return
    }
    toast.success(conflictLabels ? s.blockedOverride : s.blocked)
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
          <DialogTitle className="font-display">{s.blockTitle}</DialogTitle>
          <DialogDescription>{s.blockBody}</DialogDescription>
        </DialogHeader>
        <form action={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="block-start">{s.blockStart}</Label>
            <Input
              key={defaultStart}
              id="block-start"
              name="block-start"
              type="datetime-local"
              defaultValue={defaultStart}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="block-hours">{s.blockHours}</Label>
            <Input id="block-hours" name="block-hours" inputMode="decimal" defaultValue="1" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="block-label">{s.blockLabel}</Label>
            <Input id="block-label" name="block-label" placeholder={s.blockLabelPlaceholder} />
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
            {conflictLabels ? STRINGS.conflicts.blockAnyway : s.blockSubmit}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
