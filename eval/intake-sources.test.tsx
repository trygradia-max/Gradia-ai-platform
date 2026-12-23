import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock("server-only", () => ({}))
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }))

import { CallReviewList } from "@/components/gradia/call-review/call-list"
import { SetupReadinessView } from "@/components/gradia/setup-readiness-view"
import { channelReadiness, type ReadinessFacts, type ReadinessShop } from "@/lib/channel-readiness"
import { loadIntakeSourceEvidence } from "@/lib/data/intake-sources"
import { buildIntakeSources, type IntakeSourceEvidence } from "@/lib/intake-sources"
import { buildSetupJourney, type JourneyFacts } from "@/lib/setup-journey"
import { buildSetupReadiness, type SetupShop } from "@/lib/setup-readiness"

/**
 * Setup names every place an inquiry can come from and what has been shown to work.
 * Only a real inquiry makes one "Receiving": a saved setting, a connected account and
 * Gradia's own test never do.
 */

const ID = "11111111-1111-4111-8111-111111111111"
const SHOP = "22222222-2222-4222-8222-222222222222"
const AT = "2026-12-14T18:00:00Z"
const shop = {
  name: "Shop", location: null, timezone: "America/Los_Angeles", settings: {}, voice_config: {}, plan: "free", voice_addon: false, voice_live: false, vapi_stale: false,
  voice_test_called_at: null, vapi_assistant_id: null, vapi_phone_number_id: null, twilio_phone_number: null, gradia_number_e164: null, aurinko_access_token_enc: null, aurinko_account_id: null,
} as SetupShop
const NUMBER = { twilio_phone_number: "+15035550142", gradia_number_e164: "+15035550142" }
const evidence = (website: Partial<IntakeSourceEvidence["website"]> = {}, over: Partial<IntakeSourceEvidence> = {}): IntakeSourceEvidence => ({
  website: { forms: 0, enabled: 0, tested: 0, received: 0, last_inquiry_at: null, ...website }, last_text_at: null, waiting: 0, next_inquiry_id: null, ...over,
})
const channels = (over: Partial<ReadinessShop> = {}, facts: Partial<ReadinessFacts> = {}) =>
  channelReadiness({ a2p_status: "unregistered", a2p_verified_at: null, byo_sms_verified: false, twilio_account_sid_enc: null, twilio_auth_token_enc: null, aurinko_subscription_id: null, ...shop, ...over } as ReadinessShop,
    { metaPageBindings: 0, configured: { calls: true, texting: true, email: true, meta: true }, ...facts })
const source = (id: string, facts: Partial<Parameters<typeof buildIntakeSources>[0]> = {}) =>
  buildIntakeSources({ evidence: evidence(), channels: channels(), zone: "America/Los_Angeles", ...facts }).find((s) => s.id === id)!

describe("website form", () => {
  it.each([
    [{}, "not_started", "Set up your form"],
    [{ forms: 1 }, "needs_you", "Turn on your form"],
    [{ forms: 1, enabled: 1 }, "test_ready", "Test your form"],
    [{ forms: 1, enabled: 1, tested: 1 }, "test_ready", "Test your form"],
    [{ forms: 2, enabled: 2, tested: 2, received: 1, last_inquiry_at: AT }, "test_ready", "Test your form"],
    [{ forms: 1, enabled: 1, received: 1, last_inquiry_at: AT }, "complete", "Manage your form"],
    // An inquiry from before the form was switched off or moved proves nothing about it now.
    [{ forms: 1, enabled: 0, last_inquiry_at: AT }, "needs_you", "Turn on your form"],
    [{ forms: 1, enabled: 1, received: 0, last_inquiry_at: AT }, "test_ready", "Test your form"],
  ] as const)("%j is %s", (website, state, label) => {
    expect(source("website", { evidence: evidence(website) })).toMatchObject({ state, action: { label, href: "/settings?manage=website#website" } })
  })
  it("a passed test says what it proved and what it did not", () => {
    const tested = source("website", { evidence: evidence({ forms: 1, enabled: 1, tested: 1 }) })
    expect(tested.badge).toBe("Ready to test")
    expect(tested.detail).toBe("Gradia's side passed its test. Send one inquiry from your own website to check the installed form.")
    expect(source("website", { evidence: evidence({ forms: 1, enabled: 1, received: 1, last_inquiry_at: AT }) })).toMatchObject({ badge: "Receiving", detail: "Last inquiry arrived Dec 14." })
  })
})

describe("texts and Facebook lead ads", () => {
  it("a saved number is not receiving until a text arrives, and held replies are said apart", () => {
    expect(source("texting")).toMatchObject({ state: "not_started", action: { label: "Get a number" } })
    expect(source("texting", { channels: channels(NUMBER) })).toMatchObject({ state: "test_ready", detail: expect.stringContaining("No text has arrived yet") })
    const arrived = evidence({}, { last_text_at: AT })
    expect(source("texting", { channels: channels(NUMBER), evidence: arrived })).toMatchObject({ state: "complete", detail: "Last text arrived Dec 14. Replies are held until your registration is complete." })
    expect(source("texting", { channels: channels({ ...NUMBER, a2p_status: "approved", a2p_verified_at: new Date().toISOString() }), evidence: arrived }).detail).toBe("Last text arrived Dec 14.")
    // The number was removed: an old text does not keep the source alive.
    expect(source("texting", { evidence: arrived }).state).toBe("not_started")
  })
  it("a connected page is receiving only after a lead's details arrived", () => {
    const meta = (metaPageBindings: number, verified = 0, received = 0, failing = 0) =>
      source("meta", { channels: channels({}, { metaPageBindings, metaEvidence: { verified, received, failing } }) })
    expect(meta(0)).toMatchObject({ state: "not_started", action: { label: "Connect your page", href: "/settings#meta" } })
    expect([meta(1).state, meta(1, 1).state, meta(1, 1, 1, 1).state, meta(1, 1, 1).state]).toEqual(["test_ready", "test_ready", "attention", "complete"])
  })
  it("a channel this deployment lacks offers nothing to fix", () => {
    const off = channels({}, { configured: { calls: false, texting: false, email: false, meta: false } })
    for (const id of ["texting", "meta"]) expect(source(id, { channels: off })).toMatchObject({ state: "unavailable", action: null })
  })
})

