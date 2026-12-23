// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { createElement } from "react"
import type { SupabaseClient } from "@supabase/supabase-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * An inquiry always has a way out: say who it is from, close it, or undo either.
 * The database enforces the rules (eval/integration/intake-close.int.test.ts);
 * these lock what the owner sees and what is sent.
 */

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn(), client: vi.fn(), revalidate: vi.fn(), refresh: vi.fn(), push: vi.fn() }))
vi.mock("@/lib/shop", () => ({ requireUser: mocks.user }))
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }))
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }) }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }))
vi.mock("@/app/actions/meta-lead-ads", () => ({ retryMetaLeadDetails: vi.fn() }))

import { acceptPublicIntakeLead } from "@/app/actions/intake-identity"
import { closeIntake, reopenIntake } from "@/app/actions/intake-pipeline"
import { IntakeClosedList } from "@/components/gradia/intake-closed-list"
import { IntakeIdentityReview } from "@/components/gradia/intake-identity-review"
import { IntakePipeline } from "@/components/gradia/intake-pipeline"
import { loadClosedIntake } from "@/lib/data/intake-pipeline"
import type { ClosedIntake, IntakePipeline as Pipeline } from "@/lib/intake-pipeline"
import { buildAttention } from "@/lib/operating-home"
import { readOperationsQueuePage } from "@/lib/operations-queue-reader"

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const [shop, workflow, customer, command, other] = [1, 2, 3, 4, 5].map(uuid)
const pipeline = (over: Partial<Pipeline> = {}): Pipeline => ({
  workflow_id: workflow, revision: 2, state: "identity_review", channel: "sms", customer_id: null, is_test: false,
  new_person: "ready", contact_matches: [], contact: { phone: "+15035550141", email: null },
  can_file: false, can_close: true, can_reopen: false, closed_reason: null,
  lead: null, text_approval: null, submitted_vehicle: null, open_leads: [], ...over,
})
const person = (id: string, name: string) => ({ id, name, phone: "+15035550141", email: null, updated_at: "2026-12-14T18:00:00Z" })
const show = (over: Partial<Pipeline>, isOwner = true) =>
  render(createElement(IntakePipeline, { result: { ok: true, data: pipeline(over) }, shopId: shop, commandId: command, isOwner }))
const who = (over: Partial<Pipeline>, customers: ReturnType<typeof person>[] | null = []) =>
  render(createElement(IntakeIdentityReview, { data: pipeline(over), shopId: shop, customers, query: "" }))

beforeEach(() => { vi.clearAllMocks(); mocks.client.mockResolvedValue({ rpc: mocks.rpc }) })
afterEach(cleanup)

