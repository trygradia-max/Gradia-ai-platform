// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { createElement } from "react"
import type { SupabaseClient } from "@supabase/supabase-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * A linked inquiry has to be able to become work: one lead, with the right car.
 * The database enforces the rules (eval/integration/intake-pipeline.int.test.ts);
 * these lock what the owner sees and what is sent.
 */

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn(), client: vi.fn(), revalidate: vi.fn(), refresh: vi.fn(), push: vi.fn() }))
vi.mock("@/lib/shop", () => ({ requireUser: mocks.user }))
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }))
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }) }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))

import { acceptPublicIntakeLead } from "@/app/actions/intake-identity"
import { fileIntakeLead } from "@/app/actions/intake-pipeline"
import { addIntakeVehicle } from "@/app/actions/intake-vehicle"
import { IntakeAddVehicleForm } from "@/components/gradia/intake-add-vehicle-form"
import { IntakeCreateLeadForm } from "@/components/gradia/intake-create-lead-form"
import { IntakePipeline } from "@/components/gradia/intake-pipeline"
import { loadIntakePipeline } from "@/lib/data/intake-pipeline"
import type { IntakePipeline as Pipeline, IntakePipelineLead } from "@/lib/intake-pipeline"
import { parseVehicle } from "@/lib/vehicle"
import { leadVehicle, type VehicleLite } from "@/lib/vehicles"

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const [shop, workflow, customer, command, leadA, leadB, action] = [1, 2, 3, 4, 5, 6, 7].map(uuid)
const lead = (id: string, over: Partial<IntakePipelineLead> = {}): IntakePipelineLead => ({ id, stage: "new", status: "new", car_info: null, created_at: "2026-12-14T18:00:00Z", has_quote: false, ...over })
const pipeline = (over: Partial<Pipeline> = {}): Pipeline => ({
  workflow_id: workflow, revision: 2, state: "identity_linked", channel: "website_form", customer_id: customer, can_file: true,
  is_test: false, new_person: "unavailable", contact_matches: [], contact: { phone: null, email: null },
  can_close: false, can_reopen: false, closed_reason: null,
  lead: null, text_approval: null, submitted_vehicle: null, open_leads: [], ...over,
})
const show = (data: Pipeline, isOwner = true) =>
  render(createElement(IntakePipeline, { result: { ok: true, data }, shopId: shop, commandId: command, isOwner }))
const href = (name: string) => screen.getByRole("link", { name }).getAttribute("href")

beforeEach(() => { vi.clearAllMocks(); mocks.client.mockResolvedValue({ rpc: mocks.rpc }) })
afterEach(cleanup)

