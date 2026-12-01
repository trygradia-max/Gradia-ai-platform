// Pure rules for the release-candidate acceptance report. No process, file or environment access
// here (the one network function takes `fetch` as an argument), so every rule is unit tested.
//
// Two evidence classes are never merged:
//   LOCAL   the owner journey on a disposable database, bound to one clean commit
//   HOSTED  what only the deployed candidate, its providers or a person can prove
// A local pass is never reported as hosted acceptance.

/** Journey stages, in order. Ids match the `[id]` prefix in owner-journey-acceptance.int.test.ts. */
export const STAGES = [
  ["auth-gate", "Signed-out gate and safe sign-in return"],
  ["signup", "First sign-up has a session and no workspace"],
  ["onboarding", "Onboarding creates one owned workspace"],
  ["starting-point", "Starting point: estimates and unknowns stay labelled"],
  ["setup-readiness", "Setup and connections state only what is on file"],
  ["agent-build", "Agent OS: build an immutable revision"],
  ["agent-test", "Agent OS: governance test, policy required"],
  ["billing-blocked", "Billing blocked: no charge, no activation"],
  ["billing-ready", "Billing ready: signed test-mode evidence only"],
  ["agent-activate", "Agent OS: activate the tested revision"],
  ["staged-approval", "Scheduler stages one approval and sends nothing"],
  ["draft-quote", "Approval creates one menu-priced draft quote"],
  ["stop-controls", "Billing lapse and pause stop new work"],
].map(([id, title]) => ({ id, title }))

/** What this repository cannot prove by itself. Attested by the person who did it, per candidate. */
export const HOSTED_STEPS = [
  ["deployment_commit", "The candidate deployment was built from exactly this commit (deployment details, not the URL)."],
  ["migration_ledger", "The candidate database ledger matches this commit's migrations, applied under the release plan."],
  ["hosted_sign_in", "A fresh sign-in on the candidate returned to the candidate and opened onboarding or Home."],
  ["hosted_owner_walk", "A signed-in browser walk of every stage with a synthetic shop, desktop and 390px."],
  ["stripe_sandbox", "`npm run billing:sandbox-acceptance -- --network ...` printed READY for this commit."],
  ["holds_recorded", "Write guards, provider, cron and delivery holds were re-read and recorded; none was lifted by this pass."],
  ["founder_go_no_go", "The founder recorded a written go or no-go for this commit and audience."],
].map(([id, title]) => ({ id, title }))

/** Vitest JSON report → one status per stage. Anything unexpected is a failure, never a pass. */
export function journeyFromVitest(report) {
  const results = (report?.testResults ?? []).flatMap((file) => file.assertionResults ?? [])
  const seen = new Map()
  for (const result of results) {
    const id = /^\[([a-z-]+)\]/.exec(String(result.title ?? ""))?.[1] ?? "unknown"
    seen.set(id, [...(seen.get(id) ?? []), result.status])
  }
  const stages = STAGES.map(({ id, title }) => {
    const statuses = seen.get(id) ?? []
    seen.delete(id)
    const status = statuses.length === 1 && statuses[0] === "passed" ? "PASS" : statuses.length === 0 || statuses.every((s) => s === "skipped" || s === "pending") ? "NOT_RUN" : "FAIL"
    return { id, title, status }
  })
  return { stages, unexpected: [...seen.keys()] }
}

/** Release holds this tree must still carry. A candidate that loosens one is not this release candidate. */
export function checkHolds({ vercelJson, manifestSource, envExample }) {
  let deployments = false
  try { deployments = JSON.parse(vercelJson)?.git?.deploymentEnabled === false } catch { deployments = false }
  return [
    { id: "automatic_deploys_off", ok: deployments },
    { id: "commercial_activation_disabled", ok: /^\s*activation: "disabled",$/m.test(manifestSource) },
    { id: "governed_playbook_default_off", ok: /^GRADIA_GOVERNED_MISSED_LEAD_V1=false$/m.test(envExample) },
  ]
}

/** Only a generated private candidate host or a loopback app. Never the production alias. */
export function probeTarget(raw) {
  let url
  try { url = new URL(raw) } catch { return null }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null
  const loopback = url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port !== ""
  const candidate = url.protocol === "https:" && url.port === "" && /^gradia-ai-platform-[a-z0-9]+-gradia1\.vercel\.app$/.test(url.hostname)
  return loopback || candidate ? { origin: url.origin, kind: loopback ? "loopback" : "candidate" } : null
}

/** The gate's own prefix list, so a new signed-in route is probed without editing this file. */
export function signedInPrefixes(middlewareSource) {
  const block = /export const SIGNED_IN_PREFIXES = \[([^\]]*)\]/.exec(middlewareSource)?.[1] ?? ""
  return [...block.matchAll(/"(\/[a-z-]+)"/g)].map((m) => m[1])
}

/**
 * Anonymous, GET-only, redirect-manual probes: no cookie, no body, no sign-in, no code. Cron and
 * provider routes are deliberately not requested. `bypass` is the platform's own protection-bypass
 * value; it is sent only to a candidate host and never returned.
 *
 * @param {{ origin: string, kind: string }} target
 * @param {{ fetch: typeof globalThis.fetch, prefixes: string[], bypass?: string | null }} options
 */
