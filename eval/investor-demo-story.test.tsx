// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The investor / first-owner story, as the owner sees it:
 * new lead -> context -> what Gradia proposes -> approval -> draft quote -> result.
 * Each block was a confirmed blocker in the 2026-12-01 browser walk of 479daa7.
 */

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))
const actions = vi.hoisted(() => ({
  approveFromDashboard: vi.fn(),
  approveWithConflictOverride: vi.fn(),
  rejectFromDashboard: vi.fn(),
  undoRejectFromDashboard: vi.fn(),
}))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => nav, usePathname: () => "/approvals" }))
vi.mock("@/app/actions/approvals", () => actions)
vi.mock("sonner", () => ({ toast }))

import { ApprovalsList } from "@/components/gradia/approvals-list"
import { DecidedRecord } from "@/components/gradia/decided-record"
import { ProposalFacts } from "@/components/gradia/proposal-details"
import { ProposalReview } from "@/components/gradia/proposal-review"
import type { QuotePreview } from "@/lib/data/proposal-context"
import { buildAttention } from "@/lib/operating-home"
import type { OperationsQueuePage } from "@/lib/operations-queue-reader"
import { hasProposalEditor, proposalNote } from "@/lib/proposal-view"
import { matchMenuServices } from "@/lib/quotes"
import { STRINGS } from "@/lib/strings"
import type { PendingActionRow, PendingActionType } from "@/lib/types/database"
import { matchCustomerVehicle } from "@/lib/vehicles"

const TYPES: PendingActionType[] = [
  "update_customer", "resolve_customer", "record_interaction", "create_lead", "add_note",
  "book_appointment", "reschedule_appointment", "cancel_appointment", "send_sms", "send_email", "create_quote",
]
const A = STRINGS.pages.approvals
const AT = "2026-12-01T20:00:00Z"
const row = (id: string, action_type: PendingActionType, payload: Record<string, unknown>): PendingActionRow => ({
  id, shop_id: "shop", action_type, payload, status: "pending", requested_by: "owner", decided_at: null,
  decided_by_slack: null, decided_by_user: null, result_id: null, slack_channel: null, slack_message_ts: null,
  created_at: AT, updated_at: AT,
})
const quoteItem = row("q1", "create_quote", {
  customer_name: "Ada Rivera (Demo)", phone: "+15550000101", car_info: "2022 Tesla Model Y, white",
  services: ["Ceramic Coating (Demo)"], notes: "Wants it done before the holidays.",
})
const preview: QuotePreview = { lines: [{ name: "Ceramic Coating (Demo)", cents: 70000 }], totalCents: 70000, size: "Truck / SUV", unmatched: [] }

beforeEach(() => {
  for (const fn of [...Object.values(nav), ...Object.values(actions), toast.success, toast.error, toast.message]) fn.mockReset()
})
afterEach(cleanup)

