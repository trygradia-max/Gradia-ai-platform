// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { randomUUID } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }))
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ rpc: h.rpc }) }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: h.rpc }) }))
vi.mock("@/lib/shop", () => ({ requireUser: async () => ({ id: "owner" }), requireShop: async () => ({ id: "shop" }) }))

import { recordMarketingChoice } from "@/app/actions/marketing-choice"
import { POST } from "@/app/api/intake/public-form/[formId]/route"
import { MarketingChoices } from "@/components/gradia/marketing-choices"
import type { MarketingChoice } from "@/lib/marketing-choice"
import { marketingOptInFor } from "@/lib/marketing-opt-in"
import { publicFormInstallSnippet } from "@/lib/public-form-install"
import { evaluateCustomerSendPolicy } from "@/lib/send-policy"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.customers.marketing
const FORM = randomUUID(), SHOP = randomUUID(), CUSTOMER = randomUUID(), ORIGIN = "https://shop.example.test"
const submit = (extra: Record<string, unknown>) =>
  POST(new Request("https://app.example.test", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ submission_id: randomUUID(), email: "v@example.test", ...extra }) }), { params: Promise.resolve({ formId: FORM }) })

beforeEach(() => {
  h.rpc.mockReset()
  h.rpc.mockImplementation(async (name: string) => ({ data: name === "public_intake_form_origin" ? true : name === "record_marketing_choice" ? { status: "recorded" } : { accepted: true }, error: null }))
})
afterEach(() => { cleanup(); vi.unstubAllEnvs() })

describe("opt-in on the website form", () => {
  const snippet = () => publicFormInstallSnippet({ appOrigin: "https://app.example.test", formId: FORM, optIn: marketingOptInFor(`Ada's <img src=x> "Detail"`) })!
  it("stays off the form until a version of the wording is approved", () => {
    expect(snippet()).not.toContain("marketing_opt_in")
    vi.stubEnv("GRADIA_MARKETING_OPT_IN_WORDING", "yes")
    expect(snippet()).not.toContain("marketing_opt_in")
  })
  it("adds a separate box that starts empty, isn't required, and can't carry markup", () => {
    vi.stubEnv("GRADIA_MARKETING_OPT_IN_WORDING", "v1")
    document.body.innerHTML = snippet().split("<script>")[0]
    const box = document.querySelector<HTMLInputElement>("[name=marketing_opt_in]")!
    expect([box.checked, box.required, box.value]).toEqual([false, false, "v1"])
    expect(document.querySelector("img")).toBeNull()
    expect(new FormData(document.querySelector("form")!).has("marketing_opt_in")).toBe(false)
    document.body.innerHTML = ""
  })
  it("records a yes only for the approved wording, and never loses the inquiry", async () => {
    expect((await submit({ marketing_opt_in: "v1" })).status).toBe(202)
    expect(h.rpc).toHaveBeenLastCalledWith("submit_public_intake_form", expect.objectContaining({ p_payload: { email: "v@example.test" } }))
    vi.stubEnv("GRADIA_MARKETING_OPT_IN_WORDING", "v1")
    expect((await submit({ marketing_opt_in: "v1" })).status).toBe(202)
    expect(h.rpc).toHaveBeenLastCalledWith("submit_public_intake_form_opt_in", expect.objectContaining({ p_wording: "v1", p_payload: { email: "v@example.test" } }))
    await submit({ marketing_opt_in: "v0" })
    expect(h.rpc).toHaveBeenLastCalledWith("submit_public_intake_form", expect.anything())
    await submit({})
    expect(h.rpc).toHaveBeenLastCalledWith("submit_public_intake_form", expect.anything())
  })
})

describe("one customer's choice", () => {
  const choice = (over: Partial<MarketingChoice> = {}): MarketingChoice => ({ channel: "sms", destination: "+15035550101", state: "not_asked", at: null, source: null, ...over })
  const show = (...choices: MarketingChoice[]) => render(<MarketingChoices shopId={SHOP} customerId={CUSTOMER} zone="UTC" choices={choices} />)
  it("needs how they said yes, and doesn't offer a spoken yes for texts", async () => {
    show(choice())
    fireEvent.click(screen.getByRole("button", { name: T.saidYes }))
    const save = screen.getByRole("button", { name: T.saveYes }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(screen.queryByRole("option", { name: T.method.in_person })).toBeNull()
    fireEvent.change(screen.getByLabelText(T.how), { target: { value: "signed_form" } })
    await act(async () => { fireEvent.click(save) })
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("record_marketing_choice", expect.objectContaining({ p_agreed: true, p_method: "signed_form", p_destination: "+15035550101" })))
  })
  it("offers no way around a STOP", () => {
    show(choice({ state: "stopped" }))
    expect(screen.getByText(T.stoppedNote.sms)).toBeTruthy()
    expect(screen.queryAllByRole("button")).toHaveLength(0)
  })
  it("says the record is unread instead of showing an answer", () => {
    render(<MarketingChoices shopId={SHOP} customerId={CUSTOMER} zone="UTC" choices={null} />)
    expect(screen.getByText(T.unread)).toBeTruthy()
  })
  it("refuses a spoken yes for texts before the database, and reports a stop or change plainly", async () => {
    const input = { shopId: SHOP, customerId: CUSTOMER, channel: "sms", destination: "+15035550101", agreed: true, method: "signed_form", commandId: randomUUID() }
    expect((await recordMarketingChoice({ ...input, method: "in_person" })).ok).toBe(false)
    expect((await recordMarketingChoice({ ...input, method: null })).ok).toBe(false)
    expect(h.rpc).not.toHaveBeenCalled()
    for (const [code, message] of [["PT403", T.result.stopped], ["PT409", T.result.changed], ["42501", T.result.failed]] as const) {
      h.rpc.mockResolvedValueOnce({ data: null, error: { code } })
      expect(await recordMarketingChoice(input)).toEqual({ ok: false, message })
    }
  })
})

describe("marketing email", () => {
  it("stays held even with a yes, until an email can carry an unsubscribe link", async () => {
    const row = { shop_id: "shop-1", customer_id: "c1", id: "c1", channel: "email", destination: "a@example.test", email: "a@example.test", phone: null, do_not_contact: false, suppressed_at: null, marketing_consent_at: "2026-01-01T00:00:00Z" }
    const db = { from: () => { const q: Record<string, unknown> = {}; for (const m of ["select", "eq", "in", "limit"]) q[m] = () => q; q.maybeSingle = async () => ({ data: row, error: null }); q.then = (r: (v: unknown) => unknown) => r({ data: [row], error: null }); return q } }
    const result = await evaluateCustomerSendPolicy(db as never, { id: "shop-1", settings: null } as never, { channel: "email", customerId: "c1", destination: "a@example.test", category: "marketing" })
    expect(result).toMatchObject({ allowed: false })
    expect(JSON.stringify(result)).toContain("unsubscribe")
  })
})
