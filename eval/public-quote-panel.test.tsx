import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { QuoteResponsePanel } from "@/components/gradia/quote-response-panel"
import type { QuoteStatus } from "@/lib/types/database"

vi.mock("@/app/actions/quote-response", () => ({ respondToQuote: vi.fn() }))

function openQuote(status: QuoteStatus, staged = false) {
  return renderToStaticMarkup(createElement(QuoteResponsePanel, {
    token: "synthetic-test-link",
    status,
    initialBookingStaged: staged,
    expired: false,
    calendarLink: "https://calendar.example.test/shop",
    shopPhone: null,
  }))
}

describe("reopening a customer quote", () => {
  it("keeps a pending time request visible even if the shop has since enabled a calendar link", () => {
    const html = openQuote("accepted", true)
    expect(html).toContain("waiting for confirmation")
    expect(html).not.toContain("calendar.example.test")
    expect(html).not.toContain("<button")
  })

  it("offers the calendar when the customer accepted without a time request", () => {
    expect(openQuote("accepted")).toContain("https://calendar.example.test/shop")
  })

  it("never invites the customer to book or decline an appointment already saved", () => {
    const html = openQuote("booked")
    expect(html).toContain("Your appointment was booked.")
    expect(html).not.toContain("<button")
    expect(html).not.toContain("calendar.example.test")
  })
})
