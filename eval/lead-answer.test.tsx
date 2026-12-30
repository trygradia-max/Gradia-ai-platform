// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const SHOP = "00000000-0000-4000-8000-000000000001"
const FLOW = "00000000-0000-4000-8000-000000000002"
const CUSTOMER = "00000000-0000-4000-8000-000000000003"
const LEAD = "00000000-0000-4000-8000-000000000004"
const COAT = "00000000-0000-4000-8000-000000000005"
const WASH = "00000000-0000-4000-8000-000000000006"
const COMMAND = "00000000-0000-4000-8000-000000000007"

const h = vi.hoisted(() => ({
  pipeline: vi.fn(), history: vi.fn(), times: vi.fn(), gate: vi.fn(), rpc: vi.fn(), quote: vi.fn(), send: vi.fn(), vehicle: vi.fn(),
  shop: {} as Record<string, unknown>, services: [] as Record<string, unknown>[], active: { id: "", name: "Demo Detail" },
  push: vi.fn(), sized: [] as unknown[],
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push, refresh: vi.fn() }) }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn() } }))
vi.mock("@/lib/data/intake-pipeline", () => ({ loadIntakePipeline: h.pipeline }))
vi.mock("@/lib/data/intake-history", () => ({ loadIntakeHistory: h.history }))
vi.mock("@/lib/data/quote-times", () => ({ loadShopOpenTimes: h.times }))
vi.mock("@/lib/telephony-provider", () => ({ smsGateForShop: h.gate }))
vi.mock("@/lib/shop", () => ({ requireUser: async () => ({ id: "owner" }), requireShop: async () => h.active }))
vi.mock("@/lib/app-origin", () => ({ resolveAppOrigin: async () => "https://app.example.test" }))
vi.mock("@/lib/vehicles", () => ({ upsertCustomerVehicle: h.vehicle }))
vi.mock("@/app/actions/quotes", () => ({ createOwnerQuote: h.quote }))
vi.mock("@/lib/quote-send", () => ({ sendQuoteMessage: h.send }))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: h.rpc,
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ["select", "eq", "order", "is"]) q[m] = () => q
      q.update = (row: unknown) => (h.sized.push(row), q)
      q.maybeSingle = async () => ({ data: table === "shops" ? h.shop : null, error: null })
      q.then = (resolve: (r: unknown) => unknown) => resolve({ data: table === "services" ? h.services : null, error: null })
      return q
    },
  }),
}))

import { approveLeadAnswer, previewLeadAnswer } from "@/app/actions/lead-answer"
import { LeadAnswerCard } from "@/components/gradia/lead-answer-card"
import type { LeadAnswerView } from "@/lib/data/lead-answer"
import { buildLeadAnswer, greetingName, QUOTE_LINK, pickedService, recognizedVehicle, requestedService } from "@/lib/lead-answer"
import { STRINGS } from "@/lib/strings"
import { parseVehicle } from "@/lib/vehicle"

const T = STRINGS.pages.inquiry.answer
const target = { shopId: SHOP, workflowId: FLOW, revision: 1 }
const flat = { id: COAT, name: "Ceramic coating", price_cents: 90000, duration_minutes: 240, base_price_by_size: null, duration_by_size: null, condition_multipliers: null }
const sized = { id: WASH, name: "Full detail", price_cents: 20000, duration_minutes: 120, base_price_by_size: { sedan: 20000, truck_suv: 30000 }, duration_by_size: null, condition_multipliers: null }

function inquiry(payload: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
  h.pipeline.mockResolvedValue({ ok: true, data: { state: "identity_review", new_person: "ready", is_test: false, channel: "website_form", contact: { phone: null, email: "ada@example.test" }, ...over } })
  h.history.mockResolvedValue({ ok: true, history: { items: [{ payload: { display_name: "Ada Rivera", email: "ada@example.test", vehicle_text: "2022 Tesla Model Y", service_text: "ceramic coating", ...payload } }] } })
}
beforeEach(() => {
  for (const fn of [h.pipeline, h.history, h.times, h.gate, h.rpc, h.quote, h.send, h.vehicle, h.push]) fn.mockReset()
  h.sized = []
  h.active = { id: SHOP, name: "Demo Detail" }
  h.shop = { id: SHOP, name: "Demo Detail", timezone: "America/Los_Angeles", settings: {}, aurinko_account_id: "a", aurinko_access_token_enc: "x", aurinko_token_expires_at: null, twilio_phone_number: null }
  h.services = [flat, sized]
  h.times.mockResolvedValue({ zone: "America/Los_Angeles", zoneName: "Pacific", days: [{ key: "2026-12-23", times: ["2026-12-23T17:00:00.000Z", "2026-12-23T18:00:00.000Z"] }] })
  h.gate.mockReturnValue({ allowed: true })
  h.rpc.mockResolvedValue({ data: { status: "recorded", customer_id: CUSTOMER, lead_id: LEAD }, error: null })
  h.quote.mockResolvedValue({ ok: true, quoteId: "quote-1", totalCents: 90000 })
  h.send.mockResolvedValue({ ok: true, via: "email" })
  h.vehicle.mockResolvedValue("vehicle-1")
  inquiry()
})
afterEach(cleanup)