export async function probeHosted(target, { fetch, prefixes, bypass = null }) {
  const get = async (path) => {
    const response = await fetch(new URL(path, target.origin), {
      method: "GET", redirect: "manual", signal: AbortSignal.timeout(15_000),
      headers: target.kind === "candidate" && bypass ? { "x-vercel-protection-bypass": bypass } : {},
    })
    const raw = response.headers.get("location")
    let location = null
    try { location = raw ? new URL(raw, target.origin) : null } catch { location = null }
    return { status: response.status, location, response }
  }
  const probes = []
  const check = async (id, run) => {
    let ok = false
    try { ok = (await run()) === true } catch { ok = false }
    probes.push({ id, ok })
  }

  try {
    const { status, location, response } = await get("/login")
    if (status === 401 || location?.hostname === "vercel.com") return { status: "PROTECTED", probes }
    probes.push({ id: "sign_in_page", ok: status === 200 })
    await response.body?.cancel()
  } catch {
    return { status: "UNREACHABLE", probes }
  }
  await check("health", async () => {
    const { status, response } = await get("/api/health")
    const body = await response.json()
    return status === 200 && body.ok === true && body.checks?.db?.ok === true && (response.headers.get("cache-control") ?? "").includes("no-store")
  })
  await check("prefix_list_read", async () => prefixes.length >= 20)
  for (const prefix of prefixes) {
    await check(`gate ${prefix}`, async () => {
      const path = `${prefix}?from=acceptance`
      const { status, location } = await get(path)
      return status === 307 && location?.origin === target.origin && location.pathname === "/login" && location.searchParams.get("next") === path
    })
  }
  for (const [id, query] of [["callback_without_code", ""], ["callback_foreign_next", "?next=https://example.invalid/"]]) {
    await check(id, async () => {
      const { location } = await get(`/auth/callback${query}`)
      return location?.href === `${target.origin}/login?error=auth`
    })
  }
  await check("export_requires_session", async () => (await get("/api/export?entity=customers&format=json")).status === 401)
  await check("admin_requires_secret", async () => (await get("/api/admin/margin-report")).status === 401)
  return { status: probes.every((p) => p.ok) ? "PASS" : "FAIL", probes }
}

export function buildReport({ commit, dirty, migrations, holds, journey, hosted, attested }) {
  const known = new Set(HOSTED_STEPS.map((s) => s.id))
  const blockers = []
  if (!commit) blockers.push("commit_unreadable")
  if (dirty) blockers.push("uncommitted_changes")
  for (const hold of holds) if (!hold.ok) blockers.push(`hold_missing:${hold.id}`)
  const stages = journey?.stages ?? STAGES.map((s) => ({ ...s, status: "NOT_RUN" }))
  const local = stages.every((s) => s.status === "PASS") && !journey?.unexpected.length ? "PASS" : stages.some((s) => s.status === "FAIL") || journey?.unexpected.length ? "FAIL" : "NOT_RUN"
  for (const s of stages) if (s.status !== "PASS") blockers.push(`local_${s.status.toLowerCase()}:${s.id}`)
  for (const id of journey?.unexpected ?? []) blockers.push(`local_unexpected:${id}`)
  // A loopback app exercises the probes; it is not the hosted candidate.
  const hostedStatus = !hosted ? "NOT_RUN" : hosted.kind === "loopback" && hosted.status === "PASS" ? "REHEARSAL_ONLY" : hosted.status
  if (hostedStatus !== "PASS") blockers.push(`hosted_probe:${hostedStatus.toLowerCase()}`)
  for (const p of hosted?.probes ?? []) if (!p.ok) blockers.push(`hosted_probe_failed:${p.id}`)
  const steps = HOSTED_STEPS.map((s) => ({ ...s, attested: attested.includes(s.id) }))
  for (const s of steps) if (!s.attested) blockers.push(`hosted_step:${s.id}`)
  for (const id of attested) if (!known.has(id)) blockers.push(`unknown_attestation:${id}`)
  return { status: blockers.length ? "NOT_READY" : "READY", local, hosted: hostedStatus, commit, dirty, migrations, holds, stages, steps, probes: hosted?.probes ?? [], blockers }
}

/** `--local` may exit 0 on local proof alone; it still never prints READY without the hosted steps. */
export const localPassed = (r) => r.local === "PASS" && !r.dirty && Boolean(r.commit) && r.holds.every((h) => h.ok)

export function formatReport(r) {
  const mark = (ok) => (ok ? "PASS" : "FAIL")
  return [
    `RELEASE CANDIDATE ACCEPTANCE: ${r.status}`,
    `COMMIT: ${r.commit ?? "unreadable"}${r.dirty ? " (UNCOMMITTED CHANGES: evidence does not describe this commit)" : ""}`,
    `MIGRATIONS IN THIS TREE: ${r.migrations.count}, newest ${r.migrations.newest}`,
    "",
    `LOCAL OWNER JOURNEY (disposable database, no providers): ${r.local}`,
    ...r.stages.map((s) => `  ${s.status.padEnd(8)} ${s.id.padEnd(16)} ${s.title}`),
    "RELEASE HOLDS IN THIS TREE:",
    ...r.holds.map((h) => `  ${mark(h.ok).padEnd(8)} ${h.id}`),
    `HOSTED READ-ONLY PROBES: ${r.hosted}`,
    ...r.probes.filter((p) => !p.ok).map((p) => `  FAIL     ${p.id}`),
    ...(r.probes.length ? [`  ${r.probes.filter((p) => p.ok).length}/${r.probes.length} probes passed`] : []),
    "HOSTED STEPS (a person attests each one; this command cannot verify them):",
    ...r.steps.map((s) => `  ${s.attested ? "ATTESTED" : "OPEN    "} ${s.id.padEnd(18)} ${s.title}`),
    "",
    "NOT PROVEN BY THIS COMMAND: provider delivery, real Stripe, model quality, voice, hosted sign-in, production data or a launch decision.",
  ].join("\n")
}
