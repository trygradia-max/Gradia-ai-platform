"use client"

import Link from "next/link"
import { ChevronLeft, ChevronRight, ListFilter, Plus } from "lucide-react"

import { Button, buttonVariants } from "@/components/ui/button"
import {
  calendarHref,
  localDateFromKey,
  shiftAnchor,
  type CalendarView,
  type DayKey,
} from "@/lib/calendar-view"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

/**
 * Calendar toolbar: Today / previous / next, the range on screen, Day–Week,
 * the status display toggle, and Block time (the screen's one primary
 * action). Navigation is plain links, so every range has a URL.
 *
 * Changing dates remounts the page, which would drop keyboard focus on
 * <body>. The pressed control is remembered here and refocused once the new
 * range renders; its description is the range heading, so a screen reader
 * announces the new dates.
 */

export const RANGE_LABEL_ID = "calendar-range-label"

let pendingNavFocus: string | null = null

export function rememberNavFocus(id: string) {
  pendingNavFocus = id
}

/** Returns (and clears) the control to refocus after navigation. */
export function takeNavFocus(): string | null {
  const id = pendingNavFocus
  pendingNavFocus = null
  return id
}

export function formatRangeLabel(view: CalendarView, days: DayKey[]): string {
  const first = localDateFromKey(days[0])
  if (view === "day") {
    return first.toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    })
  }
  const last = localDateFromKey(days[days.length - 1])
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).formatRange(first, last)
}

/** 44px touch targets on small screens, compact on wide ones. */
const TARGET = "min-h-11 lg:min-h-8"

export function CalendarToolbar({
  view,
  anchor,
  days,
  todayKey,
  statusPanelOpen,
  hiddenStatusCount,
  onToggleStatusPanel,
  onBlockTime,
}: {
  view: CalendarView
  anchor: DayKey
  days: DayKey[]
  todayKey: DayKey
  statusPanelOpen: boolean
  hiddenStatusCount: number
  onToggleStatusPanel: () => void
  onBlockTime: () => void
}) {
  const s = STRINGS.pages.calendar
  const navLink = (id: string) => ({
    "data-calendar-nav": id,
    onClick: () => rememberNavFocus(id),
  })

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <nav aria-label={s.datesNav} className="flex items-center gap-1">
        <Link
          href={calendarHref(view, todayKey)}
          aria-describedby={RANGE_LABEL_ID}
          className={cn(buttonVariants({ variant: "outline" }), TARGET, "px-3")}
          {...navLink("today")}
        >
          {s.today}
        </Link>
        <Link
          href={calendarHref(view, shiftAnchor(view, anchor, -1))}
          aria-label={s.previous[view]}
          aria-describedby={RANGE_LABEL_ID}
          className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "size-11 lg:size-8")}
          {...navLink("previous")}
        >
          <ChevronLeft className="size-4" aria-hidden />
        </Link>
        <Link
          href={calendarHref(view, shiftAnchor(view, anchor, 1))}
          aria-label={s.next[view]}
          aria-describedby={RANGE_LABEL_ID}
          className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "size-11 lg:size-8")}
          {...navLink("next")}
        >
          <ChevronRight className="size-4" aria-hidden />
        </Link>
      </nav>

      <h2 id={RANGE_LABEL_ID} className="min-w-0 text-sm font-medium text-foreground">
        {formatRangeLabel(view, days)}
      </h2>

      <div className="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
        <nav
          aria-label={s.viewNav}
          className="inline-flex items-center rounded-sm border border-input p-0.5"
        >
          {(["day", "week"] as const).map((v) => (
            <Link
              key={v}
              href={calendarHref(v, anchor)}
              aria-current={v === view ? "page" : undefined}
              className={cn(
                "inline-flex items-center rounded-[4px] px-3 text-sm transition-colors",
                "min-h-10 lg:min-h-7",
                v === view
                  ? "bg-muted font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
              {...navLink(`view-${v}`)}
            >
              {s.views[v]}
            </Link>
          ))}
        </nav>
        <Button
          type="button"
          variant="outline"
          aria-expanded={statusPanelOpen}
          aria-controls="calendar-status-panel"
          onClick={onToggleStatusPanel}
          className={cn(TARGET, "gap-1.5")}
        >
          <ListFilter className="size-4" aria-hidden />
          {s.statusToggle}
          {hiddenStatusCount > 0 ? (
            <span className="text-xs text-muted-foreground">
              · {s.statusHidden(hiddenStatusCount)}
            </span>
          ) : null}
        </Button>
        <Button type="button" onClick={onBlockTime} className={cn(TARGET, "gap-1.5")}>
          <Plus className="size-4" aria-hidden />
          {s.blockTime}
        </Button>
      </div>
    </div>
  )
}
