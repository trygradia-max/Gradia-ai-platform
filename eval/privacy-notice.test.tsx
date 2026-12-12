// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeAll, describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  notFound: () => { throw new Error("not found") },
}))
vi.mock("@/app/actions/meta-lead-ads", () => ({
  cancelMetaLeadPick: vi.fn(), connectMetaLeadPage: vi.fn(), disconnectMetaLeadPage: vi.fn(), retryMetaLeadDetails: vi.fn(),
}))
vi.mock("@/app/actions/quote-response", () => ({
  respondToQuote: vi.fn(),
  loadPublicQuote: async () => ({
    status: "sent", total_cents: 10_000, discount_cents: 0, customer_note: null, valid_until: null, vehicles: null,
    line_items: [{ name: "Wash", price_cents: 10_000 }], customers: { name: "Sample Customer" },
    shops: { name: "Sample Shop", location: null, phone: null, voice_config: null },
  }),
}))

import LoginPage from "@/app/login/page"
import HowItWorksPage from "@/app/how-it-works/page"
import PrivacyPage, { metadata } from "@/app/privacy/page"
import PublicQuotePage from "@/app/q/[token]/page"
import { MetaLeadAdsCard } from "@/components/gradia/meta-lead-ads-card"
import { EXPORT_ENTITIES, EXPORT_ROW_LIMIT } from "@/lib/export-data"
import { META_COOKIE_SECONDS } from "@/lib/meta-lead-session"
import { PRIVACY_CONTACT, PRIVACY_SECTIONS, PRIVACY_UPDATED } from "@/lib/privacy-notice"
import { RETENTION_DAYS } from "@/lib/recovery/retention"
import { PUBLIC_PAGE_PATHS, pathRequiresSession } from "@/lib/supabase/middleware"

let page: Document
const section = (id: string) => page.getElementById(id)?.textContent ?? ""
beforeAll(() => {
  page = new DOMParser().parseFromString(renderToStaticMarkup(<PrivacyPage />), "text/html")
})
const links = (markup: string) =>
  [...new DOMParser().parseFromString(markup, "text/html").querySelectorAll("a")].filter((a) => a.getAttribute("href")?.startsWith("/privacy"))

