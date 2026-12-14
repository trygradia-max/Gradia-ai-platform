// @vitest-environment jsdom
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { createElement } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ push: vi.fn(), prepare: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, refresh: vi.fn(), replace: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))
vi.mock("@/app/actions/lead-booking", () => ({ prepareLeadBooking: mocks.prepare }))
vi.mock("@/app/actions/pipeline", () => ({ addLeadNote: vi.fn(), getLeadDetail: vi.fn(), quickCreateLead: vi.fn(), setLeadStage: vi.fn() }))

import { LeadBookingForm } from "@/components/gradia/lead-booking-form"
import { LeadBookingBlock } from "@/components/gradia/pipeline-board"

// A loaded machine can take longer than the one-second default to settle a transition.
configure({ asyncUtilTimeout: 10_000 })

const LEAD = "11111111-1111-4111-8111-111111111111"
type Row = Record<string, unknown>

beforeEach(() => { mocks.push.mockReset(); mocks.prepare.mockReset() })
afterEach(cleanup)

describe("the booking form", () => {
  const choices = [{ service: "Full detail", minutes: 180, quoted: false }, { service: "Ceramic coating", minutes: null, quoted: false }]
  const open = (over: Row = {}) => render(createElement(LeadBookingForm, { source: { leadId: LEAD }, choices, suggested: "Full detail", earliest: "2026-12-14T12:00", zoneName: "Pacific Time", calendarConnected: true, ...over } as never))
  const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
  const submit = async (startsAt: string) => {
    // A refusal can show a tick before the form is idle again, so wait for the button itself.
    const button = await screen.findByRole("button", { name: "Review booking" })
    fireEvent.change(field("Starts"), { target: { value: startsAt } })
    fireEvent.click(button)
  }
  it("sends what the owner sees and opens the card for approval", async () => {
    mocks.prepare.mockResolvedValue({ ok: true, approvalId: "card-1" })
    open()
    expect(field("Length in minutes").value).toBe("180")
    await submit("2026-12-16T10:00")
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/approvals/card-1"))
    expect(mocks.prepare).toHaveBeenCalledExactlyOnceWith({ source: { leadId: LEAD }, commandId: expect.stringMatching(/^[0-9a-f-]{36}$/), service: "Full detail", startsAt: "2026-12-16T10:00", minutes: 180, note: "" })
  })
  it("a job the menu cannot time leaves the length blank for the owner", () => {
    open()
    fireEvent.change(field("Job"), { target: { value: "Ceramic coating" } })
    expect(field("Length in minutes").value).toBe("")
    expect(screen.getByText(/Your menu does not say how long this takes/)).toBeTruthy()
  })
  it("a shop with no menu can still name the job", () => {
    open({ choices: [], suggested: "" })
    expect(field("Job").tagName).toBe("INPUT")
    expect(screen.getByText("Your menu is empty, so name the job.")).toBeTruthy()
  })
  it("trying the same booking again repeats one request; a corrected time is a new one", async () => {
    mocks.prepare.mockRejectedValueOnce(Error("offline")).mockResolvedValue({ ok: false, message: "Pick a time that has not passed." })
    open()
    const sent = (n: number) => waitFor(() => expect(mocks.prepare).toHaveBeenCalledTimes(n)).then(() => screen.findByRole("alert"))
    await submit("2026-12-16T10:00")
    expect((await sent(1)).textContent).toContain("the same booking is never added twice")
    await submit("2026-12-16T10:00")
    await sent(2)
    await submit("2026-12-17T10:00")
    await sent(3)
    const ids = mocks.prepare.mock.calls.map(([call]) => call.commandId)
    expect(ids[0]).toBe(ids[1])
    expect(ids[2]).not.toBe(ids[0])
    expect(mocks.push).not.toHaveBeenCalled()
  })
  it("a booking already waiting is one click away", async () => {
    mocks.prepare.mockResolvedValue({ ok: false, message: "Already waiting.", approvalId: "card-9" })
    open()
    await submit("2026-12-16T10:00")
    expect((await screen.findByRole("link", { name: "Review booking" })).getAttribute("href")).toBe("/approvals/card-9")
  })
})

describe("the lead panel", () => {
  const quote = (status: string) => ({ id: "q", totalCents: 1, status, publicPath: null })
  const show = (booking: Row, q: unknown = null) => render(createElement(LeadBookingBlock, { detail: { id: LEAD, quote: q, booking } as never }))
  it("offers booking, and makes it the main step only once the quote is with the customer", () => {
    for (const [q, primary] of [[null, false], [quote("draft"), false], [quote("sent"), true], [quote("accepted"), true]] as const) {
      show({ kind: "none" }, q)
      const link = screen.getByRole("link", { name: "Book this job" })
      expect(link.getAttribute("href")).toBe(`/customers/bookings/new?lead=${LEAD}`)
      expect(/(^| )bg-primary( |$)/.test(link.className)).toBe(primary)
      cleanup()
    }
  })
  it("shows a waiting or booked job instead of offering a second one", () => {
    show({ kind: "waiting", approvalId: "card-9" })
    expect(screen.getByText("Nothing is on the calendar until you approve it.")).toBeTruthy()
    expect(screen.getByRole("link").getAttribute("href")).toBe("/approvals/card-9")
    cleanup()
    show({ kind: "booked", when: "Sun, Dec 20, 6:00 PM", dateKey: "2026-12-20" })
    expect(screen.getByText("Sun, Dec 20, 6:00 PM")).toBeTruthy()
    expect(screen.getByRole("link", { name: "Open calendar" }).getAttribute("href")).toBe("/calendar?week=2026-12-20")
    cleanup()
    show({ kind: "unreadable" })
    expect(screen.queryByRole("link")).toBeNull()
    expect(screen.getByText(/could not be read/)).toBeTruthy()
  })
})