describe("approving says what it does, and only a message is ever 'sent'", () => {
  it("every proposal type has its own button, result, review and decision copy", () => {
    for (const t of TYPES) {
      for (const copy of [A.cta[t], A.done[t], A.review.kind[t], A.decided.done[t], STRINGS.pages.home.attention.proposal[t]]) {
        expect(copy, t).toBeTruthy()
        expect(copy, t).not.toMatch(/!/)
      }
      const message = t === "send_sms" || t === "send_email"
      if (!message) {
        expect(A.cta[t], t).not.toMatch(/\bsend\b/i)
        // The only "sent" a non-message result may contain is a denial.
        expect(A.done[t].replace("Nothing was sent.", ""), t).not.toMatch(/\bsent\b|on its way/i)
      }
    }
    expect(A.cta.create_quote).toBe("Create draft quote")
    expect(A.done.create_quote).toBe("Draft quote created. Nothing was sent.")
    expect(A.itemsNeedReview(2)).toBe("2 items need your review.")
  })

  it("a draft-quote card shows the service, today's menu price, why, and what approving does; its button never says Send", async () => {
    render(<ApprovalsList items={[quoteItem]} reasons={{ q1: "Staged a draft quote because Ada asked what ceramic coating costs." }} previews={{ q1: preview }} />)
    expect(screen.getByText("Ceramic Coating (Demo)")).toBeTruthy()
    expect(screen.getByText("$700")).toBeTruthy()
    expect(screen.getByText(A.quote.priceToday("Truck / SUV"))).toBeTruthy()
    expect(screen.getByText(/because Ada asked what ceramic coating costs/)).toBeTruthy()
    expect(screen.getByText(STRINGS.help.approvals.create_quote)).toBeTruthy()
    expect(screen.queryByRole("button", { name: /send it/i })).toBeNull()
    // No editor exists for a quote: the card offers a review, not a "Tweak it" that dead-ends.
    expect(screen.getByRole("link", { name: /review details/i }).getAttribute("href")).toBe("/approvals/q1")
    expect(screen.queryByRole("link", { name: /tweak it/i })).toBeNull()

    actions.approveFromDashboard.mockResolvedValue({ ok: true, alreadyDecided: false })
    await userEvent.click(screen.getByRole("button", { name: "Create draft quote" }))
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    const [message, options] = toast.success.mock.calls[0]
    expect(message).toBe("Draft quote created. Nothing was sent.")
    options.action.onClick()
    expect(nav.push).toHaveBeenCalledWith("/approvals/q1")
  })

  it("without a preview the card says the price comes from the menu at approval, and never invents one", () => {
    render(<ApprovalsList items={[quoteItem]} />)
    expect(screen.getByText(A.quote.pricedOnApproval)).toBeTruthy()
    expect(screen.queryByText(/\$\d/)).toBeNull()
    expect(screen.queryByText(/^Why:/)).toBeNull()
  })

  it("a lead saved from the queue is reported as saved, not sent", async () => {
    render(<ApprovalsList items={[row("l1", "create_lead", { customer_name: "Ada Rivera (Demo)", phone: "+15550000101", status: "new" })]} />)
    actions.approveFromDashboard.mockResolvedValue({ ok: true, alreadyDecided: false })
    await userEvent.click(screen.getByRole("button", { name: "Save the lead" }))
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(toast.success.mock.calls[0][0]).toBe("Lead saved. Nothing was sent.")
  })
})

describe("a proposal with no editor is reviewed as shown, and the result follows on the same page", () => {
  it("only types with an editor are offered one", () => {
    expect(TYPES.filter(hasProposalEditor).sort()).toEqual(["add_note", "book_appointment", "create_lead", "send_email", "send_sms"])
  })

  it("the review lists the quote's services and preview price, and approving refreshes into the decided record", async () => {
    actions.approveFromDashboard.mockResolvedValue({ ok: true, alreadyDecided: false })
    render(
      <ProposalReview id="q1" actionType="create_quote">
        <ProposalFacts item={quoteItem} preview={preview} zone="America/Los_Angeles" />
      </ProposalReview>
    )
    expect(screen.getByText("2022 Tesla Model Y, white")).toBeTruthy()
    expect(screen.getByText("$700")).toBeTruthy()
    await userEvent.click(screen.getByRole("button", { name: "Create draft quote" }))
    await waitFor(() => expect(nav.refresh).toHaveBeenCalled())
    expect(actions.approveFromDashboard).toHaveBeenCalledWith("q1")
    expect(toast.success).toHaveBeenCalledWith("Draft quote created. Nothing was sent.")
  })

  it("a refused approval stays on the review and says why", async () => {
    actions.approveFromDashboard.mockResolvedValue({ ok: false, error: "This action requires owner approval." })
    render(<ProposalReview id="q1" actionType="create_quote"><p>facts</p></ProposalReview>)
    await userEvent.click(screen.getByRole("button", { name: "Create draft quote" }))
    expect((await screen.findByRole("alert")).textContent).toBe("This action requires owner approval.")
    expect(nav.refresh).not.toHaveBeenCalled()
  })

  it("the decided record shows what was produced and opens it; a drop and an unconfirmed approval say so", () => {
    const result = renderToStaticMarkup(createElement(DecidedRecord, {
      kindLabel: "Draft quote",
      outcome: { kind: "result", decidedAt: "Dec 1, 3:34 PM", title: "Draft quote created", facts: ["$700", "Draft, not sent"], links: [{ label: "Open customer record", href: "/customers/c1" }], note: null },
    }))
    expect(result).toContain("Draft quote created")
    expect(result).toContain("$700 · Draft, not sent")
    expect(result).toContain('href="/customers/c1"')
    const dropped = renderToStaticMarkup(createElement(DecidedRecord, { kindLabel: "Lead", outcome: { kind: "dropped", decidedAt: null } }))
    expect(dropped).toContain(A.decided.droppedBody)
    expect(dropped).not.toMatch(/gone for good/)
    const unconfirmed = renderToStaticMarkup(createElement(DecidedRecord, { kindLabel: "Lead", outcome: { kind: "unconfirmed", decidedAt: null } }))
    expect(unconfirmed).toContain('role="alert"')
    expect(unconfirmed).not.toMatch(/nothing more for us to do/)
  })
})

