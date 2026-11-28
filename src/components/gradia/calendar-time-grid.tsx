"use client"

import Link from "next/link"
import { AlertTriangle, CloudRain, Hourglass } from "lucide-react"

import { JOB_STATUS_LABEL, JobStatusIcon } from "@/components/gradia/job-status"
import {
  calendarHref,
  gridHourRange,
  layoutLanes,
  localDateFromKey,
  type CalendarView,
  type DayKey,
} from "@/lib/calendar-view"
import type { CalendarJob } from "@/lib/data/calendar"
import { STRINGS } from "@/lib/strings"
import {
  capacityMinutesFor,
  parseTimeMinutes,
  weekdayOf,
  type WorkingHours,
} from "@/lib/working-hours"
import { cn } from "@/lib/utils"

/**
 * Desktop time grid for the week (7 columns) or one day. An hour gutter and
 * hour lines make times readable at a glance; the drawn hours widen to fit
 * working hours and every job; overlapping jobs sit side by side instead of
 * hiding each other. Each job is a button whose name carries its time,
 * customer, status, and anything waiting in Approvals. Dragging is a mouse
 * shortcut — the job card's Move does the same from a keyboard or a phone.
 */

/** A job placed on a local day, in local minutes since midnight. */
export type PlacedJob = {
  job: CalendarJob
  dayKey: DayKey
  start: Date
  startMin: number
  endMin: number
}

const PX_PER_MIN: Record<CalendarView, number> = { week: 1.1, day: 1.4 }
const MIN_BLOCK_PX = 38
const SNAP_MINUTES = 30

export function formatHours(minutes: number): string {
  const hours = Math.round((minutes / 60) * 10) / 10
  return `${hours}h`
}

export function formatClock(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
}

function hourLabel(hour: number): string {
  return new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: "numeric" })
}

function openMinutes(hours: WorkingHours, day: DayKey): { open: number; close: number } | null {
  const h = hours[weekdayOf(localDateFromKey(day))]
  if (!h) return null
  const open = parseTimeMinutes(h.open)
  const close = parseTimeMinutes(h.close)
  return open == null || close == null ? null : { open, close }
}

/** One screen-reader sentence per job, built from what the block shows. */
export function jobBlockLabel(p: PlacedJob, waiting: number): string {
  const s = STRINGS.pages.calendar
  const end = new Date(p.start.getTime() + p.job.durationMinutes * 60_000)
  const parts = [s.timeRange(formatClock(p.start), formatClock(end))]
  if (p.job.isBlock) {
    parts.push(p.job.serviceName ?? s.blockedTime)
  } else {
    parts.push(p.job.customerName ?? p.job.serviceName ?? s.untitledJob)
    if (p.job.customerName && p.job.serviceName) parts.push(p.job.serviceName)
    parts.push(JOB_STATUS_LABEL[p.job.status])
  }
  if (p.job.bay) parts.push(s.bay(p.job.bay))
  if (p.job.weatherFlag) parts.push(s.weatherRisk)
  if (waiting > 0) parts.push(s.waitingCount(waiting))
  return parts.join(", ")
}

