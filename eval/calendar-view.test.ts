import { describe, expect, it } from "vitest"

import {
  addDays,
  calendarHref,
  gridHourRange,
  layoutLanes,
  localDayKey,
  localInstant,
  localMinutesOfDay,
  parseDayKey,
  parseTimeInput,
  queryWindowFor,
  rangeDays,
  resolveCalendarParams,
  shiftAnchor,
  startOfWeekKey,
  timeInputValue,
  weekdayIndex,
} from "@/lib/calendar-view"

/**
 * Calendar view math (schedule slice, 2026-11-28). The URL carries local
 * days, the server query window covers them in every UTC offset, and the
 * grid lays out overlapping jobs side by side.
 */

describe("local day keys", () => {
  it("accepts only real calendar days between 2000 and 2100", () => {
    expect(parseDayKey("2026-11-28")).toBe("2026-11-28")
    expect(parseDayKey("2028-02-29")).toBe("2028-02-29")
    for (const bad of [
      "2026-02-29",
      "2026-13-01",
      "2026-11-31",
      "26-11-28",
      "2026-11-28T00:00",
      " 2026-11-28",
      "1999-12-31",
      "2101-01-01",
      "",
      null,
      20261128,
      ["2026-11-28"],
    ]) {
      expect(parseDayKey(bad)).toBeNull()
    }
  })

  it("does calendar arithmetic across month, year and daylight-saving boundaries", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01")
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01")
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09")
    expect(addDays("2026-11-01", -1)).toBe("2026-10-31")
  })

  it("starts weeks on Monday and lists the days a view shows", () => {
    expect(weekdayIndex("2026-11-23")).toBe(0)
    expect(weekdayIndex("2026-11-29")).toBe(6)
    expect(startOfWeekKey("2026-11-29")).toBe("2026-11-23")
    expect(startOfWeekKey("2026-11-23")).toBe("2026-11-23")
    expect(rangeDays("week", "2026-11-28")).toEqual([
      "2026-11-23",
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
    ])
    expect(rangeDays("day", "2026-11-28")).toEqual(["2026-11-28"])
  })
})

describe("URL state", () => {
  it("reads view and date, keeps legacy ?week= links, and marks a fallback as not explicit", () => {
    expect(resolveCalendarParams({ view: "day", date: "2026-11-28" }, "2026-01-01")).toEqual({
      view: "day",
      anchor: "2026-11-28",
      explicit: true,
    })
    expect(resolveCalendarParams({ week: "2026-11-23" }, "2026-01-01")).toEqual({
      view: "week",
      anchor: "2026-11-23",
      explicit: true,
    })
    expect(
      resolveCalendarParams({ date: "2026-11-28", week: "2026-01-05" }, "2026-01-01").anchor
    ).toBe("2026-11-28")
    expect(resolveCalendarParams({ view: "month", date: "soon" }, "2026-01-01")).toEqual({
      view: "week",
      anchor: "2026-01-01",
      explicit: false,
    })
    expect(
      resolveCalendarParams({ view: ["day", "week"], date: ["2026-11-28", "2026-12-01"] }, "2026-01-01")
    ).toEqual({ view: "day", anchor: "2026-11-28", explicit: true })
    expect(resolveCalendarParams({}, "2026-01-01").explicit).toBe(false)
  })

  it("moves a week by 7 days and a day by 1, keeping the weekday, and links name the view", () => {
    expect(shiftAnchor("week", "2026-11-28", 1)).toBe("2026-12-05")
    expect(shiftAnchor("week", "2026-11-28", -1)).toBe("2026-11-21")
    expect(shiftAnchor("day", "2026-11-30", -1)).toBe("2026-11-29")
    expect(shiftAnchor("day", "2026-12-31", 1)).toBe("2027-01-01")
    expect(calendarHref("day", "2026-11-28")).toBe("/calendar?view=day&date=2026-11-28")
    expect(calendarHref("week", "2026-11-28")).toBe("/calendar?view=week&date=2026-11-28")
  })
})

