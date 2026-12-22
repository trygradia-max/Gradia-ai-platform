// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { CalendarWeekView } from "@/components/gradia/calendar-week"
import type { CalendarJob, CalendarWeek } from "@/lib/data/calendar"
import { weekOfKey } from "@/lib/shop-day"
import { DEFAULT_WORKING_HOURS } from "@/lib/working-hours"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("@/app/actions/jobs", () => ({ blockTime: vi.fn(), rescheduleJob: vi.fn(), setJobStatus: vi.fn() }))
vi.mock("@/components/gradia/job-card-sheet", () => ({
  JobCardSheet: ({ job }: { job: CalendarJob | null }) => job ? <div role="dialog">{job.customerName}</div> : null,
}))

afterEach(cleanup)

function week(day: string, customerName: string, missing = false): CalendarWeek {
  const zone = "America/Los_Angeles"
  const days = weekOfKey(day, zone)
  return {
    weekKey: days[0].key, weekStartIso: days[0].start.toISOString(), zone, zoneLabel: "Pacific",
    zoneConfirmed: true, zoneFallback: false, todayKey: day, workingHours: DEFAULT_WORKING_HOURS,
    days: days.map((d) => ({ key: d.key, startIso: d.start.toISOString(), endIso: d.end.toISOString() })),
    jobs: [{
      id: customerName, customerName, scheduledAt: `${day}T18:00:00.000Z`, durationMinutes: 90, status: "booked",
      paymentStatus: "unpaid", serviceName: "Full detail", customerId: null, customerPhone: null, vehicle: null,
      locationType: "shop", address: null, travelFeeCents: null, accessNotes: null, weatherFlag: false, bay: null,
      keyTag: null, internalNote: null, isBlock: false, confirmed: false, calendarLinkMissing: missing,
    }],
  }
}

describe("the calendar follows the latest server week", () => {
  it("shows new jobs on a refresh and clears stale jobs when switching weeks", () => {
    const { rerender } = render(<CalendarWeekView initial={week("2026-12-21", "Dana")} />)
    rerender(<CalendarWeekView initial={week("2026-12-21", "Morgan")} />)
    expect(screen.queryAllByText("Dana")).toHaveLength(0)
    expect(screen.getAllByText("Morgan")).toHaveLength(2)
    rerender(<CalendarWeekView initial={week("2026-12-28", "Alex")} />)
    expect(screen.queryAllByText("Morgan")).toHaveLength(0)
    expect(screen.getAllByText("Alex")).toHaveLength(2)
  })

  it("opens the right unlinked job at shop time and removes its warning after the link is saved", () => {
    const initial = week("2026-12-21", "Dana", true)
    const { rerender } = render(<CalendarWeekView initial={initial} />)
    const warning = screen.getByRole("region", { name: "Check Google Calendar" })
    fireEvent.click(within(warning).getByRole("button", { name: /Dana.*Mon, Dec 21.*10:00 AM/ }))
    expect(screen.getByRole("dialog").textContent).toBe("Dana")
    rerender(<CalendarWeekView initial={week("2026-12-21", "Dana")} />)
    expect(screen.queryByRole("region", { name: "Check Google Calendar" })).toBeNull()
    expect(screen.getByRole("dialog").textContent).toBe("Dana")
    rerender(<CalendarWeekView initial={week("2026-12-28", "Alex")} />)
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("keeps finished work out of the calendar checklist", () => {
    const initial = week("2026-12-21", "Dana", true)
    initial.jobs[0].status = "completed"
    render(<CalendarWeekView initial={initial} />)
    expect(screen.queryByRole("region", { name: "Check Google Calendar" })).toBeNull()
  })
})