describe("calls the owner answers", () => {
  it("says Call Copilot is not available, because no route hands it a live call", () => {
    expect(source("copilot")).toMatchObject({ state: "unavailable", action: null, detail: expect.stringContaining("does not hear or record any call") })
    const routes = readdirSync("src/app", { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => readFileSync(join("src/app", f), "utf8"))
    // If this fails, live capture was wired up: update the Setup row and the call review empty state with it.
    expect(routes.filter((code) => /call-copilot\/(ingress|provider-seam|transcript)"/.test(code))).toEqual([])
  })
  it("the empty call review page says the same, instead of promising calls will appear", () => {
    const html = renderToStaticMarkup(createElement(CallReviewList, { list: { items: [], next_cursor: null } as never, hrefFor: (id) => id, baseHref: "/calls/copilot", nextHref: null, isFirstPage: true }))
    expect(html).toContain("Call Copilot is not available yet. It does not hear or record any call")
  })
})

describe("evidence that cannot be read", () => {
  beforeEach(() => { mocks.rpc.mockReset(); vi.spyOn(console, "error").mockImplementation(() => {}) })
  it("is unknown on every source, never 'nothing arrived'", () => {
    const all = buildIntakeSources({ evidence: null, channels: null, zone: "America/Los_Angeles" })
    expect(all.map((s) => s.state)).toEqual(["unknown", "unknown", "unknown", "unavailable"])
    expect(all[0].detail).toBe("This could not be checked. Nothing is assumed.")
  })
  it("the read is owner-scoped and fails closed on an error, a malformed reply or a throw", async () => {
    const good = evidence({ forms: 1 }, { waiting: 1, next_inquiry_id: ID })
    mocks.rpc.mockResolvedValue({ data: good, error: null })
    expect(await loadIntakeSourceEvidence(SHOP)).toEqual(good)
    expect(mocks.rpc).toHaveBeenCalledWith("intake_source_evidence", { p_shop: SHOP })
    for (const reply of [{ data: null, error: { code: "42501" } }, { data: { ...good, waiting: -1 }, error: null }, { data: null, error: null }]) {
      mocks.rpc.mockResolvedValue(reply)
      expect(await loadIntakeSourceEvidence(SHOP)).toBeNull()
    }
    mocks.rpc.mockRejectedValue(Error("offline"))
    expect(await loadIntakeSourceEvidence(SHOP)).toBeNull()
  })
})

describe("Setup", () => {
  const activeAgent = { agentId: ID, name: "Follow-up", governance: "governed", lifecycle: "active", enabled: true, activeRevision: { revision: 1 }, latestRevision: { revision: 1 } }
  const page = (intake: IntakeSourceEvidence | null, proof: JourneyFacts["proof"]) => {
    const setup = buildSetupReadiness({
      shop: { ...shop, location: "Portland", settings: { calendar: { working_hours: { mon: { open: "09:00", close: "17:00" } } }, timezone_confirmed: { zone: "America/Los_Angeles", at: AT } } } as SetupShop,
      activeServices: 3, startingPoint: { status: "ready", revision: 1 } as never, channels: channels(), available: { email: true, calendar: true, sms: true, voice: true, crm: true }, intake, ownerPhoneConfirmed: false,
    })
    const journey = buildSetupJourney(setup, { agents: { status: "ok", canManage: true, focus: activeAgent as never, focusTest: null }, proof })
    return { setup, journey, html: renderToStaticMarkup(createElement(SetupReadinessView, { setup, journey })) }
  }
  it("shows every source with its own state, and still exactly one primary action", () => {
    const { html } = page(evidence({ forms: 1, enabled: 1 }), { realLeads: 0, proven: false, waiting: 0 })
    expect([...html.matchAll(/data-source="(\w+)" data-state="(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`)).toEqual(["website:test_ready", "meta:not_started", "texting:not_started", "copilot:unavailable"])
    expect(html).toContain('href="/settings?manage=website#website"')
    expect(html.match(/bg-primary text-primary-foreground/g)).toHaveLength(1)
  })
  it("an inquiry that already arrived is the way to the first lead, not a form to type one in", () => {
    const href = `/intake/${ID}?shop=${SHOP}`
    const { journey } = page(evidence(), { realLeads: 0, proven: false, waiting: 0, inquiry: { count: 1, href } })
    expect(journey.next).toEqual({ label: "Open the inquiry", href })
    expect(journey.stages[4].detail).toBe("An inquiry arrived and is not a lead yet")
    // With a real lead on file, the next step is that lead's.
    expect(page(evidence(), { realLeads: 1, proven: false, waiting: 0, inquiry: { count: 1, href } }).journey.next).toEqual({ label: "Open your pipeline", href: "/customers" })
    // Unread or none: the old step stands, and nothing is said about inquiries.
    expect(page(null, { realLeads: 0, proven: false, waiting: 0, inquiry: null }).journey.next).toEqual({ label: "Add your first lead", href: "/customers" })
  })
})
