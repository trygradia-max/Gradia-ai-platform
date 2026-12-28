// Scores the AI on Gradia's own test questions, with whichever models the environment names.
//   ANTHROPIC_API_KEY=... GRADIA_MODEL_FAST=<model> npm run scorecard -- --record
// Costs real model usage. Never runs in CI by itself.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const PASS = 95
const CARD = "docs/model-scorecard.json"
if (!process.env.ANTHROPIC_API_KEY) {
  console.error("No model key, so there is nothing to score. Set ANTHROPIC_API_KEY and run again.")
  process.exit(2)
}
const out = join(mkdtempSync(join(tmpdir(), "scorecard-")), "result.json")
spawnSync("npx", ["vitest", "run", "--config", "vitest.live.config.mts", "--exclude", "**/integration/**", "--reporter=default", "--reporter=json", `--outputFile.json=${out}`, "eval.test"], { stdio: "inherit", env: { ...process.env, EVAL_LIVE: "1" } })
const files = JSON.parse(readFileSync(out, "utf8")).testResults.map((f) => {
  const ran = f.assertionResults.filter((t) => t.status === "passed" || t.status === "failed")
  return { name: f.name.split("/").pop(), passed: ran.filter((t) => t.status === "passed").length, total: ran.length }
})
const total = files.reduce((n, f) => n + f.total, 0)
if (total === 0) {
  console.error("No question ran, so there is no score.")
  process.exit(2)
}
const passed = files.reduce((n, f) => n + f.passed, 0)
const score = Math.floor((passed / total) * 100)
for (const f of files) console.log(`${String(f.passed).padStart(4)} / ${String(f.total).padEnd(4)} ${f.name}`)
console.log(`\n${passed} of ${total} right: ${score}. ${score >= PASS ? "Good enough to become the default." : `Below ${PASS}, so it can't become the default.`}`)

if (process.argv.includes("--record")) {
  const card = JSON.parse(readFileSync(CARD, "utf8"))
  for (const [role, name] of [["fast", "GRADIA_MODEL_FAST"], ["smart", "GRADIA_MODEL_SMART"]]) {
    // Without a variable, what was scored is today's default.
    const model = process.env[name]?.trim() || readFileSync("src/lib/models.ts", "utf8").match(new RegExp(`\\b${role}: "([^"]+)"`))[1]
    card.models[model] = { ...card.models[model], role: card.models[model]?.role ?? role, score, passed, total, date: new Date().toISOString().slice(0, 10) }
  }
  writeFileSync(CARD, `${JSON.stringify(card, null, 2)}\n`)
}
process.exit(score >= PASS ? 0 : 1)
