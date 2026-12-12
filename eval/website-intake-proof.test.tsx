// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const FORM = "11111111-1111-4111-8111-111111111111"
const SHOP = "00000000-0000-4000-8000-000000000001"
const ORIGIN = "https://shop.example.test"
const world = vi.hoisted(() => ({ rpc: vi.fn(), post: vi.fn(), refresh: vi.fn() }))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: world.rpc }) }))
vi.mock("@/app/api/intake/public-form/[formId]/route", () => ({ POST: world.post }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: world.refresh, push: vi.fn() }) }))

import { listPublicIntakeEvidence, removePublicIntakeTest, runPublicIntakeTest } from "@/app/actions/public-intake-tests"
import { MetaLeadAdsCard } from "@/components/gradia/meta-lead-ads-card"
import { WebsiteFormProof } from "@/components/gradia/website-form-proof"
import { publicFormInstallSnippet } from "@/lib/public-form-install"
import { publicFormSubmissionSchema } from "@/lib/public-form-intake"

const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() })
let root: Root | null = null
async function render(node: React.ReactNode) {
  document.body.innerHTML = "<div id=r></div>"
  root = createRoot(document.getElementById("r")!)
  await act(async () => root!.render(node))
}
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true) })
afterEach(() => { act(() => root?.unmount()); root = null; vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = "" })

describe("install code", () => {
  function mount() {
    const html = publicFormInstallSnippet({ appOrigin: "https://app.example.test", formId: FORM })!
    const [markup, script] = html.split("<script>")
    document.body.innerHTML = markup
    new Function(script.replace("</script>", ""))()
    const form = document.querySelector("form")!
    const submit = async () => { form.dispatchEvent(new Event("submit", { cancelable: true })); await flush() }
    const set = (name: string, value: string) => { (form.querySelector(`[name=${name}]`) as HTMLInputElement).value = value }
    return { form, submit, set, note: () => form.querySelector("[role=status]")!.textContent }
  }
  it("refuses anything but an exact HTTPS origin and a form id", () => {
    for (const input of [{ appOrigin: "http://app.example.test", formId: FORM }, { appOrigin: "https://app.example.test/\"><script>", formId: FORM }, { appOrigin: "", formId: FORM }, { appOrigin: "https://app.example.test", formId: "x\"" }]) {
      expect(publicFormInstallSnippet(input)).toBeNull()
    }
  })
  it("needs a way to reply, then sends exactly what intake accepts", async () => {
    const send = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ accepted: true }), { status: 202 }))
    vi.stubGlobal("fetch", send)
    const page = mount()
    page.set("message", "hello"); await page.submit()
    expect(send).not.toHaveBeenCalled()
    page.set("email", " visitor@example.test "); await page.submit()
    const [url, init] = send.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`https://app.example.test/api/intake/public-form/${FORM}`)
    expect(init.credentials).toBe("omit")
    expect(publicFormSubmissionSchema.safeParse(JSON.parse(String(init.body))).success).toBe(true)
    expect(page.note()).toContain("received")
    expect(String(init.body)).not.toMatch(/consent/i)
  })
  it("an uncertain result resends the same inquiry; a refusal starts a new one", async () => {
    const send = vi.fn<typeof fetch>(async () => { throw new Error("offline") })
    vi.stubGlobal("fetch", send)
    const page = mount()
    page.set("email", "visitor@example.test"); await page.submit()
    expect(page.form.querySelector("fieldset")!.disabled).toBe(true)
    page.set("email", "changed@example.test"); await page.submit()
    const body = (i: number) => String((send.mock.calls[i][1] as RequestInit).body)
    expect(body(1)).toBe(body(0))
    send.mockResolvedValueOnce(new Response("{}", { status: 400 })); await page.submit()
    send.mockResolvedValueOnce(new Response("{}", { status: 429 })); await page.submit()
    expect(JSON.parse(body(3)).submission_id).not.toBe(JSON.parse(body(0)).submission_id)
  })
  it("a 202 that isn't an acceptance is not reported as received", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 202 }))
    const page = mount()
    page.set("email", "visitor@example.test"); await page.submit()
    expect(page.note()).toContain("couldn't confirm")
  })
})

