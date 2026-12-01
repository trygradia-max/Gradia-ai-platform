import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"

import { HOSTED_STEPS, STAGES, buildReport, checkHolds, formatReport, journeyFromVitest, localPassed, probeHosted, probeTarget, signedInPrefixes } from "../scripts/release-acceptance-core.mjs"
import { SIGNED_IN_PREFIXES } from "@/lib/supabase/middleware"

const read = (path: string) => readFileSync(path, "utf8")
const vitestReport = (over: Record<string, string[]> = {}) => ({
  testResults: [{ assertionResults: STAGES.flatMap(({ id }) => (over[id] ?? ["passed"]).map((status) => ({ title: `[${id}] synthetic`, status }))) }],
})
const good = () => ({
  commit: "a".repeat(40), dirty: false, migrations: { count: 1, newest: "20261130180000" },
  holds: [{ id: "synthetic", ok: true }], journey: journeyFromVitest(vitestReport()),
  hosted: { kind: "candidate", status: "PASS", probes: [{ id: "health", ok: true }] }, attested: HOSTED_STEPS.map((s) => s.id),
})
const CANDIDATE = "https://gradia-ai-platform-abc123-gradia1.vercel.app"

describe("release acceptance report", () => {
  it("lists exactly the stages the journey test runs, in order", () => {
    const titles = [...read("eval/integration/owner-journey-acceptance.int.test.ts").matchAll(/^ {2}stage\("\[([a-z-]+)\]/gm)].map((m) => m[1])
    expect(titles).toEqual(STAGES.map((s) => s.id))
  })

  it("is READY only with every stage, hold, hosted probe and attestation for a clean commit", () => {
    expect(buildReport(good())).toMatchObject({ status: "READY", blockers: [] })
    const cases: [Record<string, unknown>, string][] = [
      [{ commit: null }, "commit_unreadable"],
      [{ dirty: true }, "uncommitted_changes"],
      [{ holds: [{ id: "automatic_deploys_off", ok: false }] }, "hold_missing:automatic_deploys_off"],
      [{ journey: null }, "local_not_run:auth-gate"],
      [{ hosted: null }, "hosted_probe:not_run"],
      [{ hosted: { kind: "candidate", status: "PROTECTED", probes: [] } }, "hosted_probe:protected"],
      [{ hosted: { kind: "loopback", status: "PASS", probes: [] } }, "hosted_probe:rehearsal_only"],
      [{ attested: [] }, "hosted_step:founder_go_no_go"],
      [{ attested: [...HOSTED_STEPS.map((s) => s.id), "made_up"] }, "unknown_attestation:made_up"],
    ]
    for (const [patch, blocker] of cases) {
      const report = buildReport({ ...good(), ...patch } as never)
      expect(report.status, blocker).toBe("NOT_READY")
      expect(report.blockers, blocker).toContain(blocker)
    }
  })

  it("reads failed, skipped, missing, duplicate and unexpected tests as not passed", () => {
    const status = (over: Record<string, string[]>) => journeyFromVitest(vitestReport(over)).stages.find((s) => s.id === "draft-quote")!.status
    expect(status({})).toBe("PASS")
    expect(status({ "draft-quote": ["failed"] })).toBe("FAIL")
    expect(status({ "draft-quote": ["skipped"] })).toBe("NOT_RUN")
    expect(status({ "draft-quote": [] })).toBe("NOT_RUN")
    expect(status({ "draft-quote": ["passed", "passed"] })).toBe("FAIL")
    for (const empty of [null, {}, { testResults: [] }]) expect(journeyFromVitest(empty).stages.every((s) => s.status === "NOT_RUN")).toBe(true)
    const extra = vitestReport()
    extra.testResults[0].assertionResults.push({ title: "untagged", status: "passed" })
    expect(buildReport({ ...good(), journey: journeyFromVitest(extra) })).toMatchObject({ status: "NOT_READY", local: "FAIL" })
  })

  it("lets local proof stand alone for a clean tree only, and never prints READY for it", () => {
    const local = { ...good(), hosted: null, attested: [] }
    expect(localPassed(buildReport(local))).toBe(true)
    expect(formatReport(buildReport(local))).toContain("RELEASE CANDIDATE ACCEPTANCE: NOT_READY")
    expect(formatReport(buildReport(local))).toContain("HOSTED READ-ONLY PROBES: NOT_RUN")
    expect(localPassed(buildReport({ ...local, dirty: true }))).toBe(false)
    expect(localPassed(buildReport({ ...local, holds: [{ id: "x", ok: false }] }))).toBe(false)
    expect(formatReport(buildReport({ ...local, dirty: true }))).toContain("UNCOMMITTED CHANGES")
  })

  it("holds: this tree passes, and loosening any one is caught", () => {
    const real = { vercelJson: read("vercel.json"), manifestSource: read("src/lib/stripe-commercial-manifest.ts"), envExample: read(".env.example") }
    const ok = (over: Partial<typeof real>) => checkHolds({ ...real, ...over }).filter((h) => !h.ok).map((h) => h.id)
    expect(ok({})).toEqual([])
    expect(ok({ vercelJson: JSON.stringify({ git: { deploymentEnabled: true } }) })).toEqual(["automatic_deploys_off"])
    expect(ok({ vercelJson: "{" })).toEqual(["automatic_deploys_off"])
    expect(ok({ manifestSource: real.manifestSource.replace('activation: "disabled"', 'activation: "enabled"') })).toEqual(["commercial_activation_disabled"])
    expect(ok({ envExample: real.envExample.replace("GRADIA_GOVERNED_MISSED_LEAD_V1=false", "GRADIA_GOVERNED_MISSED_LEAD_V1=true") })).toEqual(["governed_playbook_default_off"])
  })
})

describe("hosted read-only probes", () => {
  it("accepts only a generated candidate host or a loopback port, never the production alias", () => {
    expect(probeTarget(CANDIDATE)).toEqual({ origin: CANDIDATE, kind: "candidate" })
    expect(probeTarget("http://127.0.0.1:3100")).toEqual({ origin: "http://127.0.0.1:3100", kind: "loopback" })
    for (const bad of [
      "", "not a url", "https://gradia-ai-platform.vercel.app", "https://evil.example", "http://gradia-ai-platform-abc123-gradia1.vercel.app",
      `${CANDIDATE}.evil.example`, `${CANDIDATE}:8443`, `${CANDIDATE}/path`, `${CANDIDATE}?x=1`, "https://u:p@gradia-ai-platform-abc123-gradia1.vercel.app", "http://localhost:3100", "http://127.0.0.1",
    ]) expect(probeTarget(bad), bad).toBeNull()
  })

  it("reads the same prefix list the gate enforces", () => {
    expect(signedInPrefixes(read("src/lib/supabase/middleware.ts"))).toEqual([...SIGNED_IN_PREFIXES])
  })

  const prefixes = [...SIGNED_IN_PREFIXES]
  /** A correct candidate; `over` replaces one path's response. */
  const app = (over: Record<string, () => Response> = {}) => vi.fn(async (input: URL | string) => {
    const url = new URL(String(input))
    const redirect = (to: string) => new Response(null, { status: 307, headers: { location: to } })
    if (over[url.pathname]) return over[url.pathname]()
    if (url.pathname === "/login") return new Response("ok")
    if (url.pathname === "/api/health") return Response.json({ ok: true, checks: { db: { ok: true } } }, { headers: { "cache-control": "no-store" } })
    if (url.pathname === "/auth/callback") return redirect(`${url.origin}/login?error=auth`)
    if (url.pathname.startsWith("/api/")) return new Response("no", { status: 401 })
    return redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`)
  })
  const run = (fetch: ReturnType<typeof app>, origin = CANDIDATE, bypass: string | null = null) =>
    probeHosted(probeTarget(origin)!, { fetch: fetch as never, prefixes, bypass })

  it("passes a correct candidate with anonymous GETs only, and never requests a cron or provider route", async () => {
    const fetch = app()
    const result = await run(fetch)
    expect(result.status).toBe("PASS")
    for (const [url, init] of fetch.mock.calls as unknown as [URL, RequestInit][]) {
      expect(init).toMatchObject({ method: "GET", redirect: "manual", headers: {} })
      expect(init.body).toBeUndefined()
      expect(url.origin).toBe(CANDIDATE)
      expect(url.pathname).not.toMatch(/cron|webhook|twilio|vapi|stripe|aurinko|jobber|mcp|alert-test/)
    }
  })

  it.each([
    ["an ungated page", { "/agents": () => new Response("page") }, "gate /agents"],
    ["a lost return path", { "/billing": () => new Response(null, { status: 307, headers: { location: "/login" } }) }, "gate /billing"],
    ["a foreign redirect", { "/team": () => new Response(null, { status: 307, headers: { location: "https://evil.example/login?next=%2Fteam%3Ffrom%3Dacceptance" } }) }, "gate /team"],
    ["an open export", { "/api/export": () => Response.json([]) }, "export_requires_session"],
    ["an open admin report", { "/api/admin/margin-report": () => Response.json({}) }, "admin_requires_secret"],
    ["a callback to another origin", { "/auth/callback": () => new Response(null, { status: 307, headers: { location: "https://gradia-ai-platform.vercel.app/login?error=auth" } }) }, "callback_without_code"],
    ["an unhealthy database", { "/api/health": () => Response.json({ ok: false }, { status: 503 }) }, "health"],
    ["unreadable health", { "/api/health": () => new Response("<html>") }, "health"],
  ])("fails %s", async (_name, over, id) => {
    const result = await run(app(over as Record<string, () => Response>))
    expect(result.status).toBe("FAIL")
    expect(result.probes.filter((p) => !p.ok).map((p) => p.id)).toContain(id)
  })

  it("reports platform protection and an unreachable host as neither pass nor product failure", async () => {
    expect(await run(app({ "/login": () => new Response("", { status: 401 }) }))).toEqual({ status: "PROTECTED", probes: [] })
    expect(await run(app({ "/login": () => new Response(null, { status: 302, headers: { location: "https://vercel.com/sso-api?url=x" } }) }))).toEqual({ status: "PROTECTED", probes: [] })
    expect(await run(vi.fn(async () => { throw new Error("offline") }) as never)).toEqual({ status: "UNREACHABLE", probes: [] })
  })

  it("sends the protection bypass only to a candidate host and never returns it", async () => {
    const secret = "synthetic-bypass-value"
    const hosted = app(), local = app()
    const result = await run(hosted, CANDIDATE, secret)
    await run(local, "http://127.0.0.1:3100", secret)
    expect(hosted.mock.calls.every((c) => JSON.stringify((c as unknown[])[1]).includes(secret))).toBe(true)
    expect(local.mock.calls.some((c) => JSON.stringify((c as unknown[])[1]).includes(secret))).toBe(false)
    expect(formatReport(buildReport({ ...good(), hosted: { kind: "candidate", ...result } }))).not.toContain(secret)
  })
})
