import { describe, expect, it } from "vitest"

import {
  dayOfKey,
  formatDateKey,
  formatDateTime,
  formatTime,
  fromZonedInputValue,
  minutesIntoDay,
  parseDateKey,
  shopDate,
  toZonedInputValue,
  weekOfKey,
  zonedTimeToInstant,
} from "@/lib/shop-day"
import {
  COMMON_TIME_ZONES,
  isAcceptedTimeZone,
  readShopTimeZone,
  timeZoneLabel,
} from "@/lib/shop-time-zone"

const LA = "America/Los_Angeles"
const NY = "America/New_York"
const HOUR = 3_600_000
const iso = (d: Date) => d.toISOString()

describe("wall time in the shop's zone becomes one exact instant", () => {
  it("ordinary days, half-hour zones and the southern hemisphere", () => {
    expect(iso(zonedTimeToInstant(2026, 12, 2, 10 * 60, LA))).toBe("2026-12-02T18:00:00.000Z")
    expect(iso(zonedTimeToInstant(2026, 7, 2, 10 * 60, LA))).toBe("2026-07-02T17:00:00.000Z")
    expect(iso(zonedTimeToInstant(2026, 12, 2, 9 * 60, "Asia/Kolkata"))).toBe("2026-12-02T03:30:00.000Z")
    expect(iso(zonedTimeToInstant(2026, 1, 10, 9 * 60, "Australia/Sydney"))).toBe("2026-01-09T22:00:00.000Z")
    expect(iso(zonedTimeToInstant(2026, 12, 2, 0, "UTC"))).toBe("2026-12-02T00:00:00.000Z")
  })
  it("spring forward: a skipped time moves forward by the gap, never back a day", () => {
    // 2026-03-08 2:30 AM does not exist in Los Angeles; it becomes 3:30 AM PDT.
    const t = zonedTimeToInstant(2026, 3, 8, 2 * 60 + 30, LA)
    expect(iso(t)).toBe("2026-03-08T10:30:00.000Z")
    expect(formatTime(t, LA)).toBe("3:30 AM")
    // The hours either side of the gap stay exact.
    expect(iso(zonedTimeToInstant(2026, 3, 8, 60 + 59, LA))).toBe("2026-03-08T09:59:00.000Z")
    expect(iso(zonedTimeToInstant(2026, 3, 8, 3 * 60, LA))).toBe("2026-03-08T10:00:00.000Z")
  })
  it("fall back: the repeated hour resolves to its first occurrence", () => {
    const t = zonedTimeToInstant(2026, 11, 1, 60 + 30, LA)
    expect(iso(t)).toBe("2026-11-01T08:30:00.000Z") // 1:30 AM PDT, not 1:30 AM PST
    expect(iso(zonedTimeToInstant(2026, 11, 1, 3 * 60, LA))).toBe("2026-11-01T11:00:00.000Z")
  })
})

describe("days and weeks are shop-local, 23 or 25 hours on a DST change", () => {
  it("the spring-forward week has a 23-hour Sunday and contiguous days", () => {
    const week = weekOfKey("2026-03-08", LA)
    expect(week.map((d) => d.key)).toEqual(["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06", "2026-03-07", "2026-03-08"])
    for (let i = 1; i < 7; i++) expect(week[i].start.getTime()).toBe(week[i - 1].end.getTime())
    expect((week[6].end.getTime() - week[6].start.getTime()) / HOUR).toBe(23)
    expect((week[0].end.getTime() - week[0].start.getTime()) / HOUR).toBe(24)
  })
  it("the fall-back day is 25 hours and starts at local midnight", () => {
    const day = dayOfKey("2026-11-01", LA)
    expect(iso(day.start)).toBe("2026-11-01T07:00:00.000Z")
    expect((day.end.getTime() - day.start.getTime()) / HOUR).toBe(25)
  })
  it("weeks start on Monday for any day of that week, including Sunday", () => {
    expect(weekOfKey("2026-12-06", NY)[0].key).toBe("2026-11-30")
    expect(weekOfKey("2026-11-30", NY)[0].key).toBe("2026-11-30")
  })
  it("rejects dates that are not real calendar dates", () => {
    for (const bad of ["2026-02-30", "2026-13-01", "26-12-01", "2026-12-1", "", null, undefined, "2026-12-01T00:00"]) {
      expect(parseDateKey(bad as string)).toBeNull()
    }
    expect(parseDateKey("2028-02-29")).toEqual({ year: 2028, month: 2, day: 29 })
  })
  it("formats a calendar date without any zone shifting it", () => {
    expect(formatDateKey("2026-12-07", { weekday: "short", day: "numeric" })).toBe("7 Mon")
    expect(formatDateKey("2026-12-07", { month: "long", day: "numeric" })).toBe("December 7")
  })
})