describe("filing a linked inquiry", () => {
  const input = { shopId: shop, workflowId: workflow, revision: 2, commandId: command, customerId: customer, leadId: null as string | null, openLeadIds: [leadA] }
  const reply = (over = {}) => ({ data: { status: "created", workflow_id: workflow, customer_id: customer, lead_id: leadB, ...over }, error: null })

  it("refuses malformed input before any session or database work", async () => {
    for (const patch of [{ leadId: "x" }, { leadId: undefined }, { revision: 0 }, { commandId: "" }, { openLeadIds: ["x"] }, { extra: true }]) {
      expect((await fileIntakeLead({ ...input, ...patch })).ok).toBe(false)
    }
    expect(mocks.user).not.toHaveBeenCalled()
    expect(mocks.client).not.toHaveBeenCalled()
  })

  it.each([["created", null, leadB], ["linked", leadA, leadA], ["already_recorded", leadA, leadA]])("accepts a bound %s reply and refreshes every surface that shows it", async (status, leadId, returned) => {
    mocks.rpc.mockResolvedValue(reply({ status, lead_id: returned }))
    expect((await fileIntakeLead({ ...input, leadId })).ok).toBe(true)
    expect(mocks.rpc).toHaveBeenCalledWith("file_intake_lead", { p_shop: shop, p_workflow: workflow, p_revision: 2, p_customer: customer, p_lead: leadId, p_open_leads: [leadA], p_command: command })
    for (const path of [`/intake/${workflow}`, "/intake", "/dashboard", "/customers", `/customers/${customer}`]) expect(mocks.revalidate).toHaveBeenCalledWith(path)
  })

  it.each([
    [{ data: null, error: { code: "PT409", message: "private detail" } }, /changed since/],
    [{ data: null, error: { code: "42501", message: "private detail" } }, /couldn't save/],
    [reply({ workflow_id: shop }), /uncertain/],
    [reply({ customer_id: shop }), /uncertain/],
    [reply({ lead_id: "x" }), /uncertain/],
    [reply({ status: "other" }), /uncertain/],
  ])("fails closed and keeps database details private %#", async (response, message) => {
    mocks.rpc.mockResolvedValue(response)
    const result = await fileIntakeLead(input)
    expect(result).toEqual({ ok: false, message: expect.stringMatching(message) })
    expect(result.message).not.toContain("private")
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })

  it("does not accept a different lead than the one chosen, and never retries", async () => {
    mocks.rpc.mockResolvedValue(reply({ status: "linked", lead_id: leadB }))
    expect((await fileIntakeLead({ ...input, leadId: leadA })).ok).toBe(false)
    mocks.rpc.mockReset().mockRejectedValue(Error("private"))
    expect((await fileIntakeLead(input)).message).toMatch(/uncertain/)
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })
})

describe("reading where an inquiry stands", () => {
  const read = (data: unknown, error: unknown = null) =>
    loadIntakePipeline({ rpc: vi.fn().mockResolvedValue({ data, error }) } as unknown as SupabaseClient, shop, workflow, 2)

  it("accepts only a verified reply for this inquiry and revision", async () => {
    expect((await read(pipeline())).ok).toBe(true)
    for (const bad of [null, {}, pipeline({ workflow_id: shop }), pipeline({ revision: 3 }), { ...pipeline(), open_leads: [{ id: "x" }] }]) {
      expect((await read(bad)).ok).toBe(false)
    }
    expect((await read(pipeline(), { code: "42883", message: "missing function" })).ok).toBe(false)
  })

  it("shows a failed read as a failure, never as missing work", () => {
    render(createElement(IntakePipeline, { result: { ok: false }, shopId: shop, commandId: command, isOwner: true }))
    expect(screen.getByRole("alert").textContent).toMatch(/could not be read/)
    expect(document.body.textContent).not.toMatch(/Not in your pipeline/)
  })
})

describe("the pipeline card", () => {
  it("a filed inquiry names its stage and leads to the quote for that customer and lead", () => {
    show(pipeline({ can_file: false, lead: lead(leadA, { stage: "needs_quote" }) }))
    expect(screen.getByText("In your pipeline")).toBeTruthy()
    expect(screen.getByText("Needs quote")).toBeTruthy()
    expect(href("Start a quote")).toBe(`/customers/quotes/new?customer=${customer}&lead=${leadA}`)
    expect(href("Open customer record")).toBe(`/customers/${customer}`)
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("never offers a second quote, or a quote for finished work", () => {
    show(pipeline({ can_file: false, lead: lead(leadA, { stage: "quote_sent", has_quote: true }) }))
    expect(href("Open Quotes")).toBe("/customers?tab=quotes")
    expect(screen.queryByText("Start a quote")).toBeNull()
    cleanup()
    show(pipeline({ can_file: false, lead: lead(leadA, { stage: null, status: "booked" }) }))
    expect(screen.getByText("Booked")).toBeTruthy()
    expect(screen.queryByText("Start a quote")).toBeNull()
  })

  it("sends an unlinked or reopened inquiry to the identity section on the same page", () => {
    show(pipeline({ state: "identity_review", customer_id: null, can_file: false }))
    expect(screen.getByText("Confirm who this is first")).toBeTruthy()
    expect(href("Confirm who this is")).toBe("#identity")
    cleanup()
    show(pipeline({ state: "identity_review", can_file: false, lead: lead(leadA) }))
    expect(screen.getByText(/New details arrived after that/)).toBeTruthy()
    expect(href("Confirm who this is")).toBe("#identity")
    expect(screen.queryByText("Start a quote")).toBeNull()
  })

  it("with no open leads, one click files a new one", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "created", workflow_id: workflow, customer_id: customer, lead_id: leadB }, error: null })
    show(pipeline())
    expect(screen.queryByRole("radio")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Add to pipeline" }))
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
    expect(mocks.rpc).toHaveBeenCalledWith("file_intake_lead", expect.objectContaining({ p_lead: null, p_open_leads: [] }))
    expect(screen.getByRole("status").textContent).toMatch(/Nothing was sent/)
  })

  it("with open leads, nothing is preselected and the owner's choice is what is sent", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "linked", workflow_id: workflow, customer_id: customer, lead_id: leadB }, error: null })
    show(pipeline({ open_leads: [lead(leadA, { car_info: "2019 F-150" }), lead(leadB, { stage: "quote_sent", has_quote: true })] }))
    const radios = screen.getAllByRole("radio") as HTMLInputElement[]
    expect(radios).toHaveLength(3)
    expect(radios.some((r) => r.checked)).toBe(false)
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText("Their open lead: 2019 F-150")).toBeTruthy()
    expect(screen.getByText("Quote sent · has a quote")).toBeTruthy()
    fireEvent.click(radios[2])
    fireEvent.click(screen.getByRole("button", { name: "Connect lead" }))
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("file_intake_lead", expect.objectContaining({ p_lead: leadB, p_open_leads: [leadA, leadB] })))
  })

  it("a text whose lead is waiting goes to that approval instead of making a second lead", () => {
    show(pipeline({ text_approval: { action_id: action, status: "waiting", lead_id: null, customer_id: null } }))
    expect(href("Review the lead")).toBe(`/approvals/${action}`)
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("a text whose lead was approved can only be connected to that lead", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "linked", workflow_id: workflow, customer_id: customer, lead_id: leadA }, error: null })
    show(pipeline({ open_leads: [lead(leadA), lead(leadB)], text_approval: { action_id: action, status: "approved", lead_id: leadA, customer_id: customer } }))
    expect(screen.queryByRole("radio")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Connect lead" }))
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("file_intake_lead", expect.objectContaining({ p_lead: leadA })))
  })

  it("says when the approved lead is on another customer record, or was never confirmed", () => {
    show(pipeline({ text_approval: { action_id: action, status: "approved", lead_id: leadA, customer_id: shop } }))
    expect(href("Open that customer")).toBe(`/customers/${shop}`)
    cleanup()
    show(pipeline({ text_approval: { action_id: action, status: "unconfirmed", lead_id: null, customer_id: null } }))
    expect(screen.getByText(/never confirmed/)).toBeTruthy()
  })

  it("a manager sees the status without owner links or controls", () => {
    show(pipeline({ can_file: false, open_leads: [lead(leadA)] }), false)
    expect(screen.getByText("Not in your pipeline yet")).toBeTruthy()
    expect(screen.getByText(/The owner can add it/)).toBeTruthy()
    expect(screen.queryByRole("button")).toBeNull()
    cleanup()
    show(pipeline({ can_file: false, lead: lead(leadA) }), false)
    expect(screen.queryByRole("link")).toBeNull()
  })

  it("a test inquiry is never offered as a lead", () => {
    show(pipeline({ can_file: false }))
    expect(screen.getByText(/test inquiry/)).toBeTruthy()
    expect(screen.queryByRole("button")).toBeNull()
  })
})

