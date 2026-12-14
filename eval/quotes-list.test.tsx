// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ send: vi.fn(), mark: vi.fn(), toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))
vi.mock("@/app/actions/quotes", () => ({ sendQuote: mocks.send, markQuoteAsSent: mocks.mark }))
vi.mock("sonner", () => ({ toast: mocks.toast }))

import type { QuoteListEntry } from "@/app/actions/quotes"
import { QuotesList } from "@/components/gradia/quotes-list"
import { STRINGS } from "@/lib/strings"

const S = STRINGS.pages.customers.quoteSend
const quote = (over: Partial<QuoteListEntry> = {}) => ({
  id: "q-1", status: "draft", total_cents: 25000, line_items: [{}], created_at: new Date().toISOString(), created_by: "owner", public_token: "tok", customer_name: "Dana Reyes", send: null, ...over,
}) as QuoteListEntry
const section = (title: string) => within(screen.getByText(new RegExp(`^${title} · `)).closest("section")!)

beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

describe("Quotes tab: a draft whose message was already started", () => {
  it.each([
    ["waiting", S.openApproval],
    ["unconfirmed", S.openRecord],
  ] as const)("%s: says so, links to the card, and offers no second send", (state, label) => {
    render(<QuotesList quotes={[quote({ send: { state, actionId: "act-1", via: "sms" } })]} />)
    const check = section(S.heading)
    expect(check.getByText(S.state[state].sms)).toBeTruthy()
    expect(check.getByRole("link", { name: label }).getAttribute("href")).toBe("/approvals/act-1")
    expect(screen.queryByRole("button", { name: "Send by text" })).toBeNull()
    expect(screen.queryByText(/Priced but not sent/)).toBeNull()
  })
  it("went out but never marked: one press marks it, and it moves to Sent", async () => {
    mocks.mark.mockResolvedValue({ ok: true })
    render(<QuotesList quotes={[quote({ send: { state: "unmarked", actionId: "act-1", via: "email" } })]} />)
    expect(screen.getByText(S.state.unmarked.email)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: S.mark }))
    await waitFor(() => expect(section("Sent").getByText("Dana Reyes")).toBeTruthy())
    expect(mocks.toast.success).toHaveBeenCalledWith(S.marked)
    expect(mocks.send).not.toHaveBeenCalled()
  })
  it("a mark that fails leaves it where it is", async () => {
    mocks.mark.mockResolvedValue({ ok: false, error: S.markFailed })
    render(<QuotesList quotes={[quote({ send: { state: "unmarked", actionId: "act-1", via: "sms" } })]} />)
    fireEvent.click(screen.getByRole("button", { name: S.mark }))
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(S.markFailed))
    expect(section(S.heading).getByText("Dana Reyes")).toBeTruthy()
  })
  it("a send that is held stops being offered as unsent", async () => {
    mocks.send.mockResolvedValue({ ok: false, held: true, error: "Quiet hours.", send: { state: "waiting", actionId: "act-9", via: "sms" } })
    render(<QuotesList quotes={[quote()]} />)
    expect(section("Drafts").getByText(/Priced but not sent/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Send by text" }))
    await waitFor(() => expect(screen.getByRole("link", { name: S.openApproval }).getAttribute("href")).toBe("/approvals/act-9"))
    expect(screen.queryByRole("button", { name: "Send by text" })).toBeNull()
  })
})

describe("Quotes tab: reads that fail", () => {
  it("does not claim drafts are unsent when that could not be checked", () => {
    render(<QuotesList quotes={[quote({ send: "unreadable" })]} />)
    expect(section("Drafts").getByText(S.unreadableDrafts)).toBeTruthy()
    expect(screen.queryByText(/Priced but not sent/)).toBeNull()
  })
  it("does not say there are no quotes when they could not be read", () => {
    render(<QuotesList quotes={null} />)
    expect(screen.getByRole("alert").textContent).toBe(S.listUnreadable)
    expect(screen.queryByText(/No quotes/)).toBeNull()
  })
})