describe("closing and reopening", () => {
  const target = { shopId: shop, workflowId: workflow, revision: 2, commandId: command }

  it("refuses malformed input before any session or database work", async () => {
    for (const bad of [{ ...target }, { ...target, reason: "lead_dismissed" }, { ...target, reason: "spam", extra: 1 }, { ...target, reason: "spam", revision: 0 }]) expect((await closeIntake(bad)).ok).toBe(false)
    for (const bad of [{ ...target, commandId: "x" }, { ...target, reason: "spam" }]) expect((await reopenIntake(bad)).ok).toBe(false)
    expect(mocks.user).not.toHaveBeenCalled()
    expect(mocks.client).not.toHaveBeenCalled()
  })

  it.each([["closed"], ["already_recorded"]])("accepts a bound %s reply and refreshes the queue and the inquiry", async (status) => {
    mocks.rpc.mockResolvedValue({ data: { status, workflow_id: workflow }, error: null })
    expect((await closeIntake({ ...target, reason: "spam" })).ok).toBe(true)
    expect(mocks.rpc).toHaveBeenCalledWith("close_intake", { p_shop: shop, p_workflow: workflow, p_revision: 2, p_command: command, p_reason: "spam" })
    for (const path of [`/intake/${workflow}`, "/intake", "/dashboard"]) expect(mocks.revalidate).toHaveBeenCalledWith(path)
  })

  it.each([
    [{ data: null, error: { code: "PT409", message: "Lead approval is waiting" } }, /waiting in Approvals/],
    [{ data: null, error: { code: "PT409", message: "Already in the pipeline" } }, /already in your pipeline/],
    [{ data: null, error: { code: "PT409", message: "private detail" } }, /changed since/],
    [{ data: null, error: { code: "22023", message: "private detail" } }, /your website test/],
    [{ data: null, error: { code: "42501", message: "private detail" } }, /couldn't save/],
    [{ data: { status: "reopened", workflow_id: workflow }, error: null }, /uncertain/],
    [{ data: { status: "closed", workflow_id: other }, error: null }, /uncertain/],
    [{ data: null, error: null }, /uncertain/],
  ])("fails closed, says what to do, and keeps database details private %#", async (response, message) => {
    mocks.rpc.mockResolvedValue(response)
    const result = await closeIntake({ ...target, reason: "not_a_job" })
    expect(result).toEqual({ ok: false, message: expect.stringMatching(message) })
    expect(result.message).not.toContain("private")
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })

  it("never retries an uncertain result", async () => {
    mocks.rpc.mockRejectedValue(Error("private"))
    expect(await reopenIntake(target)).toEqual({ ok: false, message: expect.stringMatching(/uncertain/) })
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })

  it("closing needs a chosen reason, and that reason is what is sent", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "closed", workflow_id: workflow }, error: null })
    show({})
    const button = screen.getByRole("button", { name: "Close inquiry", hidden: true }) as HTMLButtonElement
    const reason = screen.getByLabelText("Why close it?") as HTMLSelectElement
    expect(reason.value).toBe("")
    expect(button.disabled).toBe(true)
    fireEvent.change(reason, { target: { value: "already_handled" } })
    fireEvent.click(button)
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
    expect(mocks.rpc).toHaveBeenCalledWith("close_intake", expect.objectContaining({ p_reason: "already_handled", p_revision: 2 }))
  })

  it("a closed inquiry says why and offers only the way back", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "reopened", workflow_id: workflow }, error: null })
    show({ state: "closed", can_close: false, can_reopen: true, closed_reason: "lead_dismissed" })
    expect(screen.getByText("You dismissed its lead in Approvals")).toBeTruthy()
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Reopen inquiry"])
    fireEvent.click(screen.getByRole("button"))
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith("reopen_intake", { p_shop: shop, p_workflow: workflow, p_revision: 2, p_command: command }))
    cleanup()
    show({ state: "closed", can_close: false, closed_reason: "spam" }, false)
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("a wrong customer can be undone, and a deleted one is not a dead end", () => {
    show({ state: "identity_linked", customer_id: customer, can_file: true, can_reopen: true })
    expect(screen.getByText("Wrong customer?")).toBeTruthy()
    expect(screen.getByText(/A lead already on your board stays there/)).toBeTruthy()
    cleanup()
    show({ state: "identity_linked", customer_id: null, can_reopen: true })
    expect(screen.getByText("The customer it was linked to is gone")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Ask again who this is" })).toBeTruthy()
    expect(screen.queryByText("Add to pipeline")).toBeNull()
  })

  it("the owner's own website test points to where it is removed", () => {
    show({ is_test: true, can_close: false, new_person: "unavailable" })
    expect(screen.getByText("This is your website test")).toBeTruthy()
    expect(screen.getByRole("link").getAttribute("href")).toBe("/settings?manage=website#website")
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("a waiting lead approval is the one decision offered", () => {
    show({ text_approval: { action_id: other, status: "waiting", lead_id: null, customer_id: null }, can_close: false, new_person: "unavailable" })
    expect(screen.getByRole("link", { name: "Review the lead" }).getAttribute("href")).toBe(`/approvals/${other}`)
    expect(screen.queryByRole("link", { name: "Confirm who this is" })).toBeNull()
    expect(screen.queryByRole("button")).toBeNull()
  })
})

describe("who an inquiry is from", () => {
  it("offers the same-number customer first, never selected, and no duplicate", () => {
    who({ new_person: "on_file", contact_matches: [person(customer, "Dana Match")] }, [person(customer, "Dana Match"), person(other, "Someone Else")])
    const select = screen.getByLabelText("Existing customer") as HTMLSelectElement
    expect(select.value).toBe("")
    const groups = [...select.querySelectorAll("optgroup")]
    expect(groups.map((g) => g.label)).toEqual(["Same phone or email", "Other customers"])
    expect(within(groups[0]).getAllByRole("option").map((o) => (o as HTMLOptionElement).value)).toEqual([customer])
    expect(within(groups[1]).getAllByRole("option").map((o) => (o as HTMLOptionElement).value)).toEqual([other])
    expect((screen.getByRole("button", { name: "Confirm identity link" }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole("button", { name: "Create customer + lead" })).toBeNull()
  })

  it("a new person can be added from a text, with the number shown before confirming", () => {
    who({}, [person(other, "Someone Else")])
    expect(screen.getByText("They will be saved with +15035550141.")).toBeTruthy()
    expect(screen.getByText(/from this text/)).toBeTruthy()
    expect((screen.getByRole("button", { name: "Create customer + lead" }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("without a usable contact it says what to do instead of offering a button that fails", () => {
    who({ channel: "website_form", new_person: "no_contact", contact: { phone: null, email: null } })
    expect(screen.getByText(/Use Quick add lead in Customers/)).toBeTruthy()
    expect(screen.getByRole("link", { name: "Open Customers" }).getAttribute("href")).toBe("/customers")
    expect(screen.queryByRole("button", { name: "Create customer + lead" })).toBeNull()
    cleanup()
    who({ channel: "meta", new_person: "no_contact", contact: { phone: null, email: null } })
    expect(screen.queryByText(/Use Quick add lead/)).toBeNull()
    expect(screen.getAllByRole("button").length).toBeGreaterThan(1)
  })

  it("says when customers could not be read, and still shows the matches", () => {
    who({ new_person: "on_file", contact_matches: [person(customer, "Dana Match")] }, null)
    expect(screen.getByRole("alert").textContent).toMatch(/could not be read/)
    expect(within(screen.getByLabelText("Existing customer")).getByText(/Dana Match/)).toBeTruthy()
  })

  it.each([
    ["22023", "Contact details require review", /no phone number or email here/],
    ["PT409", "This text already has a lead proposal", /already has a lead in Approvals/],
    ["PT409", "Existing customer requires explicit linking", /Link that customer instead/],
    ["PT409", "Review changed", /Refresh intake/],
  ])("accepting explains a %s refusal: %s", async (code, message, expected) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code, message } })
    expect(await acceptPublicIntakeLead({ shopId: shop, workflowId: workflow, revision: 1, commandId: command, confirmed: true })).toEqual({ ok: false, message: expect.stringMatching(expected) })
  })
})

describe("recently closed", () => {
  const item = (over: Partial<ClosedIntake[number]> = {}): ClosedIntake[number] => ({ id: workflow, channel: "sms", closed_at: "2026-12-14T18:00:00Z", reason: "spam", sender: "+15035550141", message: "Cheap SEO", ...over })
  const load = (data: unknown, error: unknown = null) => loadClosedIntake({ rpc: vi.fn().mockResolvedValue({ data, error }) } as unknown as SupabaseClient, shop)

  it("accepts only a verified list; a failure is shown as one", async () => {
    expect(await load([item(), item({ id: other, reason: "lead_dismissed", sender: null, message: null })])).toMatchObject({ ok: true })
    for (const bad of [null, [item({ reason: "other" as never })], [{ id: "x" }]]) expect(await load(bad)).toEqual({ ok: false })
    expect(await load([], { code: "42501" })).toEqual({ ok: false })
    render(createElement(IntakeClosedList, { result: { ok: false }, shopId: shop }))
    expect(screen.getByRole("alert").textContent).toMatch(/does not mean there are none/)
  })

  it("links each one back to its page", () => {
    render(createElement(IntakeClosedList, { result: { ok: true, items: [item(), item({ id: other, sender: null, message: null, channel: "meta", reason: "not_a_job" })] }, shopId: shop }))
    const links = screen.getAllByRole("link", { hidden: true })
    expect(links.map((l) => l.getAttribute("href"))).toEqual([`/intake/${workflow}?shop=${shop}`, `/intake/${other}?shop=${shop}`])
    expect(links[0].textContent).toMatch(/\+15035550141Text · Spam/)
    expect(links[1].textContent).toMatch(/No name or contactFacebook · Not a job request/)
  })
})

describe("a linked inquiry with no lead stays in the owner's work", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    source_kind: "intake_workflow", source_id: workflow, shop_id: shop, observed_at: "2026-12-14T18:00:00.000Z", action_type: null, action_status: null,
    result_id: null, delivery_state: null, claimed_at: null, completed_at: null, delivery_conflict: null, linked_workflow_id: workflow, intake_revision: 2, intake_step: "pipeline", ...over,
  })
  const read = async (rows: unknown[]) => {
    const rpc = vi.fn().mockResolvedValue({ data: { viewer_role: "owner", items: rows }, error: null })
    return { rpc, page: await readOperationsQueuePage({ rpc } as unknown as SupabaseClient, shop) }
  }

  it("asks for those rows and opens the inquiry itself", async () => {
    const { rpc, page } = await read([row(), row({ source_id: other, linked_workflow_id: other, intake_step: "identity" })])
    expect(rpc).toHaveBeenCalledWith("list_operations_queue", expect.objectContaining({ p_unfiled: true }))
    const view = buildAttention(page, null, "America/New_York")
    if (view.status !== "ready") throw new Error("expected ready")
    expect([view.identity, view.unfiled]).toEqual([1, 1])
    const unfiled = view.items.find((i) => i.kind === "unfiled")
    expect(unfiled).toMatchObject({ title: "Inquiry is not in your pipeline", href: `/intake/${workflow}?shop=${shop}`, next: { text: "Add it to your pipeline, or close it." } })
  })

  it("a row without its step is refused, never guessed", async () => {
    for (const intake_step of [null, undefined, "other"]) expect((await read([row({ intake_step })])).page.status).toBe("unavailable")
  })
})