describe("the display zone never moves an appointment", () => {
  // 11:30 PM on Dec 2 in Los Angeles is already Dec 3 in New York.
  const job = "2026-12-03T07:30:00.000Z"
  it("the same stored instant lands on the shop's day and hour, whatever the viewer", () => {
    expect(shopDate(new Date(job), LA)).toBe("2026-12-02")
    expect(shopDate(new Date(job), NY)).toBe("2026-12-03")
    expect(minutesIntoDay(job, LA)).toBe(23 * 60 + 30)
    expect(minutesIntoDay(job, NY)).toBe(2 * 60 + 30)
    // Changing the shop's zone changes only the words, never the instant.
    expect(new Date(job).toISOString()).toBe(job)
  })
  it("datetime-local values are read and written as shop wall time", () => {
    expect(toZonedInputValue(job, LA)).toBe("2026-12-02T23:30")
    expect(iso(fromZonedInputValue("2026-12-02T23:30", LA)!)).toBe(job)
    expect(iso(fromZonedInputValue(toZonedInputValue(job, NY), NY)!)).toBe(job)
    for (const bad of ["", "2026-12-02", "2026-12-02T24:00", "2026-12-02T10:60", "2026-02-30T10:00", "nonsense"]) {
      expect(fromZonedInputValue(bad, LA)).toBeNull()
    }
  })
  it("text that leaves the app names the shop's zone", () => {
    expect(formatDateTime(job, LA, { withZone: true })).toBe("Wed, Dec 2, 11:30 PM PST")
    expect(formatDateTime(job, NY)).toBe("Thu, Dec 3, 2:30 AM")
  })
})

describe("server validation of a chosen zone", () => {
  it("accepts named IANA zones and UTC", () => {
    for (const z of [LA, NY, "America/Argentina/Buenos_Aires", "Europe/London", "Asia/Kolkata", "UTC", "America/St_Johns"]) {
      expect(isAcceptedTimeZone(z)).toBe(true)
    }
    for (const z of COMMON_TIME_ZONES) expect(isAcceptedTimeZone(z.zone)).toBe(true)
  })
  it("rejects abbreviations, offsets, inverted Etc zones, unknown names and junk", () => {
    for (const z of ["EST", "PST8PDT", "GMT+5", "+05:00", "Etc/GMT+5", "Mars/Olympus", "america/new_york", "", " ", "America/New_York; drop", "../etc", "A".repeat(65), "America/" + "x".repeat(60)]) {
      expect(isAcceptedTimeZone(z)).toBe(false)
    }
    for (const v of [null, undefined, 5, {}, ["America/New_York"]]) expect(isAcceptedTimeZone(v)).toBe(false)
  })
  it("the common list is short, unique and labelled", () => {
    expect(COMMON_TIME_ZONES.length).toBeLessThanOrEqual(12)
    expect(new Set(COMMON_TIME_ZONES.map((z) => z.zone)).size).toBe(COMMON_TIME_ZONES.length)
    expect(timeZoneLabel(LA)).toBe("Pacific Time")
    expect(timeZoneLabel("Europe/Berlin")).toBe("Central European Time (Europe/Berlin)")
  })
})

describe("reading a shop's zone truthfully", () => {
  const marker = (zone: string) => ({ timezone_confirmed: { zone, at: "2026-12-01T00:00:00.000Z" } })
  it("a legacy shop keeps its stored default but is not confirmed", () => {
    expect(readShopTimeZone({ timezone: NY, settings: {} })).toMatchObject({ zone: NY, stored: NY, fallback: false, confirmed: false, label: "Eastern Time" })
    expect(readShopTimeZone({ timezone: NY, settings: null })).toMatchObject({ confirmed: false })
  })
  it("confirmed only for exactly the stored zone", () => {
    expect(readShopTimeZone({ timezone: LA, settings: marker(LA) })).toMatchObject({ zone: LA, confirmed: true, confirmedAt: "2026-12-01T00:00:00.000Z" })
    expect(readShopTimeZone({ timezone: NY, settings: marker(LA) })).toMatchObject({ zone: NY, confirmed: false, confirmedAt: null })
    expect(readShopTimeZone({ timezone: LA, settings: { timezone_confirmed: "yes" } })).toMatchObject({ confirmed: false })
  })
  it("a missing or unusable value is UTC and says so, never a guessed local zone", () => {
    for (const stored of [null, "", "   ", "Mars/Olympus"]) {
      expect(readShopTimeZone({ timezone: stored, settings: marker(stored ?? "") })).toMatchObject({ zone: "UTC", fallback: true, confirmed: false })
    }
    expect(readShopTimeZone(null)).toMatchObject({ zone: "UTC", fallback: true, confirmed: false })
  })
})
