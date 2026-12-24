import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { MODEL_DEFAULTS, modelFor } from "@/lib/models"

describe("one home for every model", () => {
  it("no other file names one", () => {
    const named = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((p) => /\.tsx?$/.test(p) && p !== "lib/models.ts")
      .filter((p) => /["'`](claude-[a-z]+-\d|gpt-\d|text-embedding-)/.test(readFileSync(`src/${p}`, "utf8")))
    expect(named).toEqual([])
  })
  it("a default has to be on the scorecard, and a scored one has to pass", () => {
    const { models } = JSON.parse(readFileSync("docs/model-scorecard.json", "utf8")) as { models: Record<string, { role: string; score: number | null }> }
    for (const [role, model] of Object.entries(MODEL_DEFAULTS)) {
      expect(models[model], model).toMatchObject({ role })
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
