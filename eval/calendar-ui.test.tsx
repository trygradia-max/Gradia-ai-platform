// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createElement, type AnchorHTMLAttributes, type MouseEvent } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * Calendar schedule slice (2026-11-28): Jobber/Housecall Pro-style
 * navigation and time grid, accessible job blocks, a keyboard/touch Move,
 * and Gradia's difference — every customer-facing consequence is named
 * before the owner acts and waits in Approvals.
 */

const nav = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
}))
const actions = vi.hoisted(() => ({
  rescheduleJob: vi.fn(),
  blockTime: vi.fn(),
  setJobStatus: vi.fn(),
  setJobPaymentStatus: vi.fn(),
  updateJobLogistics: vi.fn(),
  uploadJobPhoto: vi.fn(),
  getJobPhotoUrls: vi.fn(),
}))
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => nav, usePathname: () => "/calendar" }))
vi.mock("@/app/actions/jobs", () => actions)
vi.mock("sonner", () => ({ toast: toasts }))
// Next's Link brings its own client router; an anchor keeps what matters here
// (href, attributes, the caller's onClick) and jsdom never navigates.
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    onClick,
    ...rest
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
    createElement(
      "a",
      {
        ...rest,
        href,
        onClick: (e: MouseEvent<HTMLAnchorElement>) => {
          onClick?.(e)
          e.preventDefault()
        },
      },
      children
    ),
}))

import { CalendarWeekView } from "@/components/gradia/calendar-week"
import { localInstant, rangeDays } from "@/lib/calendar-view"
import type { CalendarApprovals, CalendarJob, CalendarRange } from "@/lib/data/calendar"
import { DEFAULT_WORKING_HOURS } from "@/lib/working-hours"

const at = (day: string, hour: number, minute = 0) =>
  localInstant(day, hour * 60 + minute).toISOString()

function job(over: Partial<CalendarJob> & { id: string; scheduledAt: string }): CalendarJob {
  return {
    durationMinutes: 60,
    status: "booked",
    paymentStatus: "unpaid",
    serviceName: null,
    customerId: null,
    customerName: null,
    customerPhone: null,
    vehicle: null,
    locationType: "shop",
    address: null,
    travelFeeCents: null,
    accessNotes: null,
    weatherFlag: false,
    bay: null,
    keyTag: null,
    internalNote: null,
    isBlock: false,
    confirmed: false,
    ...over,
  }
}

const JORDAN = job({
  id: "j1",
  scheduledAt: at("2026-11-26", 9),
  durationMinutes: 120,
  status: "confirmed",
  customerName: "Jordan Lee",
  customerPhone: "+15555550100",
  serviceName: "Ceramic coating",
  bay: "2",
})
const SAM = job({
  id: "j2",
  scheduledAt: at("2026-11-26", 9, 30),
  durationMinutes: 90,
  status: "in_progress",
  customerName: "Sam Ortiz",
  serviceName: "Interior detail",
})
const AVERY = job({ id: "j3", scheduledAt: at("2026-11-28", 6, 30), customerName: "Avery Park" })
const LUNCH = job({
  id: "b1",
  scheduledAt: at("2026-11-27", 12),
  isBlock: true,
  serviceName: "Lunch",
  internalNote: "[block-time]",
})
const CASEY = job({ id: "j5", scheduledAt: at("2026-11-29", 10), status: "on_hold", customerName: "Casey Wu" })
const OUTSIDE = job({ id: "j6", scheduledAt: at("2026-11-30", 9), customerName: "Outside Range" })

function approvals(over: Partial<Extract<CalendarApprovals, { status: "ok" }>> = {}): CalendarApprovals {
  return {
    status: "ok",
    byJob: {
      j1: [
        { id: "pa-1", kind: "text", purpose: "heads_up", customerName: "Jordan Lee", startIso: null, serviceName: null },
      ],
    },
    proposedBookings: [
      {
        id: "pa-2",
        kind: "booking",
        purpose: null,
        customerName: "Riley Chen",
        startIso: at("2026-11-27", 14),
        serviceName: "Paint correction",
      },
    ],
    partial: false,
    ...over,
  }
}

