import { readFileSync } from "node:fs"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { SetupReadinessView } from "@/components/gradia/setup-readiness-view"
import { channelReadiness, type ChannelKey, type ReadinessShop, type ReadinessState } from "@/lib/channel-readiness"
import { SIGNED_IN_PREFIXES } from "@/lib/supabase/middleware"
import { buildSetupJourney } from "@/lib/setup-journey"
import { buildSetupReadiness, type SetupFacts, type SetupShop, type SetupStepId } from "@/lib/setup-readiness"

const confirmedZone = { timezone_confirmed: { zone: "America/Los_Angeles", at: "2026-11-01T17:00:00.000Z" } }
const hours = { calendar: { working_hours: { mon: { open: "09:00", close: "17:00" } } }, ...confirmedZone }
const EMPTY = {
  name: "Shop", location: null, timezone: "America/Los_Angeles", settings: {}, voice_config: {}, plan: "free", voice_addon: false, voice_live: false,
  vapi_stale: false, voice_test_called_at: null, vapi_assistant_id: null, vapi_phone_number_id: null, twilio_phone_number: null, gradia_number_e164: null,
  aurinko_access_token_enc: null, aurinko_account_id: null,
} as SetupShop
const FULL = {
  ...EMPTY, location: "Portland", settings: hours, voice_config: { greeting: "Hi", tone: "warm" }, plan: "active", voice_addon: true,
  vapi_assistant_id: "a", vapi_phone_number_id: "p", twilio_phone_number: "+15035550142", gradia_number_e164: "+15035550142",
  aurinko_access_token_enc: "x", aurinko_account_id: 1,
} as SetupShop
const all = { email: true, calendar: true, sms: true, voice: true, crm: true }

function channels(shop: SetupShop, over: Partial<ReadinessShop> = {}, configured = true) {
  const on = { calls: configured, texting: configured, email: configured, meta: configured }
  return channelReadiness({ a2p_status: "unregistered", a2p_verified_at: null, byo_sms_verified: false, twilio_account_sid_enc: null,
    twilio_auth_token_enc: null, aurinko_subscription_id: null, ...shop, ...over } as ReadinessShop, { metaPageBindings: 0, configured: on })
}
const facts = (shop: SetupShop, over: Partial<SetupFacts> = {}): SetupFacts => ({
  shop, activeServices: shop === EMPTY ? 0 : 3, startingPoint: { status: "not_started", role: "owner", draft: null },
  channels: channels(shop), available: all, intake: null, ownerPhoneConfirmed: true, ...over,
})
const step = (f: SetupFacts, id: SetupStepId) => buildSetupReadiness(f).groups.flatMap((g) => g.steps).find((s) => s.id === id)!
const texting = (state: ReadinessState) => {
  const c = channels(FULL)
  return { ...c, texting: { ...c.texting, state, reasons: [] } } as Record<ChannelKey, (typeof c)["calls"]>
}

