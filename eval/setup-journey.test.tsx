import { readFileSync } from "node:fs"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { SetupReadinessView } from "@/components/gradia/setup-readiness-view"
import type { AgentSummaryDto } from "@/lib/agent-os/definition-dto"
import { channelReadiness, type ReadinessShop } from "@/lib/channel-readiness"
import {
  buildSetupJourney,
  builderHref,
  countReal,
  isRealLead,
  isRealResult,
  pickFocusAgent,
  type AgentFacts,
  type JourneyFacts,
  type JourneyStageId,
  type ProofFacts,
} from "@/lib/setup-journey"
import { buildSetupReadiness, type SetupFacts, type SetupShop } from "@/lib/setup-readiness"

// ---------- fixtures ----------

const zone = { timezone_confirmed: { zone: "America/Los_Angeles", at: "2026-11-01T17:00:00.000Z" } }
const hours = { calendar: { working_hours: { mon: { open: "09:00", close: "17:00" } } }, ...zone }
const NEW_SHOP = {
  name: "Shop", location: null, timezone: "America/Los_Angeles", settings: {}, voice_config: {}, plan: "free", voice_addon: false, voice_live: false,
  vapi_stale: false, voice_test_called_at: null, vapi_assistant_id: null, vapi_phone_number_id: null, twilio_phone_number: null, gradia_number_e164: null,
  aurinko_access_token_enc: null, aurinko_account_id: null,
} as SetupShop
// Basics on file, no channel, no phone receptionist: the controlled non-voice pilot shape.
const SET_UP = { ...NEW_SHOP, location: "Portland", settings: hours } as SetupShop

function readiness(shop: SetupShop, over: Partial<SetupFacts> = {}) {
  const channels = channelReadiness(
    { a2p_status: "unregistered", a2p_verified_at: null, byo_sms_verified: false, twilio_account_sid_enc: null, twilio_auth_token_enc: null,
      aurinko_subscription_id: null, ...shop } as ReadinessShop,
    { metaPageBindings: 0, configured: { calls: false, texting: false, email: false, meta: false } }
  )
  return buildSetupReadiness({
    shop,
    activeServices: shop === NEW_SHOP ? 0 : 3,
    startingPoint: shop === NEW_SHOP ? { status: "not_started", role: "owner", draft: null } : ({ status: "ready", revision: 1 } as SetupFacts["startingPoint"]),
    channels,
    available: { email: false, calendar: false, sms: false, voice: false, crm: false },
    intake: null,
    ownerPhoneConfirmed: false,
    ...over,
  })
}

const ID = "11111111-1111-4111-8111-111111111111"
const ref = (revision: number, createdAt = "2026-12-01T10:00:00.000Z") => ({ revision, definitionHash: "a".repeat(64), createdAt, parentRevision: null })
function agent(over: Partial<AgentSummaryDto> = {}): AgentSummaryDto {
  return {
    agentId: ID, name: "Missed lead follow-up", governance: "governed", lifecycle: "draft", enabled: false,
    activeRevision: null, latestRevision: null, hasUnactivatedDraft: false, lastConfirmedRun: null, needsReviewCount: 0, ...over,
  }
}
const agents = (focus: AgentSummaryDto | null, focusTest: Extract<AgentFacts, { status: "ok" }>["focusTest"] = null, canManage = true): AgentFacts =>
  ({ status: "ok", canManage, focus, focusTest })
const NO_PROOF: ProofFacts = { realLeads: 0, proven: false, waiting: 0 }
const PROVEN: ProofFacts = { realLeads: 1, proven: true, waiting: 0 }

const configured = agent({ latestRevision: ref(1), hasUnactivatedDraft: true })
const active = agent({ lifecycle: "active", enabled: true, activeRevision: ref(1), latestRevision: ref(1) })