describe("server query window", () => {
  it("contains every instant of the local days in every UTC offset from −12h to +14h", () => {
    const { fromIso, toIso } = queryWindowFor(rangeDays("week", "2026-11-28"))
    const from = Date.parse(fromIso)
    const to = Date.parse(toIso)
    for (let offsetHours = -12; offsetHours <= 14; offsetHours += 0.25) {
      const offset = offsetHours * 3_600_000
      const localMondayMidnight = Date.parse("2026-11-23T00:00:00Z") - offset
      const nextLocalMondayMidnight = Date.parse("2026-11-30T00:00:00Z") - offset
      expect(localMondayMidnight).toBeGreaterThanOrEqual(from)
      expect(nextLocalMondayMidnight).toBeLessThanOrEqual(to)
    }
  })

  it("keeps a Pacific Sunday-morning job inside its own week (the server-zone regression)", () => {
    // Sunday Nov 29, 10:00 in Los Angeles is 18:00 UTC: the old UTC-cut window
    // put it in neither the week the grid drew nor the next one.
    const { fromIso, toIso } = queryWindowFor(rangeDays("week", "2026-11-23"))
    const sundayMorning = Date.parse("2026-11-29T18:00:00Z")
    expect(sundayMorning).toBeGreaterThanOrEqual(Date.parse(fromIso))
    expect(sundayMorning).toBeLessThan(Date.parse(toIso))
  })

  it("covers one day for the day view", () => {
    expect(queryWindowFor(["2026-11-28"])).toEqual({
      fromIso: "2026-11-27T10:00:00.000Z",
      toIso: "2026-11-29T12:00:00.000Z",
    })
  })
})

describe("browser-local helpers", () => {
  it("round-trips a local day and minute through an instant", () => {
    for (const key of ["2026-01-15", "2026-07-04", "2026-11-28"]) {
      for (const minutes of [0, 9 * 60, 17 * 60 + 30, 23 * 60 + 45]) {
        const instant = localInstant(key, minutes)
        expect(localDayKey(instant)).toBe(key)
        expect(localMinutesOfDay(instant)).toBe(minutes)
      }
    }
  })

  it("formats and parses time inputs strictly", () => {
    expect(timeInputValue(9 * 60 + 5)).toBe("09:05")
    expect(timeInputValue(23 * 60 + 59)).toBe("23:59")
    expect(parseTimeInput("09:05")).toBe(545)
    for (const bad of ["24:00", "9:05", "09:60", "", "noon"]) expect(parseTimeInput(bad)).toBeNull()
  })
})

describe("overlap lanes", () => {
  it("gives jobs that only touch the full width", () => {
    const lanes = layoutLanes([
      { id: "a", start: 540, end: 600 },
      { id: "b", start: 600, end: 660 },
    ])
    expect(lanes.get("a")).toEqual({ lane: 0, lanes: 1 })
    expect(lanes.get("b")).toEqual({ lane: 0, lanes: 1 })
  })

  it("puts concurrent jobs side by side, each in its own lane", () => {
    const lanes = layoutLanes([
      { id: "a", start: 540, end: 660 },
      { id: "b", start: 540, end: 660 },
      { id: "c", start: 570, end: 630 },
    ])
    expect(new Set([...lanes.values()].map((p) => p.lane))).toEqual(new Set([0, 1, 2]))
    for (const p of lanes.values()) expect(p.lanes).toBe(3)
  })

  it("shares a lane count across a chain of overlaps, reuses freed lanes, and starts fresh after a gap", () => {
    const lanes = layoutLanes([
      { id: "a", start: 540, end: 600 },
      { id: "b", start: 570, end: 660 },
      { id: "c", start: 610, end: 700 },
      { id: "d", start: 800, end: 860 },
    ])
    expect(lanes.get("a")).toEqual({ lane: 0, lanes: 2 })
    expect(lanes.get("b")).toEqual({ lane: 1, lanes: 2 })
    expect(lanes.get("c")).toEqual({ lane: 0, lanes: 2 })
    expect(lanes.get("d")).toEqual({ lane: 0, lanes: 1 })
  })
})

describe("grid hours", () => {
  it("draws 7 AM to 7 PM by default", () => {
    expect(gridHourRange([], [])).toEqual({ startHour: 7, endHour: 19 })
  })

  it("widens to an early job and a late close so nothing is drawn at a false time", () => {
    expect(
      gridHourRange([{ start: 6 * 60 + 30, end: 8 * 60 }], [{ open: 9 * 60, close: 21 * 60 + 15 }])
    ).toEqual({ startHour: 6, endHour: 22 })
  })

  it("stops at midnight", () => {
    expect(gridHourRange([{ start: 23 * 60, end: 24 * 60 }], [])).toEqual({
      startHour: 7,
      endHour: 24,
    })
  })
})
