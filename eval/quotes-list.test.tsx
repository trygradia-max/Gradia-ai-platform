// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ send: vi.fn(), mark: vi.fn(), shared: vi.fn(), toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))
vi.mock("@/app/actions/quotes", () => ({ sendQuote: mocks.send, markQuoteAsSent: mocks.mark, markQuoteSharedByOwner: mocks.shared }))
vi.mock("@/app/actions/quote-response", () => ({ respondToQuote: vi.fn() }))
vi.mock("sonner", () => ({ toast: mocks.toast }))

import type { QuoteListEntry } from "@/app/actions/quotes"
import { QuoteResponsePanel } from "@/components/gradia/quote-response-panel"
import { respondToQuote } from "@/app/actions/quote-response"
import { QuotesList } from "@/components/gradia/quotes-list"
import { STRINGS } from "@/lib/strings"

const S = STRINGS.pages.customers.quoteSend
const quote = (over: Partial<QuoteListEntry> = {}) => ({
  id: "q-1", status: "draft", total_cents: 25000, line_items: [{}], created_at: new Date().toISOString(), created_by: "owner", public_token: "tok", customer_name: "Dana Reyes", customer_id: "cust-1", reach: { sms: true, email: false }, send: null, ...over,
}) as QuoteListEntry
const section = (title: string) => within(screen.getByText(new RegExp(`^${title} · `)).closest("section")!)

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn() } })
})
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

describe("sending the link by hand", () => {
  const copy = () => fireEvent.click(screen.getByRole("button", { name: "Copy link" }))
  it("copying a draft's link asks, and only the owner's yes marks it as sent", async () => {
    mocks.shared.mockResolvedValue({ ok: true })
    render(<QuotesList quotes={[quote()]} />)
    expect(screen.queryByText(S.sharedAsk)).toBeNull()
    copy()
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining("tok"))
    expect(screen.getByText(S.sharedAsk)).toBeTruthy()
    expect(mocks.shared).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: S.mark }))
    await waitFor(() => expect(section("Sent").getByText("Dana Reyes")).toBeTruthy())
    expect(mocks.shared).toHaveBeenCalledWith("q-1")
    expect(mocks.mark).not.toHaveBeenCalled()
  })
  it("a quote already sent is only copied; one waiting in Approvals says why it cannot be answered yet", () => {
    render(<QuotesList quotes={[quote({ status: "sent" })]} />)
    copy()
    expect(mocks.toast.success).toHaveBeenLastCalledWith(S.copied)
    expect(screen.queryByText(S.sharedAsk)).toBeNull()
    cleanup()
    render(<QuotesList quotes={[quote({ send: { state: "waiting", actionId: "a", via: "sms" } })]} />)
    copy()
    expect(mocks.toast.success).toHaveBeenLastCalledWith(S.copiedWaiting)
    expect(screen.queryByText(S.sharedAsk)).toBeNull()
  })
  it("the customer's page offers no button that would refuse", () => {
    const panel = (status: "draft" | "sent") => render(<QuoteResponsePanel token="t" status={status} expired={false} calendarLink={null} shopPhone={null} />)
    panel("draft")
    expect(screen.getByText(STRINGS.quotePublic.notReady)).toBeTruthy()
    expect(screen.queryByRole("button")).toBeNull()
    cleanup()
    panel("sent")
    expect(screen.getByRole("button", { name: "Accept quote" })).toBeTruthy()
  })
  it("describes a time request honestly and recovers when the server response is lost", async () => {
    vi.mocked(respondToQuote).mockRejectedValueOnce(new Error("connection lost"))
    render(<QuoteResponsePanel token="t" status="viewed" expired={false} calendarLink={null} shopPhone={null} />)
    fireEvent.change(screen.getByLabelText(/When works best/), { target: { value: "2030-02-08T12:00" } })
    const request = screen.getByRole("button", { name: "Accept quote and request time" })
    fireEvent.click(request)
    expect((await screen.findByRole("alert")).textContent).toContain("Refresh this page")
    expect(request.hasAttribute("disabled")).toBe(false)
    expect(screen.queryByText(/appointment was booked/i)).toBeNull()
  })
})

describe("how a draft can be sent", () => {
  const sends = () => screen.queryAllByRole("button", { name: /^Send by/ }).map((b) => b.textContent)
  it("offers only what can reach the customer", () => {
    for (const [reach, offered] of [
      [{ sms: true, email: false }, [S.byText]],
      [{ sms: false, email: true }, [S.byEmail]],
      [{ sms: true, email: true }, [S.byText, S.byEmail]],
    ] as const) {
      render(<QuotesList quotes={[quote({ reach })]} />)
      expect(sends()).toEqual(offered)
      cleanup()
    }
  })
  it("an email-only customer's quote goes by email", async () => {
    mocks.send.mockResolvedValue({ ok: true, via: "email" })
    render(<QuotesList quotes={[quote({ reach: { sms: false, email: true } })]} />)
    fireEvent.click(screen.getByRole("button", { name: S.byEmail }))
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith(S.sentByEmail))
    expect(mocks.send).toHaveBeenCalledWith("q-1", "email")
  })
  it("with no phone or email it says so and leads to the record", () => {
    render(<QuotesList quotes={[quote({ reach: { sms: false, email: false } })]} />)
    expect(sends()).toEqual([])
    expect(screen.getByText(S.noReach)).toBeTruthy()
    expect(screen.getByRole("link", { name: S.openCustomer }).getAttribute("href")).toBe("/customers/cust-1")
  })
})
