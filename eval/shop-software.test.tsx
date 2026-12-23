// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ShopSoftwarePanel } from "@/components/gradia/shop-software"
import { ConnectionConnectButton } from "@/components/gradia/connection-connect-button"
import { RecoveryFlow } from "@/components/gradia/recovery-flow"
import { applyMapping, autoMapColumns, detectHeaderRow, parseCsv } from "@/lib/recovery/structured-csv"
import { parseShopSoftware } from "@/lib/shop-software"

const preview = vi.hoisted(() => vi.fn())
vi.mock("@/app/actions/preview-urable", () => ({ previewUrableCustomers: preview }))
vi.mock("@/app/actions/recovery", () => ({ approveRecoveryCandidates: vi.fn(), getRecoveryErrorReport: vi.fn() }))
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => router }))

const base = { shopId: "demo", shopName: "Demo Shop", spreadsheet: false, urableEnabled: false }
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  preview.mockReset()
  vi.clearAllMocks()
})

describe("Choose shop software", () => {
  it("explains the plan requirement before offering a file or API key", () => {
    render(<ShopSoftwarePanel canImport={false} urableEnabled />)
    expect(screen.getByRole("link", { name: "See your plan" }).getAttribute("href")).toBe("/billing")
    expect(screen.queryByText("Import CSV")).toBeNull()
    expect(screen.queryByText("Preview customers")).toBeNull()
  })

  it("links to actual flows, without implying a live sync", () => {
    render(<ShopSoftwarePanel canImport urableEnabled={false} />)
    for (const [label, source] of [["Housecall Pro", "housecall"], ["Jobber", "jobber"], ["Urable", "urable"]]) {
      expect(screen.getByRole("link", { name: new RegExp(label) }).getAttribute("href")).toBe("/customers/recovery?from=" + source)
    }
    expect(screen.getAllByText("Import CSV")).toHaveLength(3)
    expect(screen.queryByText("Connected")).toBeNull()
    expect(parseShopSoftware("housecall")).toBe("housecall")
    for (const raw of ["__proto__", "constructor", ["urable"], false, "bad", undefined]) expect(parseShopSoftware(raw)).toBeNull()
  })

  it("recognizes exported client and vehicle columns and preserves contact details", () => {
    const rows = parseCsv("Customer First Name,Customer Last Name,Mobile Number,Email Address,Vehicle Year,Make,Model\nAmy,Ng,+14155550172,amy@example.com,2022,Tesla,Model Y")
    const mapped = applyMapping(rows, autoMapColumns(rows, detectHeaderRow(rows)))
    expect(mapped[0]).toMatchObject({ name: "Amy Ng", emails: ["amy@example.com"], phones: ["+14155550172"], vehicleParsed: { year: 2022, make: "Tesla", model: "Model Y" } })
  })

  it("opens the Housecall Pro spreadsheet flow and shows the target shop", () => {
    render(<RecoveryFlow {...base} provider="housecall" />)
    expect(screen.getByRole("heading", { name: "Housecall Pro customers" })).toBeTruthy()
    expect(screen.getByText(/Import into Demo Shop/)).toBeTruthy()
    expect(screen.getByRole("link", { name: /export from Housecall Pro/ }).getAttribute("href")).toContain("help.housecallpro.com")
    expect(document.querySelector('input[type="file"]')?.getAttribute("accept")).toBe(".csv")
    expect(screen.queryByText(/Google Takeout/)).toBeNull()
    expect(screen.queryByLabelText(/API key/)).toBeNull()
  })

  it("does not solicit a key when the deployment is closed", () => {
    render(<RecoveryFlow {...base} provider="urable" />)
    expect(screen.queryByLabelText(/API key/)).toBeNull()
    expect(screen.getByRole("button", {name:"Scan for customers"})).toBeTruthy()
  })

  it("runs a one-time read, then waits for column confirmation before staging the preview in the same shop", async () => {
    const csv = "Name,Phone,Email,Source\nAva Chen,+14155550188,ava@example.com,Urable\n"
    const upload = vi.fn().mockResolvedValue({ json: async () => ({ok: true,jobId:"one",counts:{kept:1,dropped:0},estimate:{units:1,credits:0}}) })
    vi.stubGlobal("fetch",upload)
    // Current jsdom does not implement File.text().
    vi.stubGlobal("File", class extends File { async text(){return csv} })
    preview.mockResolvedValue({ok:true, csv, count:1, limited:true})
    render(<RecoveryFlow {...base} urableEnabled provider="urable" />)
    const key = await screen.findByLabelText("Read-only API key") as HTMLInputElement
    fireEvent.change(key, {target:{value:"fake-read-key"}})
    fireEvent.click(screen.getByRole("button", {name:"Preview customers"}))
    expect(key.value).toBe("")
    await screen.findByText(/Check your columns/)
    expect(screen.getByText(/latest 500/)).toBeTruthy()
    expect(preview).toHaveBeenCalledWith("demo", "fake-read-key")
    expect(upload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", {name:/Looks right/}))
    await waitFor(()=>expect(upload).toHaveBeenCalledTimes(1))
    expect(upload.mock.calls[0][0]).toBe("/api/recovery/import")
    const body = upload.mock.calls[0][1].body as FormData
    expect(body.get("expected_shop_id")).toBe("demo")
    expect(body.get("source_type")).toBe("structured_csv")
    expect(String(body.get("csv_mapping"))).not.toContain("fake-read-key")
  })
})

describe("Integration sign-in window", () => {
  it("surfaces a denied Jobber connection only from the right window and origin", () => {
    const popup = { closed: false } as Window
    vi.spyOn(window, "open").mockReturnValue(popup)
    render(<ConnectionConnectButton href="/api/jobber/auth/start" />)
    fireEvent.click(screen.getByRole("button", {name:"Connect"}))
    const data = { source: "gradia-oauth", path: "/settings?jobber=denied" }
    const origin = window.location.origin
    fireEvent(window, new MessageEvent("message", { origin: "https://elsewhere.example", data, source: popup }))
    fireEvent(window, new MessageEvent("message", { origin, data, source: window }))
    expect(router.replace).not.toHaveBeenCalled()
    expect(router.refresh).not.toHaveBeenCalled()
    fireEvent(window, new MessageEvent("message", { origin, data, source: popup }))
    expect(router.replace).toHaveBeenCalledWith("/settings?jobber=denied#jobber", {scroll:false})
    expect(router.refresh).toHaveBeenCalledOnce()
  })
  it.each(["/settings?email=ok", "https://elsewhere.example", "/settings?jobber=ok&next=bad"])("won’t navigate to a mismatched destination %s", (path) => {
    const popup = { closed: false } as Window
    vi.spyOn(window, "open").mockReturnValue(popup)
    render(<ConnectionConnectButton href="/api/jobber/auth/start" />)
    fireEvent.click(screen.getByRole("button", {name:"Connect"}))
    fireEvent(window, new MessageEvent("message", { origin: window.location.origin, source: popup, data: { source: "gradia-oauth", path } }))
    expect(router.replace).not.toHaveBeenCalled()
  })
})
