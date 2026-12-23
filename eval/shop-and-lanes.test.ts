import { describe, expect, it } from "vitest"
import { laneLayout } from "@/lib/calendar-lanes"
import { pickWorkspace } from "@/lib/team-permissions"

const shops = [{ id: "first" }, { id: "demo" }]

describe("pages open on the shop the owner is working in", () => {
  it("stays on the active shop", () => expect(pickWorkspace(shops, undefined, "demo")?.id).toBe("demo"))
  it("an explicit shop wins, and an unknown one opens nothing", () => {
    expect(pickWorkspace(shops, "first", "demo")?.id).toBe("first")
    expect(pickWorkspace(shops, "someone-else", "demo")).toBeUndefined()
  })
  it("falls back to the first when the active shop isn't one they can open", () => {
    expect(pickWorkspace(shops, undefined, "gone")?.id).toBe("first")
    expect(pickWorkspace([], undefined, "gone")).toBeUndefined()
  })
})

describe("overlapping jobs sit side by side", () => {
  it("splits the ones that share time and leaves the rest full width", () => {
    const lanes = laneLayout([
      { id: "coating", start: 0, end: 480 },
      { id: "wash", start: 120, end: 180 },
      { id: "tint", start: 300, end: 480 },
      { id: "evening", start: 480, end: 540 },
    ])
    expect(lanes.get("coating")).toEqual({ lane: 0, lanes: 2 })
    expect(lanes.get("wash")).toEqual({ lane: 1, lanes: 2 })
    expect(lanes.get("tint")).toEqual({ lane: 1, lanes: 2 })
    expect(lanes.get("evening")).toEqual({ lane: 0, lanes: 1 })
  })
})