const journey = (shop: SetupShop, facts: JourneyFacts, over: Partial<SetupFacts> = {}) => buildSetupJourney(readiness(shop, over), facts)
const states = (j: ReturnType<typeof buildSetupJourney>) => Object.fromEntries(j.stages.map((s) => [s.id, s.state])) as Record<JourneyStageId, string>

// ---------- derivation ----------

describe("path to a first lead: the five owner states", () => {
  it("a new shop starts at shop setup, with one next action and nothing ahead claimed", () => {
    const j = journey(NEW_SHOP, { agents: agents(null), proof: NO_PROOF })
    expect(j.current).toBe("shop")
    expect(states(j)).toEqual({ shop: "needs_you", configure: "not_yet", test: "not_yet", activate: "not_yet", prove: "not_yet" })
    expect(j.next).toEqual({ label: "Edit shop profile", href: "/onboarding?step=1" })
    expect(j.summary).toBe("Step 1 of 5: set up your shop.")
    // Only the current stage carries a body or an action.
    expect(j.stages.filter((s) => s.action || s.body).map((s) => s.id)).toEqual(["shop"])
  })

  it("partial setup names what is missing and opens the first actionable place", () => {
    const j = journey({ ...SET_UP, settings: zone } as SetupShop, { agents: agents(null), proof: NO_PROOF })
    expect(j.stages[0].detail).toBe("Still to do: hours and services")
    expect(j.next).toEqual({ label: "Set hours", href: "/settings#hours" })
    // Starting point is part of shop setup: later results are measured against it.
    const noBaseline = journey(SET_UP, { agents: agents(null), proof: NO_PROOF }, { startingPoint: { status: "not_started", role: "owner", draft: null } })
    expect(noBaseline.next).toEqual({ label: "Open Starting point", href: "/starting-point" })
  })

  it("shop set up, no agent: create the Gradia Agent; an unsaved agent resumes its builder", () => {
    const none = journey(SET_UP, { agents: agents(null), proof: NO_PROOF })
    expect(none.current).toBe("configure")
    expect(none.next).toEqual({ label: "Create your Gradia Agent", href: "/agents/build" })
    const unsaved = journey(SET_UP, { agents: agents(agent()), proof: NO_PROOF })
    expect(unsaved.stages[1].detail).toBe("Missed lead follow-up has no saved definition yet")
    expect(unsaved.next).toEqual({ label: "Continue building", href: `/agents/build?agent=${ID}` })
  })

  it("configured is not tested: an untested revision opens the builder's test step; a failed test needs attention", () => {
    const untested = journey(SET_UP, { agents: agents(configured, "incomplete"), proof: NO_PROOF })
    expect(states(untested)).toMatchObject({ configure: "done", test: "needs_you", activate: "not_yet" })
    expect(untested.next).toEqual({ label: "Test revision 1", href: builderHref(ID, "test") })
    // Ahead of the current step, nothing is claimed that is not on record: untested is never "tested".
    expect(untested.stages[3].detail).toBe("Available after a passing test")
    const failed = journey(SET_UP, { agents: agents(configured, "attention"), proof: NO_PROOF })
    expect(failed.stages[2]).toMatchObject({ state: "attention", badge: "Needs attention", detail: "Revision 1 did not pass its last test" })
    expect(failed.next).toEqual({ label: "Review the test", href: builderHref(ID, "test") })
  })

  it("fully configured and tested but not active: the next action is the owner's activation review", () => {
    const j = journey(SET_UP, { agents: agents(configured, "complete"), proof: NO_PROOF })
    expect(states(j)).toEqual({ shop: "done", configure: "done", test: "done", activate: "needs_you", prove: "not_yet" })
    expect(j.stages[3].detail).toBe("Revision 1 is tested and not active")
    expect(j.next).toEqual({ label: "Review and activate", href: builderHref(ID, "activate") })
    expect(j.summary).toBe("Step 4 of 5: activate it.")
  })

  it("active without first proof: add a real lead, then review what waits, then act on the pipeline", () => {
    const noLead = journey(SET_UP, { agents: agents(active), proof: NO_PROOF })
    expect(states(noLead)).toMatchObject({ test: "done", activate: "done", prove: "needs_you" })
    expect(noLead.stages[2].detail).toBe("Active revision 1 passed its test before activation")
    expect(noLead.next).toEqual({ label: "Add your first lead", href: "/customers" })
    const waiting = journey(SET_UP, { agents: agents(active), proof: { realLeads: 1, proven: false, waiting: 2 } })
    expect(waiting.stages[4].detail).toBe("A real lead is on file. 2 proposals wait for your decision")
    expect(waiting.next).toEqual({ label: "Review what's waiting", href: "/approvals" })
    const idle = journey(SET_UP, { agents: agents(active), proof: { realLeads: 3, proven: false, waiting: 0 } })
    expect(idle.next).toEqual({ label: "Open your pipeline", href: "/customers" })
    // Approved work that is not tied to the lead is said to be missing, not counted (see setup-journey-proof.test.ts).
    expect(idle.stages[4].detail).toBe("A real lead is on file. No approved next step with a recorded result is linked to it yet")
    expect(idle.stages[4].body).toContain("approved work for another customer, does not count")
    // A lead on file whose approved work could not be fully checked is unknown: not proven, not missing.
    const unchecked = journey(SET_UP, { agents: agents(active), proof: { realLeads: 3, proven: null, waiting: 0 } })
    expect(unchecked.stages[4]).toMatchObject({ state: "unknown", detail: "Leads and approvals could not be fully checked" })
    expect(unchecked.current).toBe("prove")
  })

  it("proven: every stage done, no next action, and the summary says proven on record", () => {
    const j = journey(SET_UP, { agents: agents(active), proof: PROVEN })
    expect(Object.values(states(j))).toEqual(["done", "done", "done", "done", "done"])
    expect(j.current).toBeNull()
    expect(j.next).toBeNull()
    expect(j.summary).toBe("Your first lead workflow is proven on record.")
  })
})