describe("setup readiness derivation", () => {
  it("a new shop has nothing complete, and one next step the owner can act on", () => {
    const r = buildSetupReadiness(facts(EMPTY))
    expect([r.complete, r.total, r.unknown]).toEqual([0, 9, 0])
    expect(r.next?.id).toBe("profile")
    expect(r.current).toBe("profile")
  })
  it("the default time zone is not the owner's choice: only a confirmed zone completes the profile", () => {
    // Legacy shop: column default, never confirmed.
    const legacy = step(facts({ ...FULL, timezone: "America/New_York", settings: { ...hours, timezone_confirmed: undefined } } as SetupShop), "profile")
    expect(legacy.state).toBe("needs_you")
    expect(legacy.detail).toBe("Missing: confirmed time zone")
    expect(legacy.hold).toMatchObject({ action: "Confirm time zone", href: "/settings#time-zone" })
    // Confirmed a different zone than the one stored now (changed outside the app): not confirmed.
    expect(step(facts({ ...FULL, timezone: "America/Chicago" } as SetupShop), "profile").state).toBe("needs_you")
    // An unusable stored value is never treated as confirmed.
    expect(step(facts({ ...FULL, timezone: "Mars/Olympus", settings: { ...hours, timezone_confirmed: { zone: "Mars/Olympus", at: "x" } } } as SetupShop), "profile").state).toBe("needs_you")
    expect(step(facts(FULL), "profile")).toMatchObject({ state: "complete", detail: "Name, location and confirmed time zone on file" })
    // Missing more than the zone still sends the owner to the shop profile.
    expect(step(facts(EMPTY), "profile").hold).toMatchObject({ href: "/onboarding?step=1" })
  })
  it("defaults are not evidence: unsaved hours and an unwritten greeting stay incomplete", () => {
    expect(step(facts({ ...FULL, settings: {} } as SetupShop), "hours_services").state).toBe("needs_you")
    expect(step(facts(FULL, { activeServices: 0 }), "hours_services").state).toBe("needs_you")
    expect(step(facts({ ...FULL, voice_config: { tone: "warm" } } as SetupShop), "greeting").state).toBe("needs_you")
  })
  it("configured is not live: every credential on file leaves calls off and go-live unfinished", () => {
    const r = buildSetupReadiness(facts(FULL))
    expect(r.groups.map((g) => [g.id, g.complete, g.steps.length])).toEqual([["basics", 3, 4], ["connections", 2, 3], ["proof", 0, 2]])
    expect(r.live.calls).toBe("off")
    expect(step(facts(FULL), "go_live").state).toBe("locked")
  })
  it("a placed test call is recorded as placed, with no outcome, and turns nothing live", () => {
    const shop = { ...FULL, voice_test_called_at: "2026-11-03T18:00:00Z" } as SetupShop
    const f = facts(shop, { channels: channels(shop) })
    expect(step(f, "test_call")).toMatchObject({ state: "complete", badge: "Placed", detail: "Call placed Nov 3. The result is not recorded" })
    expect(step(f, "go_live")).toMatchObject({ state: "needs_you", badge: "Your review" })
    expect(buildSetupReadiness(f).live.calls).toBe("off")
  })
  it("the live switch with a failing gate needs attention, never reads as live", () => {
    const f = facts({ ...FULL, voice_live: true } as SetupShop)
    expect(step(f, "go_live").state).toBe("attention")
    expect(buildSetupReadiness(f).live.calls).toBe("on_incomplete")
    const passing = { ...FULL, voice_live: true, voice_test_called_at: "2026-11-03T18:00:00Z" } as SetupShop
    expect(step(facts(passing, { channels: channels(passing) }), "go_live")).toMatchObject({ state: "complete", badge: "Switched on" })
  })
  it.each([
    ["ready", "complete"], ["in_progress", "in_review"], ["limited", "test_ready"], ["ready_to_test", "test_ready"],
    ["action_needed", "needs_you"], ["unavailable", "unavailable"], ["not_set_up", "not_started"],
  ] as const)("texting %s is %s; the owner's word alone never completes it", (state, expected) => {
    expect(step(facts(FULL, { channels: texting(state) }), "texting").state).toBe(expected)
  })
  it("test readiness follows the test-call guard's own conditions", () => {
    expect(buildSetupReadiness(facts(FULL)).test.state).toBe("ready")
    for (const over of [{ ownerPhoneConfirmed: false }, { shop: { ...FULL, vapi_stale: true } as SetupShop }, { shop: { ...FULL, plan: "past_due" } as SetupShop },
      { shop: { ...FULL, gradia_number_e164: null } as SetupShop }, { channels: channels(FULL, {}, false) }])
      expect(buildSetupReadiness(facts(FULL, over)).test.state).toBe("not_ready")
    expect(buildSetupReadiness(facts(FULL, { channels: null })).test.state).toBe("unknown")
  })
  it("unreadable sources are unknown: not complete, not missing, not the next task", () => {
    const r = buildSetupReadiness(facts(FULL, { activeServices: null, startingPoint: { status: "unavailable" }, channels: null }))
    expect(r.unknown).toBe(5) // services, starting point, texting, test call, go live
    expect(r.next).toBeNull()
    expect(r.live.messagesDetail).toBe("Could not be checked")
  })
  it("carrier review alone is not something to act on", () => {
    const shop = { ...FULL, voice_live: true, voice_test_called_at: "2026-11-03T18:00:00Z" } as SetupShop
    const r = buildSetupReadiness(facts(shop, {
      channels: { ...channels(shop), texting: texting("in_progress").texting },
      startingPoint: { status: "ready", revision: 2 } as SetupFacts["startingPoint"],
    }))
    expect(r.next).toBeNull()
    expect(r.current).toBe("texting")
  })
})

describe("setup readiness render", () => {
  const html = (f: SetupFacts) => {
    const setup = buildSetupReadiness(f)
    const journey = buildSetupJourney(setup, { agents: { status: "ok", canManage: true, focus: null, focusTest: null }, proof: { realLeads: 0, proven: false, waiting: 0 } })
    return renderToStaticMarkup(createElement(SetupReadinessView, { setup, journey }))
  }
  it("announces progress, opens exactly one hold-up, and keeps the test and live claims apart", () => {
    const out = html(facts(FULL))
    expect(out).toContain('role="progressbar"')
    expect(out).toContain('aria-valuetext="5 of 9 steps complete"')
    expect(out).toContain("5 of 9 on record.")
    expect(out.match(/<details open=""/g)).toHaveLength(1)
    expect(out).toContain("A connected account is not proof that a channel is ready.")
    expect(out).toContain("Calls not live")
    expect(out).not.toMatch(/Delivered|Answering calls|sample customers/)
    expect(out.match(/bg-primary text-primary-foreground/g)).toHaveLength(1)
  })
  it("never prints a stored credential or number", () => {
    expect(html(facts({ ...FULL, aurinko_access_token_enc: "secret-token" } as SetupShop))).not.toMatch(/secret-token|5035550142/)
  })
})

describe("route and source locks", () => {
  const src = (p: string) => readFileSync(p, "utf8")
  it("/setup is signed-in, titled, one link from the Playbook, and has its own skeleton", () => {
    expect(SIGNED_IN_PREFIXES).toContain("/setup")
    expect(src("src/components/gradia/page-title.tsx")).toContain('["/setup", "Setup"]')
    expect(src("src/components/gradia/app-sidebar.tsx")).toContain('{ href: "/playbook", label: STRINGS.playbook.title')
    expect(SIGNED_IN_PREFIXES).toContain("/playbook")
    expect(src("src/components/gradia/playbook/playbook-view.tsx")).toContain('href="/setup"')
    expect(src("src/app/(dashboard)/setup/loading.tsx")).toContain("@/components/ui/skeleton")
  })
  it("reads only, through the session-derived shop, with no provider or write path", () => {
    const loader = src("src/lib/data/setup-readiness.ts")
    expect(loader).toContain('import "server-only"')
    expect(loader).toContain("requireShop()")
    expect(loader).not.toMatch(/\.(insert|update|upsert|delete)\(|createServiceClient|startVoiceTestCall|runVoiceTestCall|setVoiceLive|fetch\(/)
    const view = src("src/components/gradia/setup-readiness-view.tsx")
    expect(view).not.toMatch(/"use client"|onClick|<form/)
  })
})
