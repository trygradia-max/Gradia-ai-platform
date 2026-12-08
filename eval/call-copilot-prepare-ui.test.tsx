// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { PrepareResult } from "@/lib/call-review/prepare-result"
import { CALL_ID, detail } from "./_call-copilot-review-fixtures"

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))
const action = vi.hoisted(() => ({ prepareCallProposals: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => nav, usePathname: () => "/calls/copilot" }))
vi.mock("@/app/actions/call-copilot-prepare", () => action)
vi.mock("@/app/actions/call-copilot-review", () => ({ approveCallProposal: vi.fn(), approveSelectedCallProposals: vi.fn(), dismissCallProposal: vi.fn() }))

import { CallReviewDetailView } from "@/components/gradia/call-review/detail-view"
import { PreparePanel } from "@/components/gradia/call-review/prepare-panel"
import { PrepareSlot } from "@/components/gradia/call-review/prepare-slot"
import { CALL_EXTRACTOR_APPROVAL_ENV, CALL_EXTRACTOR_ID, CALL_EXTRACTOR_VERSION } from "@/lib/provider-boundary/call-extractor"
import { STRINGS } from "@/lib/strings"

const s = STRINGS.pages.callReview.prepare
const IDENTITY = `${CALL_EXTRACTOR_ID}@${CALL_EXTRACTOR_VERSION}`
const turnOn = () => {
  vi.stubEnv(CALL_EXTRACTOR_APPROVAL_ENV, CALL_EXTRACTOR_VERSION)
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key")
}
const slot = (d = detail()) => render(<PrepareSlot detail={d} />)
const button = (name: RegExp = /prepare/i) => screen.queryByRole("button", { name })
const run = (over: Partial<ReturnType<typeof detail>["runs"][number]> = {}) => ({ ...detail().runs[0]!, ...over })