describe("/privacy is a public, self-contained page", () => {
  it("is on the public list and never asks for a session", () => {
    expect(PUBLIC_PAGE_PATHS).toContain("/privacy")
    expect(pathRequiresSession("/privacy")).toBe(false)
    const source = readFileSync("src/app/privacy/page.tsx", "utf8")
    expect(source).not.toMatch(/requireUser|requireShop|getOptionalShop|supabase|cookies\(|headers\(|searchParams|force-dynamic/)
  })

  it("has one h1, labelled sections, a working contents list and a date", () => {
    expect(page.querySelectorAll("h1")).toHaveLength(1)
    expect(page.querySelectorAll("main")).toHaveLength(1)
    const ids = [...page.querySelectorAll("section")].map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const s of page.querySelectorAll("section")) expect(page.getElementById(s.getAttribute("aria-labelledby")!)?.tagName).toBe("H2")
    const targets = [...page.querySelectorAll("nav a")].map((a) => a.getAttribute("href"))
    expect(targets).toEqual(ids.map((id) => `#${id}`))
    expect(page.body.textContent).toContain(`Last updated ${PRIVACY_UPDATED}`)
    expect(metadata.title).toBe("Privacy notice")
    expect(metadata.robots).toBeUndefined()
  })
})

describe("what the notice covers", () => {
  it("has every required section", () => {
    expect(PRIVACY_SECTIONS.map((s) => s.id)).toEqual([
      "roles", "information", "facebook-leads", "use", "ai", "contacting-customers", "sharing",
      "cookies", "security", "retention", "choices", "deletion", "other", "contact",
    ])
  })

  it("separates the shop's role from Gradia's and names the data actually held", () => {
    expect(section("roles")).toContain("the shop decides whose information goes in")
    expect(section("roles")).toContain("on the shop’s behalf")
    for (const word of ["team members", "tax ID", "vehicle details", "delivery status", "transcript", "recording", "Quotes and appointments", "approvals", "invoices", "opt-out records", "IP address"]) {
      expect(section("information"), word).toContain(word)
    }
  })

  it("discloses Meta lead data: what arrives, why, the limits and how to stop it", () => {
    const text = section("facebook-leads")
    for (const phrase of [
      "name and ID", "access key for that page", "lead, form and page IDs", "name, phone, email",
      "not treated as consent", "Gradia does not sell it", "disconnect the page in Settings", "stay in the shop’s records",
    ]) expect(text, phrase).toContain(phrase)
    expect(text).toContain(`up to ${META_COOKIE_SECONDS / 60} minutes`)
    expect(page.getElementById("deletion")?.textContent).toContain("Facebook page if you filled in a lead form")
  })

  it("keeps outbound under approval and consent", () => {
    const text = section("contacting-customers")
    expect(text).toContain("wait for the shop’s approval by default")
    expect(text).toContain("Approval does not replace consent")
    expect(text).toContain("Reply STOP")
  })

  it("gives one contact, from the one constant", () => {
    expect(section("contact")).toContain(PRIVACY_CONTACT.company)
    const mail = [...page.querySelectorAll('a[href^="mailto:"]')].map((a) => a.getAttribute("href"))
    expect(mail.length).toBeGreaterThanOrEqual(2)
    expect(new Set(mail)).toEqual(new Set([`mailto:${PRIVACY_CONTACT.email}`]))
  })
})

describe("the notice matches the code and the approved defaults", () => {
  it("uses the provisional retention defaults and says clean-up is incomplete", () => {
    const memory = readFileSync("docs/architecture/GRADIA_MEMORY.md", "utf8")
    expect(memory).toContain("| Raw audio | 30 days |")
    expect(memory).toContain("| Message and transcript content | 12 months |")
    expect(memory).toContain("| Rejected memory candidates | 90 days |")
    const text = section("retention")
    for (const phrase of ["provisional", "Call recordings: 30 days.", "Message and transcript content: 12 months.", "a shop rejected: 90 days.", "Automatic clean-up is not running for all of these yet", "obligations"]) expect(text, phrase).toContain(phrase)
    expect(text).toContain(`within ${RETENTION_DAYS} days if it does not`)
  })

  it("describes the export that exists", () => {
    for (const entity of EXPORT_ENTITIES) expect(section("choices")).toContain(entity)
    expect(section("choices")).toContain(`${EXPORT_ROW_LIMIT.toLocaleString("en-US")} records`)
  })

  it("names every outside service the app calls", () => {
    const named: Record<string, string> = {
      "anthropic.com": "Anthropic", "openai.com": "OpenAI", "vapi.ai": "Vapi", "twilio.com": "Twilio", "aurinko.io": "Aurinko",
      "stripe.com": "Stripe", "resend.com": "Resend", "getjobber.com": "Jobber", "facebook.com": "Meta",
    }
    const hosts = new Set<string>()
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (/\.tsx?$/.test(entry.name)) {
          for (const m of readFileSync(path, "utf8").matchAll(/https:\/\/(?:[a-z0-9-]*api|graph|trusthub|messaging)\.([a-z0-9-]+\.[a-z]+)/g)) hosts.add(m[1])
        }
      }
    }
    walk("src")
    expect([...hosts].sort()).toEqual(Object.keys(named).sort())
    for (const name of [...Object.values(named), "Supabase", "Vercel", "Google", "Sentry", "ElevenLabs"]) expect(section("sharing"), name).toContain(name)
  })

  it("can say there are no analytics or advertising cookies", () => {
    const { dependencies } = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string> }
    expect(Object.keys(dependencies).filter((d) => /analytics|posthog|mixpanel|segment|gtag|pixel|speed-insights/i.test(d))).toEqual([])
    expect(section("cookies")).toContain("does not set advertising or analytics cookies")
  })

  it("makes no claim Gradia cannot support", () => {
    const text = page.body.textContent!
    for (const claim of [
      /HIPAA|SOC ?2|ISO ?27001|GDPR|CCPA|PCI/i,
      /certifi|compliant|compliance/i,
      /bank-level|military-grade|end-to-end encrypt|(?:completely|100%|fully) secure(?!,)/i,
      /(?:never|do not|don’t|not) shared? (?:your |any )?(?:data|information) with (?:anyone|third)/i,
      /zero[- ](?:data|retention)/i,
      /(?:never|not) (?:sent to|processed by) (?:an? |any )?(?:AI|model)/i,
      /within \d+ (?:business )?(?:days|hours) of (?:your|a) request/i,
      /permanently|immediately delete/i,
    ]) expect(text, String(claim)).not.toMatch(claim)
    expect(text).toContain("No system is completely secure")
    expect(text).toContain("sends them the message, customer, vehicle and shop information")
  })
})

describe("where it is linked", () => {
  it("is linked once from sign-in, how-it-works, the customer quote page and the Facebook connection", async () => {
    expect(links(renderToStaticMarkup(<LoginPage />)).map((a) => a.textContent)).toEqual(["Privacy"])
    expect(links(renderToStaticMarkup(<HowItWorksPage />)).map((a) => a.textContent)).toEqual(["Privacy"])
    expect(links(renderToStaticMarkup(await PublicQuotePage({ params: Promise.resolve({ token: "t" }) })))).toHaveLength(1)
    const card = links(renderToStaticMarkup(
      <MetaLeadAdsCard state={{ configured: true, pages: [], choices: null, choicesFailed: false }} callbackStatus={null} />,
    ))
    expect(card.map((a) => a.getAttribute("href"))).toEqual(["/privacy#facebook-leads"])
    expect(page.getElementById("facebook-leads")).not.toBeNull()
  })
})
