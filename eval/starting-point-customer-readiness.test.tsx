// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { BaselineReadResult, StartingPointDto } from "@/lib/onboarding-baseline/dto"
import { buildStartingPoint } from "@/lib/onboarding-baseline/report"
import { validAnswers } from "./_baseline-fixtures"

/**
 * Customer-readiness slice for the Starting point: step sequencing and legacy deep links, the delegated
 * manager's entry point and truthful role copy, and an owner seeing a manager-prepared draft. The quiz,
 * unknown-vs-zero, draft/resume, submit-outcome and accessibility contracts live in the existing
 * starting-point-* and onboarding-baseline-* suites; this file covers only what they did not.
 */

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))
const actions = vi.hoisted(() => ({ saveBaselineDraft: vi.fn(), submitBaselineAssessment: vi.fn(), getBaselineStartingPoint: vi.fn() }))
const team = vi.hoisted(() => ({ owned: null as { id: string; name: string } | null, workspaces: [] as unknown[] }))
vi.mock("next/navigation", () => ({ useRouter: () => nav }))
vi.mock("@/app/actions/onboarding-baseline", () => actions)
vi.mock("@/lib/shop", () => ({ requireUser: vi.fn(async () => ({ id: "user-1" })), getOptionalShop: vi.fn(async () => team.owned) }))
vi.mock("@/lib/data/operations-queue", () => ({ loadOperationsOverviewForWorkspace: vi.fn(async () => null) }))
vi.mock("@/components/gradia/team-chrome", () => ({ TeamChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/components/gradia/operations-overview", () => ({ OperationsOverviewBrief: () => null }))
vi.mock("@/app/team/team-panel", () => ({ TeamPanel: () => <div>team panel</div>, AcceptInvitation: () => null }))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    // Every table read resolves empty; only team_workspaces matters for these tests.
    const chain: Record<string, unknown> = {}
    for (const m of ["select", "eq", "order", "limit", "gte", "lt", "not"]) chain[m] = () => chain
    chain.then = (ok: (v: unknown) => unknown) => ok({ data: [], error: null })
    return {
      from: () => chain,
      rpc: (name: string) => Promise.resolve(name === "team_workspaces" ? { data: team.workspaces, error: null } : { data: [], error: null }),
    }
  },
}))

import TeamPage from "@/app/team/page"
import { StartingPointExperience } from "@/components/gradia/starting-point/starting-point-experience"
import { StartingPointStatusCard } from "@/components/gradia/starting-point/starting-point-status-card"
import { WIZARD_STEP_ORDER, wizardSteps, resolveInitialWizardStep } from "@/lib/onboarding"
import { delegatedBaselineWorkspace, type TeamCapability, type TeamRole, type TeamWorkspace } from "@/lib/team-permissions"

const SHOP_A = "11111111-1111-4111-8111-111111111111"
const SHOP_B = "22222222-2222-4222-8222-222222222222"
const ws = (id: string, name: string, role: TeamRole, capabilities: string[]): TeamWorkspace => ({ id, name, role, capabilities: capabilities as TeamCapability[], location_id: id })

const read = (over: Partial<BaselineReadResult> = {}): BaselineReadResult => ({
  role: "owner", pointer: { revision: 1, advanced_at: "2026-11-18T00:00:00Z" }, measurements: [], draft: null,
  revision: { revision: 1, catalog_version: "baseline.v1", answers: validAnswers(), reporting_period_start: "2026-08-20", reporting_period_end: "2026-11-17", supersedes_revision: null, submitted_at: "2026-11-18T15:00:00Z" },
  ...over,
})
const ready = (over: Partial<BaselineReadResult> = {}): StartingPointDto => buildStartingPoint(read(over))
const notStarted = (role: "owner" | "manager", draft: BaselineReadResult["draft"] = null): StartingPointDto =>
  buildStartingPoint({ role, pointer: null, revision: null, measurements: [], draft })
const draftBy = (who: "owner" | "manager", answers: Record<string, unknown> = { active_operators: { state: "value", value: 3, unit: "count" } }) => ({
  draft_version: 2, catalog_version: "baseline.v1", answers, updated_by_role: who, updated_at: "2026-11-18T10:00:00Z",
})

beforeEach(() => {
  for (const fn of [...Object.values(nav), ...Object.values(actions)]) fn.mockReset()
  team.owned = null
  team.workspaces = []
})
afterEach(cleanup)