beforeEach(() => {
  for (const fn of [...Object.values(nav), ...Object.values(action)]) fn.mockReset()
  vi.unstubAllEnvs()
  vi.stubEnv(CALL_EXTRACTOR_APPROVAL_ENV, "")
  vi.stubEnv("ANTHROPIC_API_KEY", "")
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe("when Prepare proposals is offered", () => {
  it("never to someone who cannot approve (a manager sees nothing at all)", () => {
    turnOn()
    const { container } = slot(detail({ viewer_role: "manager", can_approve: false }))
    expect(container.textContent).toBe("")
  })

  it("not while the extractor is off for this deployment: it says so instead of offering a button", () => {
    slot()
    expect(button()).toBeNull()
    expect(screen.getByRole("note").textContent).toBe(s.offNote)
    vi.stubEnv(CALL_EXTRACTOR_APPROVAL_ENV, `${CALL_EXTRACTOR_VERSION}-old`)
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key")
    cleanup()
    slot()
    expect(screen.getByRole("note").textContent).toBe(s.offNote)
  })

  it("not when consent or capture does not permit reading the call, there is no saved transcript, or it is not current", () => {
    turnOn()
    const base = detail()
    const cases: [ReturnType<typeof detail>, string][] = [
      [detail({ capture: { ...base.capture, derivation_permitted: false } }), s.notPermittedNote],
      [detail({ capture: { ...base.capture, review_permitted: false, review_denied_reason: "consent_declined" } }), s.notPermittedNote],
      [detail({ evidence: { ...base.evidence, selected: null } }), s.noEvidenceNote],
      [detail({ evidence: { ...base.evidence, selected: { ...base.evidence.selected!, current: false, not_current_reason: "evidence_changed" } } }), s.staleNote],
      [detail({ evidence: { ...base.evidence, selected: { ...base.evidence.selected!, is_latest: false } } }), s.staleNote],
    ]
    for (const [d, note] of cases) {
      slot(d)
      expect(button()).toBeNull()
      expect(screen.getByRole("note").textContent).toBe(note)
      cleanup()
    }
  })

  it("not again after this exact extractor's reading of this transcript ended with an unknown outcome", () => {
    turnOn()
    slot(detail({ runs: [run({ status: "unknown_outcome", failure_code: "provider_timeout", extractor: IDENTITY, proposal_count: 0 })] }))
    expect(button()).toBeNull()
    expect(screen.getByRole("note").textContent).toBe(s.unknownNote)
    cleanup()
    // a different extractor's, or an older transcript's, unknown outcome does not block this one
    slot(detail({ runs: [run({ status: "unknown_outcome", extractor: "fixture@1" }), run({ status: "unknown_outcome", extractor: IDENTITY, revision: 0 })] }))
    expect(button(/^prepare proposals$/i)).toBeTruthy()
  })

  it("is the page's primary action only while nothing is proposed yet, and says so plainly", () => {
    turnOn()
    slot(detail({ proposals: [], proposals_total: 0, runs: [] }))
    const primary = button(/^prepare proposals$/i)!
    expect(primary.className).toMatch(/\bbg-primary\b/)
    expect(screen.getByText(s.hint)).toBeTruthy()
    expect(screen.queryByText(s.partialHint)).toBeNull()
    cleanup()
    slot()
    const secondary = button(/^prepare again$/i)!
    expect(secondary.className).not.toMatch(/\bbg-primary\b/)
    expect(secondary.className).toMatch(/\bborder-input\b/)
  })

  it("keeps the partial-transcript label next to the button", () => {
    turnOn()
    const base = detail()
    slot(detail({ evidence: { ...base.evidence, selected: { ...base.evidence.selected!, coverage_status: "partial", coverage_reasons: ["gap"] } } }))
    expect(screen.getByText(s.partialHint)).toBeTruthy()
  })

  it("sits in the evidence section of the owner review, and the detail view renders no Prepare control by itself", () => {
    turnOn()
    const d = detail()
    const { unmount } = render(<CallReviewDetailView detail={d} checkedAt="2026-11-20T15:30:00Z" prepare={<PrepareSlot detail={d} />} />)
    const evidence = screen.getByRole("region", { name: /evidence and gaps/i })
    expect(within(evidence).getByRole("button", { name: /prepare again/i })).toBeTruthy()
    unmount()
    render(<CallReviewDetailView detail={d} checkedAt="2026-11-20T15:30:00Z" />)
    expect(button()).toBeNull()
  })
})

describe("what pressing it does", () => {
  const panel = () => render(<PreparePanel callId={CALL_ID} note={null} label={s.button} primary partial={false} />)
  const done: PrepareResult = { ok: true, tone: "good", message: s.prepared(3), notes: [s.reused] }

  it("sends only the call id, shows that it is working, then reports exactly what the server answered", async () => {
    let answer!: (r: PrepareResult) => void
    action.prepareCallProposals.mockReturnValue(new Promise<PrepareResult>((r) => { answer = r }))
    panel()
    await userEvent.click(button(/^prepare proposals$/i)!)
    expect(action.prepareCallProposals).toHaveBeenCalledTimes(1)
    expect(action.prepareCallProposals.mock.calls[0]).toEqual([{ callId: CALL_ID }])
    const busy = await screen.findByRole("button", { name: s.preparing })
    expect((busy as HTMLButtonElement).disabled).toBe(true)
    expect(busy.getAttribute("aria-busy")).toBe("true")
    // nothing is claimed before the server answers
    expect(screen.queryByRole("status")).toBeNull()
    answer(done)
    const status = await screen.findByRole("status")
    expect(status.textContent).toContain(s.prepared(3))
    expect(status.textContent).toContain(s.reused)
    await waitFor(() =>
      expect((button(/^prepare proposals$/i) as HTMLButtonElement | null)?.disabled).toBe(false)
    )
  })

  it("a failure is an alert with the server's words, and nothing is retried on its own", async () => {
    action.prepareCallProposals.mockResolvedValue({ ok: false, tone: "bad", message: s.unknownOutcome, notes: [] })
    panel()
    await userEvent.click(button(/^prepare proposals$/i)!)
    expect((await screen.findByRole("alert")).textContent).toBe(s.unknownOutcome)
    await new Promise((r) => setTimeout(r, 20))
    expect(action.prepareCallProposals).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("a request that never answered is reported as not finished, never as success", async () => {
    action.prepareCallProposals.mockRejectedValue(new Error("network"))
    panel()
    await userEvent.click(button(/^prepare proposals$/i)!)
    expect((await screen.findByRole("alert")).textContent).toBe(s.notFinished)
    await waitFor(() => expect(action.prepareCallProposals).toHaveBeenCalledTimes(1))
  })

  it("with a note there is no button to press", () => {
    render(<PreparePanel callId={CALL_ID} note={s.staleNote} label={s.button} primary partial={false} />)
    expect(button()).toBeNull()
    expect(screen.getByRole("note").textContent).toBe(s.staleNote)
  })
})