describe("the reply's wording", () => {
  it("matches one menu service or none, never a guess", () => {
    const menu = [{ name: "Ceramic Coating" }, { name: "Full Detail" }, { name: "Interior Detail" }]
    expect(requestedService(menu, "ceramic coating!")?.name).toBe("Ceramic Coating")
    expect(requestedService(menu, "a full detail please")?.name).toBe("Full Detail")
    for (const unclear of ["detail", "wash", "", null, "full detail or ceramic coating"]) expect(requestedService(menu, unclear)).toBeNull()
  })
  it("never repeats what a visitor typed, beyond a plain first name and a known vehicle", () => {
    expect(greetingName("Ada Rivera")).toBe("Ada")
    for (const bad of ["http://evil.test", "Win$$$", "<b>x</b>", "", null]) expect(greetingName(bad)).toBeNull()
    expect(recognizedVehicle(parseVehicle("visit evil.test now"))).toBeNull()
    const { body, subject } = buildLeadAnswer({ shopName: "Demo Detail", leadName: "www.evil.test", vehicle: parseVehicle("visit evil.test now"), service: flat, size: null, times: null, channel: "email" })
    expect(body + subject).not.toContain("evil")
  })
  it("binds the approval to the price, the wording and the channel", () => {
    const base = { shopName: "Demo Detail", leadName: "Ada", vehicle: parseVehicle(""), service: flat, size: null, times: null, channel: "email" as const }
    const digest = buildLeadAnswer(base).digest
    expect(buildLeadAnswer(base).digest).toBe(digest)
    expect(buildLeadAnswer({ ...base, service: { ...flat, price_cents: 90100 } }).digest).not.toBe(digest)
    expect(buildLeadAnswer({ ...base, channel: "sms" }).digest).not.toBe(digest)
  })
})

describe("picking from what Gradia listed", () => {
  const menu = [{ name: "Ceramic coating, 2 year" }, { name: "Ceramic coating, 5 year" }, { name: "Full detail" }]
  const listed = "Here's what we offer:\n- Ceramic coating, 2 year: $950\n- Ceramic coating, 5 year: $1650\nWhich one sounds right?"
  it.each(["the 5 year one", "5yr please", "5-year", "5", "Let's do 5 years"])("%s is the 5 year", (reply) => expect(pickedService(menu, listed, reply)?.name).toBe("Ceramic coating, 5 year"))
  it.each(["can I come at 5", "it's a 2025", "what's the difference between 2 year and 5 year", "the coating", "yes", ""])("%s picks nothing", (reply) => expect(pickedService(menu, listed, reply)).toBeNull())
  it("needs a list to pick from", () => {
    expect(pickedService(menu, "Thanks for reaching out!", "5 year")).toBeNull()
    expect(pickedService(menu, "Ceramic coating, 5 year is $1650.", "5 year")).toBeNull()
  })
})

describe("preparing the reply", () => {
  it("prices a clear request with real openings, and writes nothing", async () => {
    const view = await previewLeadAnswer({ ...target, serviceId: COAT, size: null })
    expect(view).toMatchObject({ channel: "email", serviceId: COAT, answer: { totalCents: 90000 } })
    expect(view!.answer!.body).toMatch(/Hi Ada,[\s\S]*Ceramic coating for your 2022 Tesla Model Y is \$900[\s\S]*9:00/)
    expect(view!.answer!.body).toContain(QUOTE_LINK)
    expect(view).not.toHaveProperty("vehicle")
    expect(h.rpc).not.toHaveBeenCalled()
  })
  it("asks for the size when it changes the price", async () => {
    expect((await previewLeadAnswer({ ...target, serviceId: WASH, size: null }))!.answer).toBeNull()
    expect((await previewLeadAnswer({ ...target, serviceId: WASH, size: "truck_suv" }))!.answer!.totalCents).toBe(30000)
  })
  it.each([
    ["someone already on file", { new_person: "matches_existing" }],
    ["a test", { is_test: true }],
    ["a text, which has its own proposal", { channel: "sms" }],
    ["one already handled", { state: "open" }],
  ])("leaves %s to the step-by-step review", async (_label, over) => {
    inquiry({}, over)
    expect(await previewLeadAnswer({ ...target, serviceId: COAT, size: null })).toBeNull()
  })
  it("offers no channel the shop can't use", async () => {
    h.shop.settings = { google_access: "calendar" }
    expect((await previewLeadAnswer({ ...target, serviceId: COAT, size: null }))!.channel).toBeNull()
  })
})