export function CalendarTimeGrid({
  view,
  days,
  todayKey,
  placed,
  bookedByDay,
  workingHours,
  waitingByJob,
  onOpenJob,
  onDropJob,
}: {
  view: CalendarView
  days: DayKey[]
  todayKey: DayKey
  /** Jobs to draw (already filtered for display), sorted by start. */
  placed: PlacedJob[]
  /** Booked minutes per day from every job, filtered or not. */
  bookedByDay: Record<DayKey, number>
  workingHours: WorkingHours
  waitingByJob: Record<string, number>
  onOpenJob: (id: string) => void
  onDropJob: (id: string, day: DayKey, minutesOfDay: number) => void
}) {
  const s = STRINGS.pages.calendar
  const ppm = PX_PER_MIN[view]
  const opens = days.map((d) => openMinutes(workingHours, d))
  const { startHour, endHour } = gridHourRange(
    placed.map((p) => ({ start: p.startMin, end: Math.min(p.endMin, 24 * 60) })),
    opens.filter((o): o is { open: number; close: number } => o !== null)
  )
  const gridStart = startHour * 60
  const gridEnd = endHour * 60
  const height = (gridEnd - gridStart) * ppm
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i)

  return (
    <div
      className="grid gap-x-2"
      style={{ gridTemplateColumns: `3.25rem repeat(${days.length}, minmax(0, 1fr))` }}
    >
      <div aria-hidden />
      {days.map((day) => {
        const date = localDateFromKey(day)
        const isToday = day === todayKey
        const booked = bookedByDay[day] ?? 0
        const capacity = capacityMinutesFor(workingHours, date)
        // "Thu 26" (ICU's weekday+day pattern reads "26 Thu" in en-US).
        const label =
          view === "week"
            ? `${date.toLocaleDateString(undefined, { weekday: "short" })} ${date.getDate()}`
            : date.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })
        return (
          <div
            key={day}
            className="min-w-0 px-1 pb-2"
            aria-current={isToday ? "date" : undefined}
          >
            <p className={cn("text-sm font-medium", isToday ? "text-accent-text" : "text-foreground")}>
              {view === "week" ? (
                <Link
                  href={calendarHref("day", day)}
                  className="rounded-sm underline-offset-4 hover:underline"
                >
                  {label}
                  <span className="sr-only">, {s.openDayHint}</span>
                </Link>
              ) : (
                label
              )}
            </p>
            {capacity === 0 && booked === 0 ? (
              <p className="text-xs text-muted-foreground">{s.closedDay}</p>
            ) : booked > capacity ? (
              <p className="flex items-center gap-1 text-xs tabular-nums text-status-warning-fg">
                <AlertTriangle className="size-3 shrink-0" aria-hidden />
                {capacity === 0
                  ? s.bookedWhileClosed
                  : s.overHours(formatHours(booked - capacity))}
              </p>
            ) : (
              <p className="text-xs tabular-nums text-muted-foreground">
                {s.hoursBooked(formatHours(booked), formatHours(capacity))}
              </p>
            )}
          </div>
        )
      })}

      <div className="relative" style={{ height }} aria-hidden>
        {hours.map((hour) => (
          <span
            key={hour}
            className={cn(
              "absolute right-1 font-data text-xs text-muted-foreground",
              hour === startHour ? "top-0" : "-translate-y-1/2"
            )}
            style={hour === startHour ? undefined : { top: (hour * 60 - gridStart) * ppm }}
          >
            {hourLabel(hour)}
          </span>
        ))}
      </div>

      {days.map((day) => {
        const dayJobs = placed.filter((p) => p.dayKey === day)
        const lanes = layoutLanes(
          dayJobs.map((p) => ({
            id: p.job.id,
            start: p.startMin,
            end: Math.max(p.endMin, p.startMin + MIN_BLOCK_PX / ppm),
          }))
        )
        return (
          <div
            key={day}
            role="group"
            aria-label={localDateFromKey(day).toLocaleDateString(undefined, {
              weekday: "long",
              month: "long",
              day: "numeric",
            })}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              const id = e.dataTransfer.getData("text/job-id")
              if (!id) return
              const rect = e.currentTarget.getBoundingClientRect()
              const minutes = gridStart + Math.max(0, (e.clientY - rect.top) / ppm)
              // A drop without a pointer position can't name a time: ignore it.
              if (!Number.isFinite(minutes)) return
              const snapped = Math.round(minutes / SNAP_MINUTES) * SNAP_MINUTES
              onDropJob(id, day, Math.min(snapped, 24 * 60 - SNAP_MINUTES))
            }}
            className={cn(
              "relative rounded-md border bg-card/40",
              day === todayKey ? "border-border-strong" : "border-border/60"
            )}
            style={{ height }}
          >
            {hours.slice(1).map((hour) => (
              <div
                key={hour}
                aria-hidden
                className="absolute inset-x-0 border-t border-border/40"
                style={{ top: (hour * 60 - gridStart) * ppm }}
              />
            ))}
            {dayJobs.map((p) => {
              const placement = lanes.get(p.job.id) ?? { lane: 0, lanes: 1 }
              const waiting = waitingByJob[p.job.id] ?? 0
              const top = (p.startMin - gridStart) * ppm
              const blockHeight = Math.max(
                MIN_BLOCK_PX,
                (Math.min(p.endMin, gridEnd) - p.startMin) * ppm
              )
              const title = p.job.isBlock
                ? (p.job.serviceName ?? s.blockedTime)
                : (p.job.customerName ?? p.job.serviceName ?? s.untitledJob)
              // Three or more side-by-side lanes in a week column leave no room
              // for the time: show who, and let the day view show the rest.
              const compact = view === "week" && placement.lanes >= 3
              const icon = p.job.isBlock ? null : (
                <JobStatusIcon status={p.job.status} className="size-3" />
              )
              const waitingIcon =
                waiting > 0 ? (
                  <Hourglass className="ml-auto size-3 shrink-0 text-status-warning-fg" aria-hidden />
                ) : null
              return (
                <button
                  key={p.job.id}
                  type="button"
                  draggable={!p.job.isBlock}
                  onDragStart={(e) => {
                    e.dataTransfer.setData("text/job-id", p.job.id)
                    e.dataTransfer.effectAllowed = "move"
                  }}
                  onClick={() => onOpenJob(p.job.id)}
                  aria-label={jobBlockLabel(p, waiting)}
                  data-job-block={p.job.id}
                  style={{
                    top,
                    height: blockHeight,
                    left: `calc(${(placement.lane / placement.lanes) * 100}% + 2px)`,
                    width: `calc(${100 / placement.lanes}% - 4px)`,
                  }}
                  className={cn(
                    "absolute flex flex-col justify-start overflow-hidden rounded-sm border bg-card px-1.5 py-0.5 text-left text-xs leading-snug transition-colors hover:bg-muted",
                    p.job.isBlock
                      ? "border-dashed border-border text-muted-foreground"
                      : p.job.status === "on_hold"
                        ? "border-status-warning-fg/60"
                        : "border-border-strong"
                  )}
                >
                  {compact ? (
                    <span className="flex min-w-0 shrink-0 items-center gap-0.5 text-foreground">
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      {waitingIcon}
                    </span>
                  ) : (
                    <>
                      <span className="flex min-w-0 shrink-0 items-center gap-1 whitespace-nowrap font-medium text-foreground">
                        <span className="truncate font-data">{formatClock(p.start)}</span>
                        {p.job.weatherFlag ? (
                          <CloudRain className="size-3 shrink-0 text-status-warning-fg" aria-hidden />
                        ) : null}
                        {waitingIcon}
                      </span>
                      <span className="flex min-w-0 shrink-0 items-center gap-1 text-foreground">
                        {icon}
                        <span className="truncate">{title}</span>
                      </span>
                      {p.job.isBlock ? null : (
                        <span className="block shrink-0 truncate text-muted-foreground">
                          {JOB_STATUS_LABEL[p.job.status]}
                          {p.job.bay ? ` · ${s.bay(p.job.bay)}` : ""}
                          {p.job.customerName && p.job.serviceName ? ` · ${p.job.serviceName}` : ""}
                        </span>
                      )}
                    </>
                  )}
                </button>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