describe("wizard sequencing and legacy deep links", () => {
  const shop = { twilio_phone_number: null, settings: { onboarding_step: 4 } } // saved under the earlier order
  const at = (stepParam: string | undefined, over: Partial<{ shop: typeof shop | null; startFresh: boolean }> = {}) =>
    resolveInitialWizardStep({ stepParam, shop: "shop" in over ? (over.shop ?? null) : shop, startFresh: over.startFresh ?? false })

  it("puts the calendar, prices, hours, customers and leads after the shop profile", () => {
    expect(WIZARD_STEP_ORDER).toEqual([1, 5, 8, 9, 6, 7])
    expect(wizardSteps(false)).toEqual([1, 5, 8, 9, 7]) // importing needs a package; without one that step is a dead end
  })
  it("opens the newer steps by name, so the older numbers keep their meaning", () => {
    expect([at("calendar"), at("prices"), at("hours"), at("customers"), at("leads")]).toEqual([5, 8, 9, 6, 7])
    expect(at("toString")).toBe(5) // not a step name
  })
  it("opens stable step ids directly", () => {
    expect([at("1"), at("2"), at("3"), at("4")]).toEqual([1, 2, 3, 4])
  })
  it("keeps the six-step wizard's links: step 5 is the number and step 6 phone help", () => {
    expect(at("5")).toBe(2)
    expect(at("6")).toBe(3)
  })
  it("resumes the saved place for a missing, junk or out-of-range step", () => {
    for (const p of [undefined, "", "abc", "0", "7", "-1", "4abc", "2.5"]) expect(at(p)).toBe(5)
    // A repeated ?step= arrives as an array: resume the saved place rather than throw.
    expect(resolveInitialWizardStep({ stepParam: ["2", "5"], shop, startFresh: false })).toBe(5)
    expect(at("9", { shop: { twilio_phone_number: null, settings: {} } as never })).toBe(5) // no saved place
  })
  it("never skips shop creation: no shop or a new-shop start opens the business profile", () => {
    expect(at("4", { shop: null })).toBe(1)
    expect(at("6", { startFresh: true })).toBe(1)
    expect(at(undefined, { shop: null })).toBe(1)
  })
})

describe("delegated manager addressing", () => {
  it("picks only an active manager holding baseline.draft, in team_workspaces order", () => {
    expect(delegatedBaselineWorkspace([ws(SHOP_A, "A", "staff", ["baseline.draft"]), ws(SHOP_B, "B", "manager", ["crm.read"])])).toBeUndefined()
    expect(delegatedBaselineWorkspace([ws(SHOP_A, "A", "manager", ["crm.read"]), ws(SHOP_B, "B", "manager", ["baseline.draft"])])?.id).toBe(SHOP_B)
    expect(delegatedBaselineWorkspace([ws(SHOP_A, "A", "manager", ["baseline.draft"]), ws(SHOP_B, "B", "manager", ["baseline.draft"])])?.id).toBe(SHOP_A)
    expect(delegatedBaselineWorkspace([ws(SHOP_A, "A", "owner", ["baseline.draft"])])).toBeUndefined()
  })
  it("the action seam and the Team home share the one addressing rule", async () => {
    const { readFileSync } = await import("node:fs")
    for (const f of ["src/app/actions/onboarding-baseline.ts", "src/app/team/page.tsx"])
      expect(readFileSync(f, "utf8")).toContain("delegatedBaselineWorkspace(")
  })
})

describe("Team home: the manager's way into the Starting point", () => {
  const page = async (shop?: string) => renderToStaticMarkup(await TeamPage({ searchParams: Promise.resolve(shop ? { shop } : {}) }))
  const LINK = /Prepare the starting point draft for/

  it("links a delegated manager who owns no shop, naming the shop and that the owner submits", async () => {
    team.workspaces = [ws(SHOP_A, "North Shore", "manager", ["crm.read", "baseline.draft"])]
    const out = await page()
    expect(out).toContain("Prepare the starting point draft for North Shore")
    expect(out).toContain('href="/starting-point"')
    expect(out).toContain("The owner reviews and submits it")
  })
  it.each([
    ["a manager without the grant", [ws(SHOP_A, "North Shore", "manager", ["crm.read"])]],
    ["staff, even holding the grant string", [ws(SHOP_A, "North Shore", "staff", ["baseline.draft"])]],
    ["no membership", []],
  ])("offers nothing to %s", async (_n, workspaces) => {
    team.workspaces = workspaces
    expect(await page()).not.toMatch(LINK)
  })
  it("offers nothing when the session owns a shop, because the action would address that shop instead", async () => {
    team.owned = { id: SHOP_B, name: "Own Shop" }
    team.workspaces = [ws(SHOP_A, "North Shore", "manager", ["baseline.draft"])]
    expect(await page()).not.toMatch(LINK)
  })
  it("offers it only on the workspace the action addresses when a manager has two delegated shops", async () => {
    team.workspaces = [ws(SHOP_A, "North Shore", "manager", ["baseline.draft"]), ws(SHOP_B, "South Bay", "manager", ["baseline.draft"])]
    expect(await page(SHOP_A)).toContain("Prepare the starting point draft for North Shore")
    const other = await page(SHOP_B)
    expect(other).not.toMatch(LINK)
  })
})