describe("the one approval", () => {
  const input = async (over: Record<string, unknown> = {}) => {
    const view = await previewLeadAnswer({ ...target, serviceId: COAT, size: null })
    return { ...target, serviceId: COAT, size: null, commandId: COMMAND, digest: view!.answer!.digest, ...over }
  }
  it("adds the lead, saves the quote, then sends exactly what was shown", async () => {
    const shown = (await previewLeadAnswer({ ...target, serviceId: COAT, size: null }))!.answer!
    expect(await approveLeadAnswer(await input())).toMatchObject({ status: "sent", customerId: CUSTOMER })
    expect(h.rpc).toHaveBeenCalledWith("accept_public_intake_lead", { p_shop: SHOP, p_workflow: FLOW, p_revision: 1, p_command: COMMAND })
    expect(h.quote).toHaveBeenCalledWith(expect.objectContaining({ customerId: CUSTOMER, leadId: LEAD, vehicleId: "vehicle-1", selections: [{ serviceId: COAT, multiplierKeys: [] }] }))
    const { compose } = h.send.mock.calls[0][3]
    expect(compose("https://q.test/1")).toEqual({ subject: shown.subject, body: shown.body.replace(QUOTE_LINK, "https://q.test/1") })
  })
  it("does nothing when the price or wording moved after it was shown", async () => {
    const stale = await input()
    h.services = [{ ...flat, price_cents: 95000 }, sized]
    const result = await approveLeadAnswer(stale)
    expect(result).toMatchObject({ status: "changed", view: { answer: { totalCents: 95000 } } })
    expect(h.rpc).not.toHaveBeenCalled()
  })
  it("refuses a lead from a shop that isn't the active one", async () => {
    const mine = await input()
    h.active = { id: CUSTOMER, name: "Other" }
    expect((await approveLeadAnswer(mine)).status).toBe("failed")
    expect(h.rpc).not.toHaveBeenCalled()
  })
  it("a repeated approval never sends a second reply", async () => {
    const again = await input()
    h.rpc.mockResolvedValue({ data: { status: "already_recorded", customer_id: CUSTOMER, lead_id: LEAD }, error: null })
    expect((await approveLeadAnswer(again)).status).toBe("held")
    expect(h.quote).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
  })
  it("sends nothing when the saved quote isn't the price in the message", async () => {
    h.quote.mockResolvedValue({ ok: true, quoteId: "quote-1", totalCents: 1 })
    expect(await approveLeadAnswer(await input())).toMatchObject({ status: "held", message: T.result.quoteFailed })
    expect(h.send).not.toHaveBeenCalled()
  })
  it("says a held or lost send is not sent", async () => {
    h.send.mockResolvedValueOnce({ ok: false, held: true, error: "Quiet hours." })
    expect(await approveLeadAnswer(await input())).toMatchObject({ status: "held", message: expect.stringContaining("Quiet hours.") })
    h.send.mockRejectedValueOnce(new Error("offline"))
    expect(await approveLeadAnswer(await input())).toMatchObject({ status: "held", message: T.result.uncertain })
  })
  it("saves the lead and quote without claiming a send when there is no channel", async () => {
    h.shop.settings = { google_access: "calendar" }
    expect(await approveLeadAnswer(await input())).toMatchObject({ status: "saved" })
    expect(h.quote).toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
  })
  it("keeps the size the owner chose on the new vehicle", async () => {
    const view = await previewLeadAnswer({ ...target, serviceId: WASH, size: "truck_suv" })
    h.quote.mockResolvedValue({ ok: true, quoteId: "q", totalCents: 30000 })
    await approveLeadAnswer({ ...target, serviceId: WASH, size: "truck_suv", commandId: COMMAND, digest: view!.answer!.digest })
    expect(h.sized).toEqual([{ size_class: "truck_suv" }])
    expect(h.quote).toHaveBeenCalledWith(expect.objectContaining({ sizeClass: "truck_suv" }))
  })
})

describe("the card", () => {
  const show = async (serviceId: string | null) => {
    const view = (await previewLeadAnswer({ ...target, serviceId, size: null })) as LeadAnswerView
    render(<LeadAnswerCard initial={view} commandId={COMMAND} />)
  }
  it("shows the price and the exact email, with one action, then opens the customer", async () => {
    await show(COAT)
    expect(screen.getByText("$900")).toBeTruthy()
    expect(screen.getByText(/Thanks for reaching out to Demo Detail/)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: T.approve.email })) })
    await waitFor(() => expect(h.push).toHaveBeenCalledWith(`/customers/${CUSTOMER}`))
    expect(h.send).toHaveBeenCalledTimes(1)
  })
  it("can't be approved until the size is chosen", async () => {
    await show(WASH)
    const approve = screen.getByRole("button", { name: T.approve.email }) as HTMLButtonElement
    expect(approve.disabled).toBe(true)
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Truck / SUV" })) })
    await waitFor(() => expect(screen.getByText("$300")).toBeTruthy())
    expect(approve.disabled).toBe(false)
  })
  it("shows the new price instead of sending when it changed", async () => {
    await show(COAT)
    h.services = [{ ...flat, price_cents: 95000 }, sized]
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: T.approve.email })) })
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(T.result.changed))
    expect(screen.getByText("$950")).toBeTruthy()
    expect(h.send).not.toHaveBeenCalled()
  })
})