describe("owner test inquiry", () => {
  const start = (id: string) => ({ error: null, data: { id, form_id: FORM, allowed_origin: ORIGIN } })
  it("registers first, sends labelled synthetic details, and passes only on stored evidence", async () => {
    world.rpc.mockImplementation(async (fn: string, args: Record<string, string>) => fn === "start_public_intake_test" ? start(args.p_test) : { error: null, data: { passed: true } })
    world.post.mockResolvedValue(new Response("{}", { status: 202 }))
    expect((await runPublicIntakeTest({ shopId: SHOP, formId: FORM })).ok).toBe(true)
    const request = world.post.mock.calls[0][0] as Request
    const body = await request.json()
    expect(request.headers.get("origin") ?? ORIGIN).toBe(ORIGIN)
    expect(body.submission_id).toBe(world.rpc.mock.calls[0][1].p_test)
    expect(body.display_name).toContain("synthetic")
    expect(body.email).toMatch(/@example\.com$/)
    expect(body).not.toHaveProperty("phone")
  })
  it("sends nothing when registration is refused or answers for another form", async () => {
    for (const answer of [{ error: { code: "42501" }, data: null }, { error: { code: "PT409" }, data: null }, { error: null, data: { id: SHOP, form_id: SHOP, allowed_origin: ORIGIN } }]) {
      world.rpc.mockResolvedValueOnce(answer)
      expect((await runPublicIntakeTest({ shopId: SHOP, formId: FORM })).ok).toBe(false)
    }
    expect((await runPublicIntakeTest({ shopId: "x", formId: FORM })).ok).toBe(false)
    expect(world.post).not.toHaveBeenCalled()
  })
  it("fails when the endpoint refuses or intake has no evidence", async () => {
    for (const [status, passed] of [[503, true], [202, false]] as const) {
      world.rpc.mockImplementation(async (fn: string, args: Record<string, string>) => fn === "start_public_intake_test" ? start(args.p_test) : { error: null, data: { passed } })
      world.post.mockResolvedValue(new Response("{}", { status }))
      expect((await runPublicIntakeTest({ shopId: SHOP, formId: FORM })).ok).toBe(false)
    }
  })
  it("an unreadable result is not evidence and not a removal", async () => {
    world.rpc.mockResolvedValue({ error: null, data: { odd: true } })
    expect(await listPublicIntakeEvidence(SHOP)).toEqual({ ok: false })
    expect((await removePublicIntakeTest({ shopId: SHOP, testId: FORM })).ok).toBe(false)
  })
})

describe("what the owner sees", () => {
  const proof = (evidence: React.ComponentProps<typeof WebsiteFormProof>["evidence"], enabled = true) =>
    <WebsiteFormProof shopId={SHOP} formId={FORM} enabled={enabled} appOrigin="https://app.example.test" evidence={evidence} />
  const row = { form_id: FORM, last_inquiry_at: null, last_test_passed_at: null, open_test_id: null }
  const buttons = () => [...document.querySelectorAll("button")].map((b) => b.textContent)
  it("offers one test at a time and none when history is unreadable", async () => {
    await render(proof({ ok: true, evidence: [row] }))
    expect(document.body.textContent).toContain("Not tested yet.")
    expect(buttons()).toContain("Send a test inquiry")
    await render(proof({ ok: true, evidence: [{ ...row, open_test_id: FORM }] }))
    expect(buttons()).toContain("Remove test inquiry")
    expect(buttons()).not.toContain("Send a test inquiry")
    await render(proof({ ok: false }))
    expect(document.body.textContent).toContain("could not be read")
    expect(buttons()).not.toContain("Send a test inquiry")
    await render(proof({ ok: true, evidence: [row] }, false))
    expect(buttons()).toEqual([])
  })
  const state = { configured: true, pages: [], choices: null, choicesFailed: false }
  it("Facebook: unavailable, unread and not connected are different states", async () => {
    await render(<MetaLeadAdsCard state={{ ...state, configured: false }} callbackStatus={null} />)
    expect(document.body.textContent).toContain("not available on this deployment")
    // The privacy notice is the only link: nothing offers to connect.
    expect([...document.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/privacy#facebook-leads"])
    await render(<MetaLeadAdsCard state={{ ...state, pages: null }} callbackStatus="toString" />)
    expect(document.body.textContent).toContain("could not be read")
    expect(document.querySelector("[role=alert]")).toBeNull()
    await render(<MetaLeadAdsCard state={state} callbackStatus="denied" />)
    expect(document.querySelector("[role=alert]")!.textContent).toContain("declined")
    expect(document.querySelector("a")!.getAttribute("href")).toBe("/api/meta-lead-ads/auth/start")
  })
  it("Facebook: a page is never preselected and needs an explicit confirmation", async () => {
    await render(<MetaLeadAdsCard state={{ ...state, choices: [{ pageId: "77", name: "Fixture Page", canConnect: true }, { pageId: "78", name: "Other", canConnect: false }] }} callbackStatus="pick" />)
    const [first, second] = [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")]
    const submit = () => document.querySelector<HTMLButtonElement>("button[type=submit]")!
    expect([first.checked, second.disabled, submit().disabled]).toEqual([false, true, true])
    await act(async () => first.click())
    expect(submit().disabled).toBe(true)
    await act(async () => document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click())
    expect(submit().disabled).toBe(false)
  })
})