describe("path to a first lead: truthfulness", () => {
  it("unreadable sources are unknown, never done and never the owner's fault", () => {
    const j = journey(SET_UP, { agents: { status: "unavailable" }, proof: { realLeads: null, proven: null, waiting: null } })
    expect(states(j)).toEqual({ shop: "done", configure: "unknown", test: "unknown", activate: "unknown", prove: "unknown" })
    expect(j.next).toEqual({ label: "Open Gradia Agents", href: "/agents" })
    expect(j.stages[1].body).toBe("This could not be read just now. Nothing is assumed done or missing.")
    expect(j.summary).toContain("Nothing is assumed done.")
    // A failed builder read for the followed agent is unknown, not untested.
    expect(journey(SET_UP, { agents: agents(configured, "unavailable"), proof: NO_PROOF }).stages[2].state).toBe("unknown")
  })

  it("stages are separate claims: proof on record does not make an inactive agent active", () => {
    const j = journey(SET_UP, { agents: agents(configured, "complete"), proof: PROVEN })
    expect(states(j)).toMatchObject({ activate: "needs_you", prove: "done" })
    expect(j.current).toBe("activate")
  })

  it("a paused or blocked agent needs attention and points at the agent, not at re-activation", () => {
    const paused = agent({ lifecycle: "paused", activeRevision: ref(2), latestRevision: ref(2) })
    const j = journey(SET_UP, { agents: agents(paused), proof: NO_PROOF })
    expect(j.stages[3]).toMatchObject({ state: "attention", detail: "Paused. Nothing runs until it is activated again" })
    expect(j.next).toEqual({ label: "Open the agent", href: `/agents/${ID}` })
    const blocked = agent({ lifecycle: "blocked", activeRevision: ref(2), latestRevision: ref(2) })
    expect(journey(SET_UP, { agents: agents(blocked), proof: NO_PROOF }).stages[3].detail).toBe("Blocked. Nothing runs until the hold is cleared")
  })

  it("a non-owner is never sent into an owner-only builder action", () => {
    for (const facts of [agents(null, null, false), agents(configured, "incomplete", false), agents(configured, "complete", false)]) {
      const j = journey(SET_UP, { agents: facts, proof: NO_PROOF })
      expect(j.next).toEqual({ label: "Open Gradia Agents", href: "/agents" })
      expect(j.stages.find((s) => s.id === j.current)?.body).toBe("Only the workspace owner can configure, test or activate the Gradia Agent.")
    }
  })

  it("the followed agent: active, then stopped, then most recently saved; legacy agents never count", () => {
    const legacy = agent({ agentId: "legacy", governance: "legacy_unversioned", lifecycle: "legacy_unversioned", enabled: true })
    const older = agent({ agentId: "older", latestRevision: ref(3, "2026-11-01T00:00:00.000Z") })
    const newer = agent({ agentId: "newer", latestRevision: ref(1, "2026-12-02T00:00:00.000Z") })
    const stopped = agent({ agentId: "stopped", lifecycle: "paused", activeRevision: ref(1), latestRevision: ref(1) })
    const live = agent({ agentId: "live", lifecycle: "active", activeRevision: ref(1), latestRevision: ref(2) })
    expect(pickFocusAgent([legacy])).toBeNull()
    expect(pickFocusAgent([legacy, agent({ agentId: "blank" })])?.agentId).toBe("blank")
    expect(pickFocusAgent([older, newer])?.agentId).toBe("newer")
    expect(pickFocusAgent([older, stopped, newer])?.agentId).toBe("stopped")
    expect(pickFocusAgent([older, stopped, live, legacy])?.agentId).toBe("live")
  })

  it("demo work is excluded by explicit markers only, and a full page of demo work is unknown, not zero", () => {
    const m = { demoCustomerIds: new Set(["demo-customer"]) }
    expect(isRealLead({ id: "1", customer_id: null, source: "website", customer_name: "Ada" }, m)).toBe(true)
    expect(isRealLead({ id: "2", customer_id: null, source: "demo", customer_name: "Ada" }, m)).toBe(false)
    expect(isRealLead({ id: "3", customer_id: null, source: null, customer_name: "SMOKE: Ada" }, m)).toBe(false)
    expect(isRealLead({ id: "4", customer_id: "demo-customer", source: null, customer_name: "Ada" }, m)).toBe(false)
    // A name that merely says "Demo" is not a marker; nothing is guessed from names.
    expect(isRealLead({ id: "5", customer_id: null, source: null, customer_name: "Avery (Demo)" }, m)).toBe(true)
    expect(isRealResult({ smoke: null, source: "voice" })).toBe(true)
    expect(isRealResult({ smoke: "true", source: null })).toBe(false)
    expect(isRealResult({ smoke: null, source: "demo" })).toBe(false)
    const demoPage = Array.from({ length: 50 }, (_, i) => ({ id: String(i), customer_id: null, source: "demo", customer_name: "Ada" }))
    expect(countReal(demoPage, (r) => isRealLead(r, m), 50)).toBeNull()
    expect(countReal(demoPage.slice(0, 3), (r) => isRealLead(r, m), 50)).toBe(0)
    expect(countReal(null, () => true, 50)).toBeNull()
  })
})

