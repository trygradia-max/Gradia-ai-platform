// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react"
import { createElement } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

/**
 * The pipeline after a draft quote is linked to its lead: it says a draft exists
 * and is not sent, points to where the owner reviews and sends it, and never
 * offers a second quote. Copy comes from strings.ts.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))
vi.mock("@/app/actions/pipeline", () => ({
  addLeadNote: vi.fn(),
  getLeadDetail: vi.fn(),
  quickCreateLead: vi.fn(),
  setLeadStage: vi.fn(),
}))

import { LeadQuoteBlock } from "@/components/gradia/pipeline-board"
import type { QuoteStatus } from "@/lib/types/database"

afterEach(cleanup)

const detail = (quote: { status: QuoteStatus; publicPath?: string | null } | null) => ({
  id: "lead-1",
  customerId: "cust-1",
  quote: quote ? { id: "quote-1", totalCents: 70000, status: quote.status, publicPath: quote.publicPath ?? "/q/token" } : null,
})

describe("the lead's quote block", () => {
  it("a linked draft says it is not sent and sends the owner to Quotes, not to a second quote", () => {
    render(createElement(LeadQuoteBlock, { detail: detail({ status: "draft" }) }))
    expect(screen.getByText("Draft quote, not sent")).toBeTruthy()
    expect(screen.getByText("$700")).toBeTruthy()
    expect(screen.getByText("Review it, then send it from Quotes.")).toBeTruthy()
    const next = screen.getByRole("link", { name: "Open Quotes" })
    expect(next.getAttribute("href")).toBe("/customers?tab=quotes")
    expect(screen.queryByText("Quote this")).toBeNull()
    // The public page is not offered for a draft: nothing has gone to the customer.
    expect(screen.queryByRole("link", { name: "Open" })).toBeNull()
    expect(screen.getAllByRole("link")).toHaveLength(1)
    expect(document.body.textContent).not.toMatch(/sent to|was sent|booked/i)
  })

  it("a sent quote shows its plain status and its public page", () => {
    render(createElement(LeadQuoteBlock, { detail: detail({ status: "sent" }) }))
    expect(screen.getByText("Quote · Sent")).toBeTruthy()
    expect(screen.getByRole("link", { name: "Open" }).getAttribute("href")).toBe("/q/token")
    expect(screen.queryByText("Quote this")).toBeNull()
    cleanup()
    render(createElement(LeadQuoteBlock, { detail: detail({ status: "viewed" }) }))
    expect(screen.getByText("Quote · Opened by the customer")).toBeTruthy()
  })

  it("a lead with no quote still offers to start one for this lead and customer", () => {
    render(createElement(LeadQuoteBlock, { detail: detail(null) }))
    expect(screen.getByRole("link", { name: "Quote this" }).getAttribute("href")).toBe("/customers/quotes/new?customer=cust-1&lead=lead-1")
  })
})
