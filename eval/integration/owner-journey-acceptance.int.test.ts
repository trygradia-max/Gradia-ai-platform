import { createHmac, randomUUID } from "node:crypto"
import { createServerClient } from "@supabase/ssr"
import type { SupabaseClient } from "@supabase/supabase-js"
import { NextRequest } from "next/server"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

/**
 * Release-candidate acceptance: ONE new owner, from a signed-out visit to a reviewed draft quote,
 * through the product's own server actions, route handlers and scheduler.
 *
 * Real here: the proxy gate, the Supabase cookie session, RLS, `requireShop`, every server action, the
 * Agent OS store, trusted evaluator and activation writer, the SIGNED billing webhook route, the cron
 * route with the REAL pre-effect checks, and the approval executor.
 * Synthetic: the shop and its people, provider-owned shop columns (an approved number), the Stripe
 * payload (signed with a test secret) and embeddings. No model, messaging or payment provider is
 * reachable: the harness blocks every socket except the disposable stack.
 *
 * Titles start with the stage id; `scripts/release-acceptance.mjs` reports by that id.
 */
const h = vi.hoisted(() => ({ jar: new Map<string, string>(), sends: 0 }))
vi.mock("server-only", () => ({}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...h.jar].map(([name, value]) => ({ name, value })),
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    set: (name: string | { name: string; value: string }, value?: string) => {
      if (typeof name === "object") h.jar.set(name.name, name.value)
      else if (value) h.jar.set(name, value)
      else h.jar.delete(name)
    },
  }),
  headers: async () => new Headers(),
}))
vi.mock("@/lib/memory", async (original) => ({ ...(await original<typeof import("@/lib/memory")>()), recordInteraction: vi.fn(async () => ({ ok: true as const, id: "00000000-0000-4000-8000-000000000000", embedded: false })) }))
vi.mock("@/lib/twilio", async (original) => ({ ...(await original<typeof import("@/lib/twilio")>()), sendOutboundSms: vi.fn(async () => { h.sends += 1; throw new Error("No message may leave in acceptance") }) }))

import {
  activateAgentDefinitionRevision, createGradiaAgentIdentity, getActivationEligibility, getAgentDetail, pauseOrBlockAgentDefinition,
  runAgentRevisionEvaluation, saveAgentDefinitionRevision,
} from "@/app/actions/agent-definitions"
import { approveFromDashboard, rejectFromDashboard } from "@/app/actions/approvals"
import { startSubscriptionCheckout } from "@/app/actions/billing"
import { getCommercialBillingState, requestFounderPilotCheckoutAction } from "@/app/actions/commercial-billing"
import { activatePolicyDraft, savePolicyDraft } from "@/app/actions/control-center"
import { getLeadDetail } from "@/app/actions/pipeline"
import { completeOnboarding, saveOnboardingProgress } from "@/app/actions/onboarding"
import { getBaselineStartingPoint, saveBaselineDraft, submitBaselineAssessment } from "@/app/actions/onboarding-baseline"
import { saveShop } from "@/app/actions/shop"
import { GET as agentsCron } from "@/app/api/cron/agents/route"
import { POST as commercialWebhook } from "@/app/api/stripe/commercial-webhook/route"
import { GET as authCallback } from "@/app/auth/callback/route"
import { toDefinitionInput, seedForm, deriveDefinitionKey } from "@/lib/agent-os/builder/form"
import { COMMERCIAL_CATALOG_VERSION, FOUNDER_PILOT_PRICE } from "@/lib/commercial-billing"
import { initialPolicyDraft } from "@/lib/control-center/drafts"
import { readDecisionOutcome } from "@/lib/data/decision-result"
import { loadOperatingHome } from "@/lib/data/operating-home"
import { listPipelineForCurrentShop } from "@/lib/data/pipeline"
import { loadSetupJourneyFacts } from "@/lib/data/setup-journey"
import { loadSetupReadiness } from "@/lib/data/setup-readiness"
import { needsOnboarding } from "@/lib/onboarding"
import { buildSetupJourney } from "@/lib/setup-journey"
import { requireShop, requireUser } from "@/lib/shop"
import { SIGNED_IN_PREFIXES, updateSession } from "@/lib/supabase/middleware"
import { unk, validAnswers } from "../_baseline-fixtures"
import { exactFixtureItems } from "../_commercial-item-fixtures"
import { INTEGRATION_WITH_SESSION, assertDisposableTarget, serviceClient } from "./_db"

const APP = "http://127.0.0.1:3100"
const WEBHOOK_SECRET = "whsec_" + "a".repeat(32)
const CRON = "acceptance-" + randomUUID()
const uniq = () => randomUUID().replace(/-/g, "").slice(0, 16)
// Unique per run: an interrupted run must not block the next one on the shop-number uniqueness rule.
const NUMBER = "+1555" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0")