describe("after accepting a new contact", () => {
  it("opens that inquiry, where the vehicle and quote come next", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "created", workflow_id: workflow, customer_id: customer, lead_id: leadA }, error: null })
    expect((await acceptPublicIntakeLead({ shopId: shop, workflowId: workflow, revision: 1, commandId: command, confirmed: true })).ok).toBe(true)
    render(createElement(IntakeCreateLeadForm, { shopId: shop, workflowId: workflow, revision: 1, commandId: command }))
    fireEvent.click(screen.getByRole("checkbox"))
    fireEvent.click(screen.getByRole("button", { name: "Create customer + lead" }))
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(`/intake/${workflow}?shop=${shop}`))
  })
})

describe("adding a vehicle that is not on file", () => {
  const input = { shopId: shop, workflowId: workflow, revision: 2, commandId: command, customerId: customer, customerUpdatedAt: "2026-12-14T18:00:00Z", confirmed: true, vehicle: { year: 2021, make: " Tesla ", model: "Model 3", color: "", plate: null } }
  const form = (submitted: string | null) =>
    render(createElement(IntakeAddVehicleForm, { shopId: shop, workflowId: workflow, revision: 2, commandId: command, customerId: customer, customerUpdatedAt: input.customerUpdatedAt, submitted, suggestion: parseVehicle(submitted) }))
  const added = { data: { status: "added", workflow_id: workflow, vehicle_id: leadA }, error: null }

  it("sends clean values and refuses anything unconfirmed or malformed", async () => {
    mocks.rpc.mockResolvedValue(added)
    expect((await addIntakeVehicle(input)).ok).toBe(true)
    expect(mocks.rpc).toHaveBeenCalledWith("add_intake_vehicle", expect.objectContaining({ p_vehicle: { year: 2021, make: "Tesla", model: "Model 3", color: null, plate: null }, p_customer_updated_at: input.customerUpdatedAt }))
    mocks.rpc.mockClear(); mocks.user.mockClear()
    for (const patch of [{ confirmed: false }, { vehicle: { ...input.vehicle, make: "  " } }, { vehicle: { ...input.vehicle, year: 1700 } }, { vehicle: { ...input.vehicle, model: "a\nb" } }, { vehicle: { ...input.vehicle, vin: "x" } }]) {
      expect((await addIntakeVehicle({ ...input, ...patch })).ok).toBe(false)
    }
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.user).not.toHaveBeenCalled()
  })

  it.each([
    [{ data: null, error: { code: "PT409", message: "Vehicle is already on file" } }, /already has that vehicle/],
    [{ data: null, error: { code: "PT409", message: "Review changed" } }, /changed since/],
    [{ data: null, error: { code: "42501", message: "private" } }, /couldn't save/],
    [{ data: { status: "added", workflow_id: shop, vehicle_id: leadA }, error: null }, /uncertain/],
  ])("explains a refusal %#", async (response, message) => {
    mocks.rpc.mockResolvedValue(response)
    expect(await addIntakeVehicle(input)).toEqual({ ok: false, message: expect.stringMatching(message) })
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })

  it("starts from their words, but any correction has to be confirmed again", async () => {
    mocks.rpc.mockResolvedValue(added)
    form("2021 Tesla Model 3 white")
    const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value
    expect([value("Make"), value("Year"), value("Color")]).toEqual(["Tesla", "2021", "White"])
    const button = screen.getByRole("button", { name: "Add and confirm vehicle" }) as HTMLButtonElement
    const confirm = screen.getByRole("checkbox") as HTMLInputElement
    expect(button.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(button.disabled).toBe(false)
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: "20" } })
    expect(confirm.checked).toBe(false)
    fireEvent.click(confirm)
    expect(button.disabled).toBe(true)
    expect(screen.getByRole("alert").textContent).toMatch(/four-digit year/)
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: "2022" } })
    fireEvent.click(confirm)
    fireEvent.click(button)
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
    expect(mocks.rpc).toHaveBeenCalledWith("add_intake_vehicle", expect.objectContaining({ p_vehicle: expect.objectContaining({ make: "Tesla", year: 2022, color: "White", plate: null }) }))
  })

  it("leaves a make it does not know for the owner to type", () => {
    form("1972 Fictional Coupe")
    expect((screen.getByLabelText("Make") as HTMLInputElement).value).toBe("")
    expect(screen.getByText("They wrote: “1972 Fictional Coupe”")).toBeTruthy()
    fireEvent.click(screen.getByRole("checkbox"))
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(true)
  })
})

describe("which car a lead is about", () => {
  const car = (id: string, make: string, model: string, year: number | null = null): VehicleLite => ({ id, customer_id: customer, year, make, model, color: null, size_class: null })
  const truck = car(leadA, "Ford", "F-150", 2019), sedan = car(leadB, "Tesla", "Model 3", 2021)

  it("is the one it names, then the one its words match, never just the oldest", () => {
    expect(leadVehicle([truck, sedan], { vehicle_id: leadB, car_info: "2019 Ford F-150" })).toBe(sedan)
    expect(leadVehicle([truck, sedan], { vehicle_id: null, car_info: "2021 Tesla Model 3" })).toBe(sedan)
    expect(leadVehicle([truck], { vehicle_id: null, car_info: "2021 Tesla Model 3" })).toBeNull()
    expect(leadVehicle([truck], { vehicle_id: null, car_info: "Fictional Coupe" })).toBeNull()
    expect(leadVehicle([truck, sedan], { vehicle_id: null, car_info: " " })).toBe(truck)
    expect(leadVehicle(undefined, { vehicle_id: leadB })).toBeNull()
  })
})