describe("Home says why each item matters and what Gradia proposes, from stored facts only", () => {
  const page = (ids: [string, PendingActionType][]): OperationsQueuePage => ({
    status: "ready", hasMore: false, observedAt: AT, nextCursor: null,
    countsInLoadedWindow: { needsReview: ids.length, outcomeUnconfirmed: 0 },
    items: ids.map(([id, actionType]) => ({
      workKey: `pending_action:${id}`, state: "needs_review" as const, observedAt: AT,
      sources: [{ kind: "pending_action" as const, id, actionType, href: `/approvals/${id}` }],
    })),
  })
  const actionsById = new Map([
    ["q1", { id: "q1", action_type: "create_quote" as const, status: "pending" as const, payload: quoteItem.payload }],
    ["l1", { id: "l1", action_type: "create_lead" as const, status: "pending" as const, payload: { customer_name: "Ada Rivera (Demo)", pin_notes: "Asked by text about ceramic." } }],
    ["s1", { id: "s1", action_type: "send_sms" as const, status: "pending" as const, payload: { customer_name: "Bo" } }],
  ])

  it("the decision log is the 'why'; a stored note is labelled as a note; nothing is generated", () => {
    const view = buildAttention(page([["q1", "create_quote"], ["l1", "create_lead"], ["s1", "send_sms"]]), actionsById, "UTC", new Map([["q1", "Staged a draft quote because Ada asked."]]))
    if (view.status !== "ready") throw new Error("ready expected")
    const by = Object.fromEntries(view.items.map((i) => [i.key.replace("pending_action:", ""), i]))
    expect(by.q1.why).toEqual({ label: "Why", text: "Staged a draft quote because Ada asked." })
    expect(by.l1.why).toEqual({ label: "Noted", text: "Asked by text about ceramic." })
    expect(by.s1.why).toBeNull()
    expect(by.q1.next).toEqual({ label: "Gradia proposes", text: "Draft a quote for Ceramic Coating (Demo), priced from your menu. Nothing is sent." })
    expect(by.q1.detail).toContain("Ceramic Coating (Demo)")
    expect(by.l1.next?.text).toBe(STRINGS.pages.home.attention.proposal.create_lead)
  })

  it("an unread decision log or payload never produces a why line", () => {
    const view = buildAttention(page([["q1", "create_quote"]]), null, "UTC", null)
    if (view.status !== "ready") throw new Error("ready expected")
    expect(view.items[0].why).toBeNull()
    expect(view.items[0].next?.text).toBe(STRINGS.pages.home.attention.proposal.create_quote)
  })

  it("notes come only from the proposal's own written fields", () => {
    expect(proposalNote("create_quote", { notes: "  Before the  holidays " })).toBe("Before the holidays")
    expect(proposalNote("send_sms", { reason: "Booking confirmation", body: "Hi" })).toBe("Booking confirmation")
    expect(proposalNote("update_customer", { changes: { name: "X" } })).toBeNull()
  })
})

