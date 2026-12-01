// One command for release-candidate acceptance. Runbook: docs/release/RELEASE_CANDIDATE_ACCEPTANCE.md
//
//   npm run release:acceptance                              report only; runs nothing, sends nothing
//   npm run release:acceptance -- --local                   run the owner journey on the disposable acceptance stack
//   npm run release:acceptance -- --hosted <origin>         anonymous GET-only probes of a private candidate or a loopback app
//   ... --attest <step>                                     your explicit claim that you did that hosted step for this commit
//
// Exit 0 = READY (or, with --local alone, the local journey and holds pass), 1 = not ready, 2 = internal error, 3 = refused target.
// It never deploys, signs in, reads an env file, or writes outside .local-tools/, and prints no secret or raw output.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { buildReport, checkHolds, formatReport, journeyFromVitest, localPassed, probeHosted, probeTarget, signedInPrefixes } from "./release-acceptance-core.mjs"

process.chdir(resolve(fileURLToPath(new URL("..", import.meta.url))))
const argv = process.argv.slice(2)
const values = (flag) => argv.flatMap((arg, i) => (arg === flag ? [argv[i + 1]?.startsWith("--") ? "" : argv[i + 1] ?? ""] : []))
const git = (...args) => {
  const r = spawnSync("git", args, { encoding: "utf8" })
  return r.status === 0 ? r.stdout.trim() : null
}

const hostedRaw = values("--hosted")
const target = hostedRaw.length ? probeTarget(hostedRaw[0]) : null
if (hostedRaw.length && !target) {
  console.error("Refused: --hosted takes a generated private candidate origin or http://127.0.0.1:<port>. Nothing was requested.")
  process.exit(3)
}

try {
  let journey = null
  if (argv.includes("--local")) {
    if (!existsSync(".local-tools/acceptance-db.json")) {
      console.error("Start the disposable stack first: node scripts/test-stack.mjs start --acceptance && node scripts/test-stack.mjs credentials --acceptance")
      process.exit(1)
    }
    const out = resolve(".local-tools/acceptance-journey.json")
    rmSync(out, { force: true }) // a crashed run must not be read as an earlier pass
    spawnSync(process.execPath, ["scripts/isolated-check.mjs", "integration", "--acceptance", "eval/integration/owner-journey-acceptance.int.test.ts", "--reporter=json", `--outputFile=${out}`], { stdio: "ignore" })
    journey = journeyFromVitest(existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : null)
  }
  const hosted = target
    ? { kind: target.kind, ...(await probeHosted(target, { fetch, prefixes: signedInPrefixes(readFileSync("src/lib/supabase/middleware.ts", "utf8")), bypass: process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim() || null })) }
    : null
  const files = readdirSync("supabase/migrations").filter((name) => name.endsWith(".sql")).sort()
  const status = git("status", "--porcelain")
  const report = buildReport({
    commit: git("rev-parse", "HEAD"),
    dirty: status === null || status !== "",
    migrations: { count: files.length, newest: files.at(-1)?.split("_")[0] ?? "none" },
    holds: checkHolds({ vercelJson: readFileSync("vercel.json", "utf8"), manifestSource: readFileSync("src/lib/stripe-commercial-manifest.ts", "utf8"), envExample: readFileSync(".env.example", "utf8") }),
    journey, hosted, attested: values("--attest"),
  })
  console.log(formatReport(report))
  process.exit(report.status === "READY" || (argv.includes("--local") && !hosted && localPassed(report)) ? 0 : 1)
} catch {
  console.error("Release acceptance failed internally; nothing was changed.")
  process.exit(2)
}
