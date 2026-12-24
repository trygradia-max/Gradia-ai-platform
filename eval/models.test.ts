import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { MODEL_DEFAULTS, modelFor, mustUse, roomToThink, withTemperature } from "@/lib/models"

describe("one home for every model", () => {
  it("no other file names one", () => {
    const named = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((p) => /\.tsx?$/.test(p) && p !== "lib/models.ts")
      .filter((p) => /["'`](claude-[a-z]+-\d|gpt-\d|text-embedding-)/.test(readFileSync(`src/${p}`, "utf8")))
    expect(named).toEqual([])
  })
  it("a default has to be on the scorecard, and a scored one has to pass", () => {
    const { models } = JSON.parse(readFileSync("docs/model-scorecard.json", "utf8")) as { models: Record<string, { role: string | string[]; score: number | null }> }
    for (const [role, model] of Object.entries(MODEL_DEFAULTS)) {
      expect([models[model]?.role].flat(), model).toContain(role)
      if (models[model].score !== null) expect(models[model].score).toBeGreaterThanOrEqual(95)
    }
  })
  it("one variable swaps one, and an empty one changes nothing", () => {
    expect(modelFor("fast", { GRADIA_MODEL_FAST: " new-model " })).toBe("new-model")
    expect(modelFor("smart", { GRADIA_LLM_MODEL: "older-name" })).toBe("older-name")
    expect(modelFor("smart", { GRADIA_MODEL_SMART: "" })).toBe(MODEL_DEFAULTS.smart)
    expect(modelFor("search", { GRADIA_MODEL_SEARCH: "x" })).toBe(MODEL_DEFAULTS.search)
  })
})

describe("the wording setting", () => {
  it("goes only to models that take it: newer ones refuse the whole request over it", () => {
    expect(withTemperature("claude-haiku-4-5-20251001", 0)).toEqual({ temperature: 0 })
    expect(withTemperature("claude-sonnet-4-6", 0.4)).toEqual({ temperature: 0.4 })
    for (const model of ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-haiku-40", "gpt-4o-mini"]) expect(withTemperature(model, 0), model).toEqual({})
  })
  it("no model call sets it any other way", () => {
    for (const file of readdirSync("src/lib", { recursive: true }).map(String).filter((f) => f.endsWith(".ts"))) {
      const code = readFileSync(`src/lib/${file}`, "utf8")
      for (const call of code.split("new ChatAnthropic(").slice(1)) expect(call.slice(0, 200), file).not.toMatch(/temperature:/)
    }
  })
})

describe("what newer models need", () => {
  it("gets room to think on top of the answer, and is asked rather than made to use a tool where it refuses", () => {
    expect([roomToThink("claude-sonnet-4-6", 400), roomToThink("claude-haiku-5-5", 400)]).toEqual([400, 1_936])
    expect([mustUse("claude-sonnet-4-6", "x"), mustUse("claude-haiku-5-5", "x"), mustUse("claude-sonnet-5-6", "x")]).toEqual([{ type: "tool", name: "x" }, { type: "tool", name: "x" }, { type: "auto" }])
  })
})