function range(over: Partial<CalendarRange> = {}): CalendarRange {
  const view = over.view ?? "week"
  const anchor = over.anchor ?? "2026-11-28"
  return {
    view,
    anchor,
    explicit: true,
    days: rangeDays(view, anchor),
    jobs: [JORDAN, SAM, AVERY, LUNCH, CASEY, OUTSIDE],
    jobsTruncated: false,
    workingHours: DEFAULT_WORKING_HOURS,
    approvals: approvals(),
    ...over,
  }
}

const mount = (r: CalendarRange = range()) => render(createElement(CalendarWeekView, { initial: r }))
const grid = () => within(document.querySelector('[data-calendar-layout="grid"]') as HTMLElement)
const agenda = () => within(document.querySelector('[data-calendar-layout="agenda"]') as HTMLElement)
const dialog = () => within(screen.getByRole("dialog"))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(localInstant("2026-11-28", 12 * 60))
  for (const fn of [...Object.values(nav), ...Object.values(actions), ...Object.values(toasts)]) fn.mockReset()
  actions.getJobPhotoUrls.mockResolvedValue({ before: [], after: [] })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe("navigation", () => {
  it("offers Today and previous/next week as links described by the range on screen", () => {
    mount()
    const heading = screen.getByRole("heading", { level: 2 })
    expect(heading.textContent).toMatch(/Nov 23\s*–\s*29, 2026/)
    expect(screen.getByRole("link", { name: "Today" }).getAttribute("href")).toBe("/calendar?view=week&date=2026-11-28")
    expect(screen.getByRole("link", { name: "Previous week" }).getAttribute("href")).toBe("/calendar?view=week&date=2026-11-21")
    expect(screen.getByRole("link", { name: "Next week" }).getAttribute("href")).toBe("/calendar?view=week&date=2026-12-05")
    for (const name of ["Today", "Previous week", "Next week"]) {
      expect(screen.getByRole("link", { name }).getAttribute("aria-describedby")).toBe(heading.id)
    }
    const views = within(screen.getByRole("navigation", { name: "Calendar view" }))
    expect(views.getByRole("link", { name: "Week" }).getAttribute("aria-current")).toBe("page")
    expect(views.getByRole("link", { name: "Day" }).getAttribute("href")).toBe("/calendar?view=day&date=2026-11-28")
  })

  it("moves one day at a time in the day view", () => {
    mount(range({ view: "day", anchor: "2026-11-26" }))
    expect(screen.getByRole("heading", { level: 2 }).textContent).toMatch(/Thursday, November 26, 2026/)
    expect(screen.getByRole("link", { name: "Previous day" }).getAttribute("href")).toBe("/calendar?view=day&date=2026-11-25")
    expect(screen.getByRole("link", { name: "Next day" }).getAttribute("href")).toBe("/calendar?view=day&date=2026-11-27")
    const views = within(screen.getByRole("navigation", { name: "Calendar view" }))
    expect(views.getByRole("link", { name: "Day" }).getAttribute("aria-current")).toBe("page")
    expect(grid().getByRole("button", { name: /Jordan Lee/ })).toBeTruthy()
    expect(grid().queryByRole("button", { name: /Avery Park/ })).toBeNull()
  })

  it("puts keyboard focus back on the pressed date control once the new range renders", async () => {
    const first = mount()
    fireEvent.click(screen.getByRole("link", { name: "Next week" }))
    first.unmount()
    mount(range({ anchor: "2026-12-05", days: rangeDays("week", "2026-12-05"), jobs: [] }))
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("link", { name: "Next week" }))
    )
  })

  it("follows the browser's today when the URL named no day, and leaves named days alone", async () => {
    mount(range({ explicit: false, anchor: "2026-11-16", days: rangeDays("week", "2026-11-16") }))
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/calendar?view=week&date=2026-11-28"))
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull()
    cleanup()
    nav.replace.mockReset()
    mount(range({ explicit: false }))
    mount(range({ anchor: "2026-11-16", days: rangeDays("week", "2026-11-16") }))
    expect(nav.replace).not.toHaveBeenCalled()
  })

  it("server HTML is a skeleton, never times formatted in the server's zone", () => {
    const html = renderToStaticMarkup(createElement(CalendarWeekView, { initial: range() }))
    expect(html).toContain('aria-busy="true"')
    expect(html).not.toMatch(/Jordan Lee|\d:\d\d/)
  })
})