// ---------- render ----------

describe("Setup page with the path", () => {
  const html = (shop: SetupShop, facts: JourneyFacts) => {
    const setup = readiness(shop)
    return renderToStaticMarkup(createElement(SetupReadinessView, { setup, journey: buildSetupJourney(setup, facts) }))
  }
  const PRIMARY = /bg-primary text-primary-foreground/g

  it.each([
    ["new shop", NEW_SHOP, { agents: agents(null), proof: NO_PROOF }, "/onboarding?step=1"],
    ["configured, not tested", SET_UP, { agents: agents(configured, "incomplete"), proof: NO_PROOF }, `/agents/build?agent=${ID}&amp;step=test`],
    ["tested, not active", SET_UP, { agents: agents(configured, "complete"), proof: NO_PROOF }, `/agents/build?agent=${ID}&amp;step=activate`],
    ["active, no proof", SET_UP, { agents: agents(active), proof: NO_PROOF }, "/customers"],
  ] as const)("%s: exactly one primary action, and it is the current step's", (_name, shop, facts, href) => {
    const out = html(shop, facts)
    expect(out.match(PRIMARY)).toHaveLength(1)
    expect(out).toMatch(new RegExp(`<a class="[^"]*bg-primary text-primary-foreground[^"]*" href="${href.replace(/[?]/g, "\\?")}"`))
    expect(out.match(/aria-current="step"/g)).toHaveLength(1)
  })

  it("proven: no primary action is invented; Home is offered quietly", () => {
    const out = html(SET_UP, { agents: agents(active), proof: PROVEN })
    expect(out.match(PRIMARY)).toBeNull()
    expect(out).toContain('href="/dashboard"')
    expect(out).toContain("Your first lead workflow is proven on record.")
    expect(out).not.toContain('aria-current="step"')
  })

  it("is an ordered, labelled list whose status is icon plus text, and keeps the checklist apart", () => {
    const out = html(SET_UP, { agents: agents(configured, "complete"), proof: NO_PROOF })
    expect(out).toContain('<ol aria-label="Steps to a first lead">')
    expect(out.match(/<li[^>]*data-stage=/g)).toHaveLength(5)
    expect(out).toContain('<span class="sr-only">Step 4: </span>Activate it')
    expect(out).toContain("Approved is not delivered.")
    // The voice checklist is still there, below, and says it does not block the lead path.
    expect(out).toContain("Setup details")
    expect(out).toContain("do not block your first lead")
    expect(out).toContain("Phone receptionist")
    expect(out).not.toMatch(/Delivered|Answering calls|Founder Pilot|\$\d/)
  })
})