/** A server redirect is control flow; return where it goes. */
async function redirectOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run()
    return null
  } catch (error) {
    const digest = String((error as { digest?: string }).digest ?? "")
    if (!digest.startsWith("NEXT_REDIRECT")) throw error
    return digest.split(";")[2] ?? ""
  }
}
const visit = (path: string) => {
  const request = new NextRequest(new URL(path, APP))
  for (const [name, value] of h.jar) request.cookies.set(name, value)
  return updateSession(request)
}

/** Passwordless sign-up exactly as Auth does it, minus mailbox delivery: a one-time link becomes a cookie session. */
async function signInByOneTimeLink(db: SupabaseClient, email: string): Promise<string> {
  const link = await db.auth.admin.generateLink({ type: "magiclink", email })
  if (link.error || !link.data.properties) throw new Error("one-time link unavailable")
  const session = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => [...h.jar].map(([name, value]) => ({ name, value })),
      setAll: (all) => all.forEach(({ name, value }) => (value ? h.jar.set(name, value) : h.jar.delete(name))),
    },
  })
  const verified = await session.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: link.data.properties.verification_type as "signup" | "magiclink" })
  if (verified.error || !verified.data.user) throw new Error("one-time link was not accepted")
  return verified.data.user.id
}

const signed = (event: unknown, secret = WEBHOOK_SECRET) => {
  const raw = JSON.stringify(event)
  const t = Math.floor(Date.now() / 1000)
  return commercialWebhook(new Request(`${APP}/api/stripe/commercial-webhook`, {
    method: "POST", body: raw,
    headers: { "stripe-signature": `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}` },
  }))
}
/** One authenticated scheduler tick. `ahead` moves only the app clock, so each tick can be given a fresh 15-minute window. */
async function tick(ahead = 0, token: string | null = CRON) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ahead * 60_000 })
  try {
    return await agentsCron(new Request(`${APP}/api/cron/agents`, token ? { headers: { authorization: `Bearer ${token}` } } : undefined))
  } finally {
    vi.useRealTimers()
  }
}
type Tick = { outcomes: { agentId: string; fired: boolean; reason?: string }[] }