describe("week grid", () => {
  it("puts overlapping jobs side by side and names every block's status in words", () => {
    mount()
    const jordan = grid().getByRole("button", {
      name: /^9:00\sAM to 11:00\sAM, Jordan Lee, Ceramic coating, Confirmed, Bay 2, 1 waiting on you$/,
    })
    const sam = grid().getByRole("button", { name: /Sam Ortiz, Interior detail, In progress$/ })
    expect(jordan.style.width).toBe("calc(50% - 4px)")
    expect(sam.style.width).toBe("calc(50% - 4px)")
    expect(jordan.style.left).not.toBe(sam.style.left)
    expect(within(jordan).getByText(/Confirmed/)).toBeTruthy()
    for (const svg of jordan.querySelectorAll("svg")) expect(svg.getAttribute("aria-hidden")).toBe("true")
  })

  it("draws an early job at its real time and shows the whole week, Sunday included", () => {
    mount()
    expect(grid().getByText(/^6\sAM$/)).toBeTruthy()
    const avery = grid().getByRole("button", { name: /Avery Park/ })
    expect(Number.parseFloat(avery.style.top)).toBeCloseTo(33, 5)
    expect(grid().getByRole("button", { name: /Casey Wu, On hold$/ })).toBeTruthy()
    expect(grid().queryByRole("button", { name: /Outside Range/ })).toBeNull()
    expect(grid().getByRole("button", { name: /Lunch/ }).getAttribute("draggable")).toBe("false")
    expect(grid().getByRole("button", { name: /Jordan Lee/ }).getAttribute("draggable")).toBe("true")
  })

  // jsdom reports spans as non-inline, so its accessible-name computation puts a
  // space before an inline sr-only span; browsers don't. Matchers allow either.
  it("links each day header to its day view and marks today", () => {
    mount()
    const thursday = grid().getByRole("link", { name: /^Thu 26\s?, open in day view$/ })
    expect(thursday.getAttribute("href")).toBe("/calendar?view=day&date=2026-11-26")
    const today = grid().getByRole("link", { name: /^Sat 28\s?, open in day view$/ })
    expect(today.closest('[aria-current="date"]')).not.toBeNull()
    expect(thursday.closest('[aria-current="date"]')).toBeNull()
  })

  it("shows booked hours against working hours, in words, and warns past them", () => {
    const long = job({ id: "long", scheduledAt: at("2026-11-27", 8), durationMinutes: 9 * 60, customerName: "Morgan" })
    mount(range({
      jobs: [JORDAN, SAM, LUNCH, long, CASEY],
      workingHours: { ...DEFAULT_WORKING_HOURS, sun: null, sat: null },
    }))
    expect(grid().getByText("3.5h of 8h")).toBeTruthy()
    expect(grid().getByText("Over by 2h")).toBeTruthy()
    expect(grid().getByText("Booked on a closed day")).toBeTruthy()
    expect(grid().getByText("Closed")).toBeTruthy()
  })

  it("moves a dragged job through the existing reschedule action", async () => {
    actions.rescheduleJob.mockResolvedValue({ ok: true, notificationStaged: false })
    mount()
    const column = grid().getByRole("group", { name: "Friday, November 27" })
    column.getBoundingClientRect = () => ({ top: 100, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) })
    const drop = (clientY: number | undefined) => {
      const event = createEvent.drop(column, { dataTransfer: { getData: () => "j1" } })
      if (clientY !== undefined) Object.defineProperty(event, "clientY", { value: clientY })
      fireEvent(column, event)
    }
    // A drop with no pointer position names no time and changes nothing.
    drop(undefined)
    expect(actions.rescheduleJob).not.toHaveBeenCalled()
    // The grid starts at 6 AM here; 4h down (264px at 1.1px/min) is 10 AM.
    drop(100 + 240 * 1.1)
    await waitFor(() => expect(actions.rescheduleJob).toHaveBeenCalledWith("j1", at("2026-11-27", 10)))
    expect(toasts.success).toHaveBeenCalledWith("Moved. No heads-up text was prepared, so nothing was sent.")
  })
})