// ---------- source locks ----------

describe("path sources and dead-end links", () => {
  const src = (p: string) => readFileSync(p, "utf8")
  it("the loader reads only, through the session seams, and filters demo work by markers", () => {
    const loader = src("src/lib/data/setup-journey.ts")
    expect(loader).toContain('import "server-only"')
    expect(loader).toContain("requireShop()")
    expect(loader).toContain("getAgentsHome()")
    expect(loader).toContain("getBuilderResume(focus.agentId)")
    expect(loader).not.toMatch(/\.(insert|update|upsert|delete)\(|createServiceClient|activateAgent|runAgentRevisionEvaluation|Checkout|fetch\(/)
    expect(loader).toContain('.in("action_type", NEXT_STEP_ACTIONS)')
    expect(loader).toContain('.not("result_id", "is", null)')
    // Every table read is scoped to the active shop.
    const reads = loader.split(/\.from\(/).slice(1)
    expect(reads).toHaveLength(10)
    for (const read of reads) expect(read.slice(0, 320)).toMatch(/\.eq\("shop_id", (shop\.id|shopId)\)/)
  })
  it("the path panel and page view stay server-rendered with no write affordance", () => {
    for (const file of ["src/components/gradia/setup-journey-panel.tsx", "src/components/gradia/setup-readiness-view.tsx"])
      expect(src(file)).not.toMatch(/"use client"|onClick|<form/)
    expect(src("src/app/(dashboard)/setup/page.tsx")).toContain("buildSetupJourney(setup, journeyFacts)")
  })
  it("the pipeline can add a first lead, and activation points at the next step", () => {
    expect(src("src/app/(dashboard)/customers/page.tsx")).toMatch(/tab === "pipeline" \? \([\s\S]{0,160}<AddLeadDialog \/>/)
    expect(src("src/components/agents/definition-builder.tsx")).toMatch(/<GuardedLink href="\/setup"[^>]*>\s*Prove your first lead/)
  })
})