describe("the preview prices with the executor's own rules", () => {
  it("menu matching is the executor's: case-insensitive, exact or contained", () => {
    const menu = [{ name: "Ceramic Coating (Demo)" }, { name: "Full Interior Detail (Demo)" }, { name: "Wash" }]
    expect(matchMenuServices(menu, ["ceramic coating (demo)"]).matched.map((s) => s.name)).toEqual(["Ceramic Coating (Demo)"])
    expect(matchMenuServices(menu, [" interior "]).matched.map((s) => s.name)).toEqual(["Full Interior Detail (Demo)"])
    expect(matchMenuServices(menu, ["Paint correction"]).matched).toEqual([])
    expect(matchMenuServices(menu, null)).toEqual({ matched: [], wanted: [] })
  })

  it("the vehicle a car string means is the executor's match: same make/model/year, make-less means the primary", () => {
    const y = { id: "y", customer_id: "c", year: 2022, make: "Tesla", model: "Model Y", color: "White", size_class: "truck_suv" as const }
    const civic = { id: "c2", customer_id: "c", year: 2015, make: "Honda", model: "Civic", color: null, size_class: "sedan" as const }
    const v = (make: string | null, model: string | null, year: number | null, color: string | null = null) => ({ make, model, year, color })
    expect(matchCustomerVehicle([y, civic], v("Tesla", "Model Y", 2022))?.id).toBe("y")
    expect(matchCustomerVehicle([y, civic], v("Tesla", "Model Y", 2021))).toBeNull()
    expect(matchCustomerVehicle([y, civic], v(null, null, null, "Black"))?.id).toBe("y")
    expect(matchCustomerVehicle([y], v(null, null, null))).toBeNull()
  })

  it("the executor and the preview share those functions", () => {
    const executor = readFileSync("src/lib/approvals.ts", "utf8")
    expect(executor).toContain("const { matched, wanted } = matchMenuServices(menu, proposal.services)")
    expect(readFileSync("src/lib/vehicles.ts", "utf8")).toContain("const match = matchCustomerVehicle(existing, v)")
    const preview = readFileSync("src/lib/data/proposal-context.ts", "utf8")
    expect(preview).toMatch(/matchMenuServices\(menu, view\.services\)/)
    expect(preview).toMatch(/matchCustomerVehicle\(/)
    // Read-only, tenant-bound, session client.
    expect(preview).not.toMatch(/\.(insert|update|upsert|delete)\(|createServiceClient/)
    expect(preview.match(/\.eq\("shop_id", shop\.id\)/g)?.length).toBeGreaterThanOrEqual(4)
  })

  it("the timeline note only says 'from a call' for a proposal staged from a call", () => {
    const executor = readFileSync("src/lib/approvals.ts", "utf8")
    expect(executor).toContain('const fromCall = claimed.payload.source === "voice"')
    expect(executor).toContain('content: `Draft quote created${fromCall ? " from a call" : ""}')
    expect(executor).not.toContain("content: `Draft quote created from a call")
  })
})

describe("story pages keep their width and labels", () => {
  const read = (p: string) => readFileSync(p, "utf8")
  it("pages inside the flex shell take the available width instead of shrinking to their content", () => {
    for (const p of ["approvals/page.tsx", "activity/page.tsx", "customers/page.tsx", "calendar/page.tsx", "customers/quotes/new/page.tsx"]) {
      expect(read(`src/app/(dashboard)/${p}`), p).toMatch(/"mx-auto w-full max-w-/)
    }
    const record = read("src/app/(dashboard)/customers/[id]/page.tsx")
    expect(record).toContain("grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]")
    expect(record).toContain('<div className="flex flex-wrap items-center gap-2">')
    // Lists inside the record's cards: an explicit column, so a long note truncates instead of overflowing.
    expect(record.match(/<ul className="grid grid-cols-1 gap-2/g)).toHaveLength(4)
  })

  it("selects in the story show labels, never a raw stage, status or id", () => {
    expect(read("src/components/gradia/pipeline-board.tsx")).toContain("items={STAGE_ITEMS}")
    expect(read("src/components/gradia/pipeline-board.tsx")).toContain("items={LOST_REASON_LABELS}")
    expect(read("src/components/gradia/pending-proposal-editor.tsx")).toContain("items={LEAD_STATUS_ITEMS}")
    expect(read("src/components/gradia/add-lead-dialog.tsx")).toContain("items={statusOptions}")
    expect(read("src/components/gradia/quote-builder.tsx").match(/items=\{/g)).toHaveLength(2)
  })
})