describe.skipIf(!INTEGRATION_WITH_SESSION)("owner journey release acceptance", { timeout: 120_000 }, () => {
  let db: SupabaseClient
  let ownerId = "", shopId = "", agentId = "", revision = 0, hash = "", leadId = ""
  const sub = { id: `sub_Acc${uniq()}`, customer: `cus_Acc${uniq()}`, session: `cs_test_Acc${uniq()}`, attempt: "", created: 0 }
  const users: string[] = [], shops: string[] = []

  // One chain: after a failed stage the rest are reported as not run, never as separate product failures.
  let broken = false
  const stage = (name: string, run: () => Promise<void>) => it(name, async (context) => {
    if (broken) context.skip("an earlier stage failed")
    broken = true
    await run()
    broken = false
  })

  const enableBillingSandbox = () => {
    vi.stubEnv("GRADIA_COMMERCIAL_BILLING_STRIPE_MODE", "test")
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_AcceptanceFixture0000")
    vi.stubEnv("GRADIA_COMMERCIAL_STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET)
  }
  const subscriptionEvent = (status: string) => {
    const now = Math.floor(Date.now() / 1000)
    sub.created = Math.max(sub.created + 1, now - 60)
    return {
      id: `evt_Acc${uniq()}`, object: "event", type: "customer.subscription.updated", created: sub.created, livemode: false,
      data: { object: {
        id: sub.id, object: "subscription", customer: sub.customer, status, livemode: false, start_date: now - 86_400,
        current_period_start: now - 86_400, current_period_end: now + 29 * 86_400, cancel_at_period_end: false, canceled_at: null,
        metadata: { shop_id: shopId, catalog_version: COMMERCIAL_CATALOG_VERSION, plan_key: "founder-pilot", checkout_attempt_id: sub.attempt },
        items: { data: exactFixtureItems() },
      } },
    }
  }
  const drafts = async () => {
    const r = await db.from("pending_actions").select("id,status,payload,result_id").eq("shop_id", shopId).eq("action_type", "send_sms")
    expect(r.error).toBeNull()
    return r.data as { id: string; status: string; payload: Record<string, unknown>; result_id: string | null }[]
  }

  beforeAll(() => {
    assertDisposableTarget()
    // Only the two disposable-stack values exist. Anything a developer shell exported is removed first.
    for (const name of Object.keys(process.env)) if (/^(TWILIO|VAPI|AURINKO|META|STRIPE|JOBBER|ANTHROPIC|OPENAI|GRADIA_(COMMERCIAL|GOVERNED|PRIVATE|DASHBOARD)|VERCEL)/.test(name)) vi.stubEnv(name, "")
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", process.env.SUPABASE_TEST_URL!)
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", process.env.SUPABASE_TEST_ANON_KEY!)
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", process.env.SUPABASE_TEST_SERVICE_ROLE_KEY!)
    vi.stubEnv("GRADIA_DASHBOARD_URL", APP)
    vi.stubEnv("CRON_SECRET", CRON)
    db = serviceClient()
    // The local gateway drops a reused keep-alive socket now and then (502/503 before the database is reached).
    // Same bounded retry as the existing fixtures; every other response reaches the product untouched.
    const guarded = globalThis.fetch
    vi.stubGlobal("fetch", (async (input: RequestInfo | URL, init?: RequestInit) => {
      for (let attempt = 0; ; attempt++) {
        const response = await guarded(input, init)
        if ((response.status !== 502 && response.status !== 503) || attempt === 3) return response
        await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)))
      }
    }) as typeof fetch)
  })
  afterAll(async () => {
    for (const id of shops) await db.from("shops").delete().eq("id", id)
    for (const id of users) await db.auth.admin.deleteUser(id)
    vi.unstubAllEnvs()
  })

  stage("[auth-gate] a signed-out visitor is sent to sign in with the exact return path, and sign-in failures stay on this origin", async () => {
    expect(h.jar.size).toBe(0)
    for (const prefix of SIGNED_IN_PREFIXES) {
      const location = new URL((await visit(`${prefix}?from=acceptance`)).headers.get("location")!)
      expect([location.pathname, location.searchParams.get("next")], prefix).toEqual(["/login", `${prefix}?from=acceptance`])
    }
    expect(await redirectOf(requireUser)).toBe("/login")
    for (const query of ["", "?next=https://evil.example/", "?code=not-a-real-code&next=//evil.example"]) {
      const response = await authCallback(new Request(`${APP}/auth/callback${query}`))
      expect(response.headers.get("location"), query).toBe(`${APP}/login?error=auth`)
    }
    expect(h.jar.size).toBe(0)
  })

  stage("[signup] a first-time one-time link creates a real cookie session with no workspace, and the app routes it to onboarding", async () => {
    ownerId = await signInByOneTimeLink(db, `acceptance-${uniq()}@example.test`)
    users.push(ownerId)
    expect((await visit("/agents")).headers.get("location")).toBeNull()
    expect(new URL((await visit("/login")).headers.get("location")!).pathname).toBe("/dashboard")
    expect((await requireUser()).id).toBe(ownerId)
    expect(await redirectOf(requireShop)).toBe("/onboarding")
    expect((await db.from("shops").select("id").eq("owner_id", ownerId)).data).toEqual([])
  })

  stage("[onboarding] the wizard creates exactly one owned workspace, saving again edits it, and it stays closed until finished", async () => {
    const saved = await saveShop({ name: "Acceptance Detailing (Demo)", location: "Testville, OR", phone: "+15555550100", businessKind: "detailing", timezone: "America/Los_Angeles" })
    if (!saved.ok) throw new Error(saved.error)
    shopId = saved.shop.id
    // The owner's confirmed zone is the canonical shops.timezone, not the column default.
    expect(saved.shop.timezone).toBe("America/Los_Angeles")
    expect((saved.shop.settings as Record<string, { zone?: string }>).timezone_confirmed?.zone).toBe("America/Los_Angeles")
    shops.push(shopId)
    expect((await requireShop()).id).toBe(shopId)
    expect(needsOnboarding(saved.shop.settings as Record<string, unknown>)).toBe(true)
    // Saving again edits the same workspace.
    expect(await saveShop({ name: "Acceptance Detailing (Demo)", location: "Testville, OR", phone: "+15555550100", businessKind: "detailing", timezone: "America/Los_Angeles" })).toMatchObject({ ok: true, shop: { id: shopId } })
    expect((await db.from("shops").select("id").eq("owner_id", ownerId)).data).toHaveLength(1)
    expect((await db.from("shop_memberships").select("role,active").eq("shop_id", shopId)).data).toEqual([{ role: "owner", active: true }])
    expect(await saveOnboardingProgress({ step: 3, numberSkipped: true })).toEqual({ ok: true })
  })

  stage("[starting-point] an incomplete assessment is refused, unknown stays unknown, and a submitted revision is the owner's estimate", async () => {
    expect(await getBaselineStartingPoint()).toMatchObject({ status: "not_started" })
    const draft = await saveBaselineDraft({ answers: { calls_per_week: validAnswers().calls_per_week }, expectedDraftVersion: null })
    expect(draft).toMatchObject({ ok: true })
    const draftVersion = draft.ok ? draft.data.draftVersion : 0
    expect((await submitBaselineAssessment({ answers: { calls_per_week: validAnswers().calls_per_week }, expectedBaseline: null, expectedDraftVersion: draftVersion })).ok).toBe(false)
    expect(await getBaselineStartingPoint()).toMatchObject({ status: "not_started" })
    expect(await submitBaselineAssessment({ answers: { ...validAnswers(), first_response_minutes: unk }, expectedBaseline: null, expectedDraftVersion: draftVersion })).toMatchObject({ ok: true, data: { revision: 1, kind: "submitted" } })
    const report = await getBaselineStartingPoint()
    if (report.status !== "ready") throw new Error(report.status)
    expect(report.revision).toBe(1)
    const items = Object.values(report.sections).flat()
    expect(items.filter((i) => i.status === "unknown").length).toBeGreaterThan(0)
    for (const item of items.filter((i) => i.status !== "measured")) expect(item.value).toBeNull()
    expect(items.some((i) => i.evidenceClass === "gradia_observed" || i.evidenceClass === "connected_evidence")).toBe(false)
    expect(await completeOnboarding()).toEqual({ ok: true })
    const row = await db.from("shops").select("settings").eq("id", shopId).single()
    expect(needsOnboarding(row.data!.settings)).toBe(false)
  })

  stage("[setup-readiness] setup and Home state only what is on file: nothing unconfigured reads as connected, tested or live", async () => {
    const setup = await loadSetupReadiness()
    if (!setup) throw new Error("setup unavailable")
    const state = Object.fromEntries(setup.groups.flatMap((g) => g.steps).map((s) => [s.id, s.state]))
    expect(state).toMatchObject({ starting_point: "complete", phone_number: "unavailable", calendar: "unavailable", texting: "unavailable", test_call: "locked", go_live: "unavailable" })
    expect(state.hours_services).not.toBe("complete")
    expect(setup.test.state).toBe("not_ready")
    expect(setup.live.calls).not.toBe("on")
    expect(setup.unknown).toBe(0)
    // The path to a first lead reads real rows (agents, leads, approvals) and every read succeeds: hours are not
    // saved yet, so it starts at shop setup and claims nothing ahead (no agent, test, activation or proof).
    const facts = await loadSetupJourneyFacts()
    expect(facts.agents).toMatchObject({ status: "ok", canManage: true, focus: null })
    expect(facts.proof).toMatchObject({ realLeads: 0, proven: false })
    const path = buildSetupJourney(setup, facts)
    expect(path.current).toBe("shop")
    expect(path.stages.map((s) => s.state)).toEqual(["needs_you", "not_yet", "not_yet", "not_yet", "not_yet"])
    const home = await loadOperatingHome()
    expect(home.channels && Object.values(home.channels).map((c) => c.state)).toEqual(["unavailable", "unavailable", "unavailable", "unavailable"])
    expect(home.today).toMatchObject({ total: 0 })

    // Provider-owned columns cannot be claimed from the owner's own session; only the (synthetic) provider evidence moves setup.
    vi.stubEnv("TWILIO_ACCOUNT_SID", "AC_acceptance_only")
    vi.stubEnv("TWILIO_AUTH_TOKEN", "acceptance_only")
    const { createClient } = await import("@/lib/supabase/server")
    const forged = await (await createClient()).from("shops").update({ a2p_status: "approved", a2p_verified_at: new Date().toISOString() }).eq("id", shopId).select("id")
    expect(forged.error !== null || forged.data?.length === 0).toBe(true)
    const texting = async () => (await loadSetupReadiness())!.groups.flatMap((g) => g.steps).find((s) => s.id === "texting")!.state
    expect(await texting()).toBe("not_started")
    expect((await db.from("shops").update({ twilio_phone_number: NUMBER, gradia_number_e164: NUMBER, a2p_status: "approved", a2p_verified_at: new Date().toISOString(), quiet_hours_start: 0, quiet_hours_end: 0 }).eq("id", shopId)).error).toBeNull()
    expect(await texting()).toBe("complete")
    expect((await loadSetupReadiness())!.live.calls).not.toBe("on")
    const menu = await db.from("services").insert({ shop_id: shopId, name: "Ceramic Coating (Demo)", price_cents: 65_000, duration_minutes: 300, base_price_by_size: { sedan: 60_000, truck_suv: 70_000 } })
    expect(menu.error).toBeNull()
  })

  stage("[agent-build] the builder saves an immutable, approval-level agent; a new agent is off and cannot run", async () => {
    const created = await createGradiaAgentIdentity({ name: "Missed lead follow-up" })
    if (!created.ok) throw new Error(created.code)
    agentId = created.agentId
    const form = seedForm(deriveDefinitionKey("Missed lead follow-up", agentId))
    const built = toDefinitionInput({
      ...form,
      job: { roleLabel: "Missed lead follow-up", goal: "Draft a follow-up for new leads nobody has answered.", expectedOutcomes: ["Lead answered"], stopConditions: ["Customer says STOP"] },
      playbook: { id: "missed-lead-follow-up-v1", params: { leadStatus: "new", minimumLeadAgeDays: "2", noInboundWithinDays: "2", cooldownDays: "7", maximumDraftsPerRun: "5" } },
      tools: [{ operation: "sms.followup", maximumMode: "approval" }, { operation: "quote.create", maximumMode: "approval" }],
      schedule: { kind: "interval", everyMinutes: "15" },
    })
    if (!built.ok) throw new Error(JSON.stringify(built.errors))
    const requestId = randomUUID()
    const save = () => saveAgentDefinitionRevision({ agentId, requestId, definition: built.definition, parentRevision: null, expectedLatestRevision: null })
    const saved = await save()
    if (!saved.ok) throw new Error(saved.code)
    revision = saved.revision
    hash = saved.definitionHash
    expect(await save()).toMatchObject({ ok: true, outcome: "replayed", revision })
    expect(await saveAgentDefinitionRevision({ agentId, requestId: randomUUID(), definition: built.definition, parentRevision: null, expectedLatestRevision: null })).toEqual({ ok: false, code: "conflict" })
    expect((await db.from("custom_agents").select("enabled").eq("id", agentId).single()).data).toEqual({ enabled: false })
  })

  stage("[agent-test] the trusted test records governance evidence for this exact revision, and missing policy still blocks activation", async () => {
    const before = await getActivationEligibility(agentId, revision)
    expect(before.status === "ok" && before.data.blockers).toEqual(expect.arrayContaining(["evaluation_required"]))
    expect(await runAgentRevisionEvaluation({ agentId, revision })).toMatchObject({ ok: true, outcome: "recorded", evaluation: { revision, definitionHash: hash, safetyPassed: true, passRate: 1 } })
    expect(await runAgentRevisionEvaluation({ agentId, revision })).toMatchObject({ ok: true, outcome: "replayed" })
    const noPolicy = await getActivationEligibility(agentId, revision)
    expect(noPolicy.status === "ok" && noPolicy.data.eligible).toBe(false)

    const current = await db.from("control_policy_drafts").select("revision").eq("shop_id", shopId).single()
    const draft = await savePolicyDraft({ shopId, expectedRevision: current.data!.revision, definition: initialPolicyDraft() })
    if (!draft.ok) throw new Error(draft.error)
    // A saved draft is not authority; only activating it is.
    const drafted = await getActivationEligibility(agentId, revision)
    expect(drafted.status === "ok" && drafted.data.blockers).toEqual(noPolicy.status === "ok" ? noPolicy.data.blockers : [])
    expect(await activatePolicyDraft({ shopId, revision: draft.revision, expectedActive: null })).toMatchObject({ ok: true })
  })

  stage("[billing-blocked] with billing not set up or not paid, nothing is charged, no Checkout opens, and activation is refused", async () => {
    expect(await getCommercialBillingState()).toMatchObject({ state: "unconfigured", eligibleToActivate: false, checkoutUrl: null })
    expect(await requestFounderPilotCheckoutAction("agents")).toMatchObject({ eligibleToActivate: false, checkoutUrl: null })
    expect((await startSubscriptionCheckout()).ok).toBe(false)
    const activate = () => activateAgentDefinitionRevision({ agentId, revision, expectedHash: hash, expectedPointer: null })
    expect((await activate()).ok).toBe(false)

    enableBillingSandbox()
    expect(await getCommercialBillingState()).toMatchObject({ state: "checkout_required", eligibleToActivate: false, blockingReason: "checkout_required", checkoutUrl: null })
    const eligibility = await getActivationEligibility(agentId, revision)
    expect(eligibility.status === "ok" && eligibility.data.blockers).toEqual(["checkout_required"])
    // A live-shaped key is refused outright.
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_" + "live_AcceptanceFixture0000")
    expect(await getCommercialBillingState()).toMatchObject({ eligibleToActivate: false, blockingReason: "billing_misconfigured" })
    enableBillingSandbox()
    expect((await db.from("custom_agents").select("enabled").eq("id", agentId).single()).data).toEqual({ enabled: false })
    // Agents-off CRM still works for the owner's workspace.
    const lead = await db.from("leads").insert({ shop_id: shopId, customer_name: "Avery Example", phone: "+15555550199", status: "new", created_at: new Date(Date.now() - 3 * 86_400_000).toISOString() }).select("id").single()
    expect(lead.error).toBeNull()
    leadId = lead.data!.id
  })

  stage("[billing-ready] only signed test-mode subscription evidence for this workspace makes billing ready; forged and replayed events do not", async () => {
    const begin = await db.rpc("commercial_checkout_begin", {
      p_shop: shopId, p_actor: ownerId, p_catalog_version: COMMERCIAL_CATALOG_VERSION, p_plan_key: "founder-pilot",
      p_lookup_key: FOUNDER_PILOT_PRICE.lookupKey, p_return_target: "agents", p_fingerprint: "a".repeat(64),
    })
    expect(begin.error).toBeNull()
    sub.attempt = (begin.data as { attempt_id: string }).attempt_id
    expect((await db.rpc("commercial_checkout_bind_customer", { p_shop: shopId, p_actor: ownerId, p_attempt: sub.attempt, p_customer: sub.customer })).error).toBeNull()
    expect((await db.rpc("commercial_checkout_record_session", { p_shop: shopId, p_actor: ownerId, p_attempt: sub.attempt, p_session: sub.session })).error).toBeNull()
    expect(await getCommercialBillingState()).toMatchObject({ eligibleToActivate: false })

    const event = subscriptionEvent("active")
    expect((await signed(event, "whsec_" + "b".repeat(32))).status).toBe(400)
    expect(await getCommercialBillingState()).toMatchObject({ eligibleToActivate: false })
    expect((await signed(event)).status).toBe(200)
    expect((await signed(event)).status).toBe(200)
    expect((await db.from("commercial_webhook_receipts").select("event_id").eq("shop_id", shopId)).data).toHaveLength(1)
    expect(await getCommercialBillingState()).toMatchObject({ state: "active", eligibleToActivate: true, blockingReason: null, checkoutUrl: null, providerMode: "test" })
  })

  stage("[agent-activate] the exact tested revision activates once; a different hash or a second owner cannot", async () => {
    expect((await activateAgentDefinitionRevision({ agentId, revision, expectedHash: "0".repeat(64), expectedPointer: null })).ok).toBe(false)
    const mine = new Map(h.jar)
    h.jar.clear()
    users.push(await signInByOneTimeLink(db, `acceptance-other-${uniq()}@example.test`))
    const other = await saveShop({ name: "Other Shop (Demo)", businessKind: "detailing", timezone: "America/Chicago" })
    if (!other.ok) throw new Error(other.error)
    shops.push(other.shop.id)
    expect((await activateAgentDefinitionRevision({ agentId, revision, expectedHash: hash, expectedPointer: null })).ok).toBe(false)
    expect((await getAgentDetail(agentId)).status).not.toBe("ok")
    h.jar.clear()
    for (const [k, v] of mine) h.jar.set(k, v)

    const eligibility = await getActivationEligibility(agentId, revision)
    expect(eligibility.status === "ok" && [eligibility.data.eligible, eligibility.data.blockers]).toEqual([true, []])
    expect(await activateAgentDefinitionRevision({ agentId, revision, expectedHash: hash, expectedPointer: null })).toEqual({ ok: true, outcome: "activated", revision })
    expect((await db.from("custom_agents").select("enabled").eq("id", agentId).single()).data).toEqual({ enabled: true })
  })

  stage("[staged-approval] the scheduler stages one reviewable draft through the real checks, sends nothing, and the owner's decision is final", async () => {
    expect((await tick(0, null)).status).toBe(401)
    expect((await tick(0, "wrong")).status).toBe(401)
    const mine = async (response: Response) => ((await response.json()) as Tick).outcomes.filter((o) => o.agentId === agentId)
    // Switch off (the default): the active agent's window is recorded as skipped and nothing is staged.
    expect(await mine(await tick())).toMatchObject([{ fired: false, reason: expect.stringContaining("governed execution is not enabled") }])
    expect(await drafts()).toEqual([])

    vi.stubEnv("GRADIA_GOVERNED_MISSED_LEAD_V1", "true")
    expect(await mine(await tick(16))).toMatchObject([{ fired: true }])
    const staged = await drafts()
    expect(staged).toHaveLength(1)
    expect(staged[0]).toMatchObject({ status: "pending", result_id: null, payload: { lead_id: leadId, source: "governed_agent", body: expect.stringContaining("Reply STOP to opt out") } })
    // Same window: already handled. Next window: the open approval is not duplicated.
    expect(await mine(await tick(16))).toMatchObject([{ fired: false }])
    await tick(32)
    expect(await drafts()).toHaveLength(1)
    const home = await loadOperatingHome()
    expect(JSON.stringify(home.attention)).toContain(staged[0].id)
    expect(await rejectFromDashboard(staged[0].id)).toMatchObject({ ok: true })
    expect((await drafts())[0].status).toBe("rejected")
    expect(await approveFromDashboard(staged[0].id)).toEqual({ ok: true, alreadyDecided: true })
    expect((await drafts())[0]).toMatchObject({ status: "rejected", result_id: null })
    expect(h.sends).toBe(0)
  })

  stage("[draft-quote] approving a quote proposal creates one draft priced from the shop's menu, never the proposal, links it to the lead it names, and sends nothing", async () => {
    const propose = async () => {
      const proposed = await db.from("pending_actions").insert({
        shop_id: shopId, action_type: "create_quote", requested_by: ownerId,
        payload: { customer_name: "Jordan Example (Demo)", phone: "+15555550177", car_info: "2022 Ford F-150, black", services: ["Ceramic Coating (Demo)"], notes: "Asked for a written quote.", source: "voice", total_cents: 1, price_cents: 1 },
      }).select("id").single()
      expect(proposed.error).toBeNull()
      return proposed.data!.id as string
    }
    const quotes = async () => (await db.from("quotes").select("id,status,total_cents,subtotal_cents,discount_cents,sent_at,sent_via,created_by,customer_id,vehicle_id").eq("shop_id", shopId).order("created_at")).data!
    const id = await propose()
    expect(await quotes()).toEqual([])

    // The vehicle's size is not known yet, so the menu's base price applies. The proposal's own numbers never do.
    expect(await approveFromDashboard(id)).toEqual({ ok: true, alreadyDecided: false })
    const [quote, ...rest] = await quotes()
    expect(rest).toEqual([])
    expect(quote).toMatchObject({ status: "draft", subtotal_cents: 65_000, discount_cents: 0, total_cents: 65_000, sent_at: null, sent_via: null, created_by: "agent" })
    expect((await db.from("pending_actions").select("status,result_id").eq("id", id).single()).data).toEqual({ status: "approved", result_id: quote.id })
    expect(await approveFromDashboard(id)).toEqual({ ok: true, alreadyDecided: true })
    expect(await quotes()).toHaveLength(1)

    // Pricing is read at approval: once the owner sets the size, the same request uses that size's menu price and the same customer and vehicle.
    const waiting = await propose()
    expect((await db.from("vehicles").update({ size_class: "truck_suv" }).eq("id", quote.vehicle_id)).error).toBeNull()
    expect(await approveFromDashboard(waiting)).toEqual({ ok: true, alreadyDecided: false })
    const all = await quotes()
    expect(all).toHaveLength(2)
    expect(all[1]).toMatchObject({ status: "draft", total_cents: 70_000, sent_at: null, customer_id: quote.customer_id, vehicle_id: quote.vehicle_id })
    expect((await db.from("appointments").select("id").eq("shop_id", shopId)).data).toEqual([])

    // First-lead proof: a real lead (Avery) and two approved drafts for someone else (Jordan) are on file. Not proof.
    const proof = async () => (await loadSetupJourneyFacts()).proof
    expect(await proof()).toMatchObject({ realLeads: 1, proven: false })

    // Lead continuity: a quote proposal that names the lead proposal it came from waits until that lead is saved,
    // then creates its one draft linked both ways. Pipeline, slide-over and decision record all read that draft.
    const stageAction = async (action_type: string, payload: Record<string, unknown>) => {
      const staged = await db.from("pending_actions").insert({ shop_id: shopId, action_type, requested_by: ownerId, payload }).select("id").single()
      expect(staged.error).toBeNull()
      return staged.data!.id as string
    }
    const person = { customer_name: "Riley Example (Demo)", phone: "+15555550188", car_info: "2021 Honda Civic, blue", source: "demo" }
    const leadAction = await stageAction("create_lead", { ...person, pin_notes: "Asked for a written ceramic coating price.", status: "new" })
    const quoteAction = await stageAction("create_quote", { ...person, services: ["Ceramic Coating (Demo)"], notes: "Wants it before the holidays.", lead_action_id: leadAction })
    expect(await approveFromDashboard(quoteAction)).toEqual({ ok: false, error: "Save or drop the lead first. Nothing was created." })
    expect((await db.from("pending_actions").select("status,result_id").eq("id", quoteAction).single()).data).toEqual({ status: "pending", result_id: null })
    expect(await quotes()).toHaveLength(2)
    expect(await approveFromDashboard(leadAction)).toEqual({ ok: true, alreadyDecided: false })
    const leadId = (await db.from("pending_actions").select("result_id").eq("id", leadAction).single()).data!.result_id as string
    expect(await approveFromDashboard(quoteAction)).toEqual({ ok: true, alreadyDecided: false })
    expect(await approveFromDashboard(quoteAction)).toEqual({ ok: true, alreadyDecided: true })
    const added = (await quotes()).filter((q) => !all.some((a) => a.id === q.id))
    expect(added).toHaveLength(1)
    const draft = (await db.from("quotes").select("id,status,lead_id,customer_id,created_by,sent_at,discount_cents").eq("id", added[0].id).single()).data!
    expect(draft).toMatchObject({ status: "draft", lead_id: leadId, created_by: "agent", sent_at: null, discount_cents: 0 })
    expect((await db.from("leads").select("quote_id,customer_id,stage").eq("id", leadId).single()).data).toEqual({ quote_id: draft.id, customer_id: draft.customer_id, stage: "new" })
    expect((await db.from("pending_actions").select("status,result_id").eq("id", quoteAction).single()).data).toEqual({ status: "approved", result_id: draft.id })
    expect((await listPipelineForCurrentShop()).cards.find((c) => c.id === leadId)).toMatchObject({ quoteId: draft.id, quoteStatus: "draft", stage: "new" })
    expect((await getLeadDetail(leadId))?.quote).toMatchObject({ id: draft.id, status: "draft" })
    const decided = (await db.from("pending_actions").select("id,action_type,status,result_id,payload,decided_at").eq("id", quoteAction).single()).data!
    const outcome = await readDecisionOutcome(decided as Parameters<typeof readDecisionOutcome>[0])
    expect(outcome.kind === "result" && outcome.facts).toContain("Linked to the lead for Riley Example (Demo)")

    // The same linked draft is not proof while its proposal is marked demo, and is once it is not.
    expect(await proof()).toMatchObject({ proven: false })
    const unmark = await db.from("pending_actions").update({ payload: { ...(decided.payload as Record<string, unknown>), source: "voice" } }).eq("id", quoteAction)
    expect(unmark.error).toBeNull()
    expect(await proof()).toMatchObject({ proven: true })
    const proveStage = buildSetupJourney((await loadSetupReadiness())!, await loadSetupJourneyFacts()).stages.find((s) => s.id === "prove")
    expect(proveStage?.state).toBe("done")
    // A one-way link (the lead no longer points at the draft) is not proof.
    expect((await db.from("leads").update({ quote_id: null }).eq("id", leadId)).error).toBeNull()
    expect(await proof()).toMatchObject({ proven: false })

    // Where the result has no lead column (a note), only the same customer with exactly one lead counts. The note's
    // record is synthetic because recordInteraction is stubbed in this suite; the reads and RLS are real.
    const note = await db.from("interactions").insert({ shop_id: shopId, customer_id: null, channel: "note", role: "gradia", content: "Prefers mornings." }).select("id").single()
    expect(note.error).toBeNull()
    const noteAction = await stageAction("add_note", { content: "Prefers mornings.", customer_name: null, phone: null })
    expect((await db.from("pending_actions").update({ status: "approved", decided_at: new Date(Date.now() + 60_000).toISOString(), result_id: note.data!.id }).eq("id", noteAction)).error).toBeNull()
    const noteFor = async (customer_id: string | null) => {
      expect((await db.from("interactions").update({ customer_id }).eq("id", note.data!.id)).error).toBeNull()
      return (await proof()).proven
    }
    expect(await noteFor(null)).toBe(false)
    expect(await noteFor(quote.customer_id)).toBe(false)
    expect(await noteFor(draft.customer_id)).toBe(true)
    const second = await db.from("leads").insert({ shop_id: shopId, customer_id: draft.customer_id, customer_name: "Riley Example (Demo)", phone: "+15555550188", status: "new" }).select("id").single()
    expect(second.error).toBeNull()
    expect(await noteFor(draft.customer_id)).toBe(false)
    expect((await db.from("leads").delete().eq("id", second.data!.id)).error).toBeNull()
    expect((await db.from("leads").update({ quote_id: draft.id }).eq("id", leadId)).error).toBeNull()
    expect((await db.from("appointments").select("id").eq("shop_id", shopId)).data).toEqual([])
    expect(await drafts()).toHaveLength(1)
    expect(h.sends).toBe(0)
  })

  stage("[stop-controls] a billing lapse and an owner pause each stop new agent work without deleting the agent or its history", async () => {
    expect((await signed(subscriptionEvent("past_due"))).status).toBe(200)
    expect(await getCommercialBillingState()).toMatchObject({ state: "past_due", eligibleToActivate: false })
    const lapsed = (await (await tick(48)).json()) as Tick
    expect(lapsed.outcomes.find((o) => o.agentId === agentId)).toMatchObject({ fired: false, reason: expect.stringContaining("billing is not active") })
    expect(await drafts()).toHaveLength(1)

    expect((await signed(subscriptionEvent("active"))).status).toBe(200)
    expect(await pauseOrBlockAgentDefinition({ agentId, lifecycle: "paused", reason: "Acceptance hold", expectedPointer: revision })).toMatchObject({ ok: true })
    const paused = (await (await tick(64)).json()) as Tick
    expect(paused.outcomes.filter((o) => o.agentId === agentId && o.fired)).toEqual([])
    const detail = await getAgentDetail(agentId)
    expect(detail.status === "ok" && detail.data.revisions.map((r) => r.revision)).toEqual([revision])
    expect(h.sends).toBe(0)
  })
})