describe("approval-first visibility", () => {
  it("lists proposed bookings for these days and says they aren't booked until approved", () => {
    mount()
    const strip = within(screen.getByRole("region", { name: "Waiting on you" }))
    expect(strip.getByText("1 job on these days has something waiting on you in Approvals.")).toBeTruthy()
    expect(strip.getByText(/1 proposed booking falls on these days\. It is not on the calendar until you approve it\./)).toBeTruthy()
    expect(strip.getByRole("listitem").textContent).toMatch(/Riley Chen · Paint correction/)
    const review = strip.getByRole("link", { name: /^Review in Approvals\s?: Proposed booking, Riley Chen/ })
    expect(review.getAttribute("href")).toBe("/approvals/pa-2")
    expect(strip.getByRole("link", { name: "Open Approvals" }).getAttribute("href")).toBe("/approvals")
    // A proposal is not a job: it never appears as a block on the grid.
    expect(grid().queryByRole("button", { name: /Riley Chen/ })).toBeNull()
  })

  it("stays quiet when nothing is waiting", () => {
    mount(range({ approvals: approvals({ byJob: {}, proposedBookings: [] }) }))
    expect(screen.queryByRole("region", { name: "Waiting on you" })).toBeNull()
  })

  it("reports an unreadable approvals check instead of implying nothing is waiting", async () => {
    mount(range({ approvals: { status: "unavailable" } }))
    const strip = within(screen.getByRole("region", { name: "Waiting on you" }))
    expect(strip.getByText(/Approvals couldn't be checked for these days/)).toBeTruthy()
    await userEvent.setup().click(grid().getByRole("button", { name: /Jordan Lee/ }))
    expect(dialog().getByText(/Approvals couldn't be checked for this job/)).toBeTruthy()
  })

  it("the job card lists what is waiting with links to each approval, and offers no way to approve or send", async () => {
    mount()
    await userEvent.setup().click(grid().getByRole("button", { name: /Jordan Lee/ }))
    const card = dialog()
    const waiting = within(card.getByRole("region", { name: "Waiting on you" }))
    expect(waiting.getByText("Text to Jordan Lee")).toBeTruthy()
    expect(waiting.getByText(/Heads-up about a new time/)).toBeTruthy()
    expect(waiting.getByRole("link", { name: /^Review in Approvals\s?: Text to Jordan Lee$/ }).getAttribute("href")).toBe("/approvals/pa-1")
    expect(waiting.getByText(/Nothing goes to the customer and nothing changes on the calendar until you approve it in Approvals\./)).toBeTruthy()
    expect(card.queryByRole("button", { name: /approve|send/i })).toBeNull()
  })
})

describe("Move from the job card (keyboard and touch alternative to dragging)", () => {
  it("names the consequence first, then reschedules through the existing action", async () => {
    actions.rescheduleJob.mockResolvedValue({ ok: true, notificationStaged: true })
    const user = userEvent.setup()
    mount()
    await user.click(grid().getByRole("button", { name: /Jordan Lee/ }))
    await user.click(dialog().getByRole("button", { name: "Move this job" }))
    const date = dialog().getByLabelText("Date") as HTMLInputElement
    await waitFor(() => expect(document.activeElement).toBe(date))
    fireEvent.change(date, { target: { value: "2026-12-01" } })
    fireEvent.change(dialog().getByLabelText("Start time"), { target: { value: "10:00" } })
    const consequence = "Gradia will stage a heads-up text to Jordan Lee in Approvals. Nothing is sent until you approve it."
    expect(dialog().getByText(consequence)).toBeTruthy()
    const submit = dialog().getByRole("button", { name: "Move job" })
    expect(submit.getAttribute("aria-describedby")).toBe(dialog().getByText(consequence).id)
    await user.click(submit)
    await waitFor(() => expect(actions.rescheduleJob).toHaveBeenCalledWith("j1", at("2026-12-01", 10)))
    expect(actions.rescheduleJob.mock.calls[0]).toHaveLength(2)
    expect(toasts.success).toHaveBeenCalledWith("Moved. A heads-up text is waiting in Approvals.")
    expect(nav.refresh).toHaveBeenCalled()
  })

  it("says when no text will be prepared: no phone on file, or a time already past", async () => {
    const user = userEvent.setup()
    mount()
    await user.click(grid().getByRole("button", { name: /Sam Ortiz/ }))
    await user.click(dialog().getByRole("button", { name: "Move this job" }))
    expect(dialog().getByText("No heads-up text: there's no phone number on file for this customer.")).toBeTruthy()
    cleanup()
    mount()
    await user.click(grid().getByRole("button", { name: /Jordan Lee/ }))
    await user.click(dialog().getByRole("button", { name: "Move this job" }))
    fireEvent.change(dialog().getByLabelText("Date"), { target: { value: "2026-11-27" } })
    expect(dialog().getByText("No heads-up text for a time that has already passed.")).toBeTruthy()
  })

  it("refuses an unchanged time without calling the server", async () => {
    const user = userEvent.setup()
    mount()
    await user.click(grid().getByRole("button", { name: /Jordan Lee/ }))
    await user.click(dialog().getByRole("button", { name: "Move this job" }))
    await user.click(dialog().getByRole("button", { name: "Move job" }))
    expect(dialog().getByRole("alert").textContent).toBe("That's already this job's time.")
    expect(actions.rescheduleJob).not.toHaveBeenCalled()
  })

  it("a conflicting move asks for a recorded reason; cancel changes nothing", async () => {
    actions.rescheduleJob
      .mockResolvedValueOnce({
        ok: false,
        error: "That time conflicts with Ceramic coating",
        conflict: { labels: ["Ceramic coating at 9:00 AM"], keys: ["appointment:j9"], unverified: false },
      })
      .mockResolvedValueOnce({ ok: true, notificationStaged: true })
    const user = userEvent.setup()
    mount()
    await user.click(grid().getByRole("button", { name: /Sam Ortiz/ }))
    await user.click(dialog().getByRole("button", { name: "Move this job" }))
    fireEvent.change(dialog().getByLabelText("Date"), { target: { value: "2026-12-01" } })
    await user.click(dialog().getByRole("button", { name: "Move job" }))
    const warning = await screen.findByRole("dialog", { name: /Schedule conflict/ })
    expect(within(warning).getByText("Ceramic coating at 9:00 AM")).toBeTruthy()
    const anyway = within(warning).getByRole("button", { name: "Move it anyway" })
    expect(anyway.hasAttribute("disabled")).toBe(true)
    await user.type(within(warning).getByLabelText(/Reason/), "Customer asked for it")
    await user.click(within(warning).getByRole("button", { name: "Move it anyway" }))
    await waitFor(() =>
      expect(actions.rescheduleJob).toHaveBeenLastCalledWith("j2", at("2026-12-01", 9, 30), {
        overrideReason: "Customer asked for it",
      })
    )
    expect(toasts.success).toHaveBeenCalledWith("Moved, and the override is recorded. A heads-up text is waiting in Approvals.")
  })

  it("a failed availability check is refused with its explanation, never offered as an override", async () => {
    actions.rescheduleJob.mockResolvedValue({
      ok: false,
      error: "Couldn't verify the schedule — nothing was changed.",
      conflict: { labels: [], keys: [], unverified: true },
    })
    const user = userEvent.setup()
    mount()
    await user.click(grid().getByRole("button", { name: /Sam Ortiz/ }))
    await user.click(dialog().getByRole("button", { name: "Move this job" }))
    fireEvent.change(dialog().getByLabelText("Date"), { target: { value: "2026-12-01" } })
    await user.click(dialog().getByRole("button", { name: "Move job" }))
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Couldn't verify the schedule — nothing was changed."))
    expect(screen.queryByRole("dialog", { name: /Schedule conflict/ })).toBeNull()
  })
})

describe("status display filter", () => {
  it("hides statuses on this screen only and says how many jobs are shown", async () => {
    const user = userEvent.setup()
    mount()
    const toggle = screen.getByRole("button", { name: /Statuses/ })
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    await user.click(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    const panel = within(screen.getByRole("group", { name: /Show these statuses/ }))
    await user.click(panel.getByRole("checkbox", { name: /^Confirmed\s?, 1 job$/ }))
    expect(grid().queryByRole("button", { name: /Jordan Lee/ })).toBeNull()
    expect(grid().getByRole("button", { name: /Lunch/ })).toBeTruthy()
    expect(screen.getAllByText("Showing 3 of 4 jobs.").length).toBeGreaterThan(0)
    expect(screen.getByRole("status").textContent).toBe("Showing 3 of 4 jobs.")
    await user.click(screen.getByRole("button", { name: "Show all" }))
    expect(grid().getByRole("button", { name: /Jordan Lee/ })).toBeTruthy()
  })
})

describe("written states and the phone layout", () => {
  it("an empty week and an empty day are written, not blank", () => {
    mount(range({ jobs: [] }))
    expect(screen.getByText("Nothing on the books this week.")).toBeTruthy()
    expect(screen.getByText(/Approved bookings land here on their own/)).toBeTruthy()
    cleanup()
    mount(range({ view: "day", anchor: "2026-11-25", days: ["2026-11-25"], jobs: [] }))
    expect(screen.getByText("Nothing on the books this day.")).toBeTruthy()
  })

  it("the phone list shows each day in time order, today even when empty, with verb buttons", () => {
    mount(range({ jobs: [SAM, JORDAN, CASEY] }))
    const list = agenda()
    const headings = list.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)
    expect(headings).toEqual(["Thursday, Nov 26", "Saturday, Nov 28", "Sunday, Nov 29"])
    expect(list.getByText("Nothing booked.")).toBeTruthy()
    const thursday = within(list.getByRole("region", { name: "Thursday, Nov 26" }))
    const rows = thursday.getAllByRole("button", { name: /to/ }).map((b) => b.getAttribute("aria-label"))
    expect(rows[0]).toMatch(/Jordan Lee/)
    expect(rows[1]).toMatch(/Sam Ortiz/)
    expect(thursday.getByRole("button", { name: "Check in" })).toBeTruthy()
  })

  it("shows fresh server data after a refresh instead of keeping stale local state", () => {
    const view = mount(range({ jobs: [JORDAN] }))
    expect(grid().queryByRole("button", { name: /Lunch/ })).toBeNull()
    view.rerender(createElement(CalendarWeekView, { initial: range({ jobs: [JORDAN, LUNCH] }) }))
    expect(grid().getByRole("button", { name: /Lunch/ })).toBeTruthy()
  })
})