describe("truthful role copy", () => {
  it("tells a manager up front that only the owner saves the starting point", () => {
    render(<StartingPointExperience mode="page" initial={notStarted("manager")} />)
    expect(screen.getByText(/only the shop owner can save the starting point\. you can prepare the answers as a draft/i)).toBeTruthy()
    cleanup()
    render(<StartingPointExperience mode="page" initial={notStarted("owner")} />)
    expect(screen.queryByText(/you can prepare the answers as a draft/i)).toBeNull()
  })

  it("never offers a manager 'Update starting point' or claims they save a revision", async () => {
    const user = userEvent.setup()
    render(<StartingPointExperience mode="page" initial={ready({ role: "manager" })} />)
    expect(screen.queryByRole("button", { name: /update starting point/i })).toBeNull()
    expect(screen.queryByText(/updating saves a new revision/i)).toBeNull()
    expect(screen.getByText(/only the owner can save a new revision/i)).toBeTruthy()
    await user.click(screen.getByRole("button", { name: /prepare an update draft/i }))
    expect(screen.getByRole("heading", { level: 2, name: /review your starting point/i })).toBeTruthy()
    expect(screen.getByRole("button", { name: /save draft for the owner/i })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /^save starting point$/i })).toBeNull()
  })

  it("sends a manager who finishes later to the Team home, and an owner to Home", async () => {
    const user = userEvent.setup()
    render(<StartingPointExperience mode="page" initial={notStarted("manager")} startInQuiz />)
    await user.click(screen.getByRole("button", { name: /save and finish later/i }))
    expect(nav.push).toHaveBeenCalledWith("/team")
    expect(actions.saveBaselineDraft).not.toHaveBeenCalled() // nothing typed, nothing written
    cleanup()
    nav.push.mockReset()
    render(<StartingPointExperience mode="page" initial={notStarted("owner")} startInQuiz />)
    await user.click(screen.getByRole("button", { name: /save and finish later/i }))
    expect(nav.push).toHaveBeenCalledWith("/dashboard")
  })

  it("tells the owner when a manager prepared the draft, and lets them review and submit it", async () => {
    const user = userEvent.setup()
    actions.submitBaselineAssessment.mockResolvedValue({ ok: true, data: { revision: 1, kind: "submitted", supersedesRevision: null } })
    actions.getBaselineStartingPoint.mockResolvedValue(ready())
    render(<StartingPointExperience mode="page" initial={notStarted("owner", draftBy("manager", validAnswers()))} />)
    expect(screen.getByText(/a manager prepared answers for you/i)).toBeTruthy()
    expect(screen.queryByText(/answers you saved earlier/i)).toBeNull()
    await user.click(screen.getByRole("button", { name: /continue where you left off/i }))
    // Every required answer is on the draft, so the owner lands on Review with the owner's submit.
    await user.click(screen.getByRole("button", { name: /^save starting point$/i }))
    expect(actions.submitBaselineAssessment).toHaveBeenCalledWith({ answers: validAnswers(), expectedBaseline: null, expectedDraftVersion: 2 })
  })

  it("names a manager-prepared update draft next to the owner's saved report", () => {
    render(<StartingPointExperience mode="page" initial={ready({ draft: draftBy("manager", validAnswers()) })} />)
    expect(screen.getByText(/a manager prepared an update draft for you to review and submit/i)).toBeTruthy()
    expect(screen.getByRole("button", { name: /review the draft/i })).toBeTruthy()
    cleanup()
    render(<StartingPointExperience mode="page" initial={ready({ draft: draftBy("owner", validAnswers()) })} />)
    expect(screen.getByText(/unfinished update saved as a draft/i)).toBeTruthy()
    cleanup()
    render(<StartingPointExperience mode="page" initial={ready({ role: "manager", draft: draftBy("manager", validAnswers()) })} />)
    expect(screen.getByText(/an update draft is saved for the owner to review/i)).toBeTruthy()
  })
})

describe("status card on Home and Settings", () => {
  const card = (dto: StartingPointDto) => renderToStaticMarkup(<StartingPointStatusCard dto={dto} />)
  it("says a pending update draft leaves the saved revision unchanged", () => {
    expect(card(ready({ draft: draftBy("manager", validAnswers()) }))).toContain("The saved revision is unchanged until you submit")
    expect(card(ready())).not.toContain("update draft")
  })
  it("tells the owner a manager prepared the first draft", () => {
    expect(card(notStarted("owner", draftBy("manager")))).toContain("A manager prepared a draft for you to review and submit")
    expect(card(notStarted("owner", draftBy("owner")))).toContain("You have a saved draft")
  })
})
