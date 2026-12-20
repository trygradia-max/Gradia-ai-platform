import { readFileSync } from "node:fs"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { DemoWorkspaceCard } from "@/components/gradia/demo-workspace-card"
import type { ChannelKey, ChannelReadiness, ReadinessState } from "@/lib/channel-readiness"
import { demoWorkspaceRows, type DemoChannelRow } from "@/lib/demo-workspace"
import type { IntakeSourceEvidence } from "@/lib/intake-sources"

const channel = (key: ChannelKey, state: ReadinessState): ChannelReadiness => ({ channel: key, state, reasons: [], message: `${key}:${state}` })
const channels = (state: ReadinessState = "not_set_up", over: Partial<Record<ChannelKey, ReadinessState>> = {}): Record<ChannelKey, ChannelReadiness> => ({
  calls: channel("calls", over.calls ?? state),
  texting: channel("texting", over.texting ?? state),
  email: channel("email", over.email ?? state),
  meta: channel("meta", over.meta ?? state),
})
const evidence = (over: Partial<IntakeSourceEvidence["website"]> = {}, lastText: string | null = null): IntakeSourceEvidence => ({
  website: { forms: 1, enabled: 1, tested: 0, received: 0, last_inquiry_at: null, ...over },
  last_text_at: lastText,
  waiting: 0,
  next_inquiry_id: null,
})
const demo = { customers: 5, sampleMessages: 3 }
const rows = (facts: Partial<Parameters<typeof demoWorkspaceRows>[0]> = {}) =>
  demoWorkspaceRows({ footprint: demo, evidence: evidence(), channels: channels(), zone: "America/Los_Angeles", ...facts })!
const byId = (list: DemoChannelRow[], id: DemoChannelRow["id"]) => list.find((r) => r.id === id)!

describe("demo workspace channel honesty", () => {
  it("is shown only for a workspace that holds the demo kit's rows", () => {
    expect(demoWorkspaceRows({ footprint: null, evidence: evidence(), channels: channels(), zone: "UTC" })).toBeNull()
    expect(demoWorkspaceRows({ footprint: { customers: 0, sampleMessages: 0 }, evidence: evidence(), channels: channels(), zone: "UTC" })).toBeNull()
    expect(demoWorkspaceRows({ footprint: { customers: 1, sampleMessages: 0 }, evidence: evidence(), channels: channels(), zone: "UTC" })).not.toBeNull()
  })

  it("nothing is Real because it was seeded, connected or switched on", () => {
    // Seeded customers and sample messages, a switched-on form, every channel connected and ready:
    // still no real inquiry, text, call or lead has arrived.
    const list = rows({ evidence: evidence(), channels: channels("ready", { meta: "ready_to_test" }) })
    expect(list.filter((r) => r.label === "real")).toEqual([])
    expect(byId(list, "website").label).toBe("waiting")
    expect(byId(list, "texts").label).toBe("waiting")
    expect(byId(list, "calls").label).toBe("waiting")
  })

  it("the sample conversation is the one Simulated line, and says it never arrived on a channel", () => {
    const sample = byId(rows(), "sample")
    expect(sample).toMatchObject({ label: "simulated" })
    expect(sample.detail).toContain("3 sample messages")
    expect(sample.detail).toMatch(/did not arrive on any channel/)
    expect(rows().filter((r) => r.label === "simulated")).toHaveLength(1)
    // No sample messages, no Simulated line.
    expect(rows({ footprint: { customers: 5, sampleMessages: 0 } }).some((r) => r.id === "sample")).toBe(false)
  })

  it("the website form is Real only after a real request arrived since it last changed", () => {
    expect(byId(rows({ evidence: evidence({ forms: 0, enabled: 0 }) }), "website").label).toBe("not_configured")
    expect(byId(rows({ evidence: evidence({ enabled: 0 }) }), "website").label).toBe("blocked")
    expect(byId(rows({ evidence: evidence({ tested: 1 }) }), "website").label).toBe("waiting") // Gradia's own test is not an inquiry
    expect(byId(rows({ evidence: null }), "website")).toMatchObject({ label: "not_configured", detail: expect.stringContaining("could not be checked") })
    const real = byId(rows({ evidence: evidence({ received: 1, last_inquiry_at: "2026-12-19T18:00:00Z" }) }), "website")
    expect(real.label).toBe("real")
    expect(real.detail).toContain("Dec 19")
    // Real transport, but the content is the presenter's: the line says so.
    expect(real.detail).toContain("may be demo content")
  })

  it("texts are Real only after a real text arrived, and say when replies are held", () => {
    expect(byId(rows({ channels: channels("not_set_up") }), "texts").label).toBe("not_configured")
    expect(byId(rows({ channels: channels("unavailable") }), "texts").label).toBe("blocked")
    expect(byId(rows({ channels: channels("action_needed") }), "texts").label).toBe("blocked")
    expect(byId(rows({ evidence: evidence({}, "2026-12-19T18:00:00Z"), channels: channels("ready") }), "texts")).toMatchObject({ label: "real" })
    expect(byId(rows({ evidence: evidence({}, "2026-12-19T18:00:00Z"), channels: channels("in_progress") }), "texts").detail).toContain("held")
  })

  it("a call is never Real here, and Facebook is Real only when a lead has arrived", () => {
    for (const state of ["not_set_up", "unavailable", "action_needed", "in_progress", "limited", "ready_to_test", "ready"] as const) {
      expect(byId(rows({ channels: channels(state) }), "calls").label).not.toBe("real")
    }
    expect(byId(rows({ channels: channels("ready_to_test") }), "meta").label).toBe("waiting")
    expect(byId(rows({ channels: channels("ready") }), "meta").label).toBe("real")
    expect(byId(rows({ channels: channels("unavailable") }), "meta").label).toBe("blocked")
    // Readiness that could not be read is not a connection.
    expect(byId(rows({ channels: null }), "meta").label).toBe("not_configured")
  })

  it("renders every line as icon plus text, with no vendor, credential or environment names", () => {
    // One line per label, so every look is rendered.
    const all: DemoChannelRow[] = [
      byId(rows({ evidence: evidence({ received: 1, last_inquiry_at: "2026-12-19T18:00:00Z" }) }), "website"),
      { ...byId(rows(), "website"), id: "texts" },
      { ...byId(rows({ evidence: evidence({ enabled: 0 }) }), "website"), id: "calls" },
      { ...byId(rows(), "calls"), id: "meta" },
      byId(rows(), "sample"),
    ]
    expect(new Set(all.map((r) => r.label))).toEqual(new Set(["real", "waiting", "blocked", "not_configured", "simulated"]))
    const html = renderToStaticMarkup(createElement(DemoWorkspaceCard, { rows: all }))
    for (const label of ["Real", "Simulated", "Waiting", "Not configured", "Blocked"]) expect(html).toMatch(new RegExp(`>${label}<|${label}</span>`))
    expect(html.match(/<svg/g)?.length).toBe(5)
    expect(html).toContain('aria-hidden="true"')
    expect(html).not.toMatch(/twilio|vapi|supabase|stripe|\benv\b|token|credential|webhook/i)
    expect(html).toContain("Demo workspace")
  })

  it("the page shows it only inside the owner's Settings, above Clear demo data, from owner-session reads", () => {
    const page = readFileSync("src/app/(dashboard)/settings/page.tsx", "utf8")
    expect(page.indexOf("<DemoWorkspaceCard")).toBeLessThan(page.indexOf("<ClearDemoDataCard"))
    expect(page).toContain("{demoRows ? <DemoWorkspaceCard rows={demoRows} /> : null}")
    const loader = readFileSync("src/lib/data/demo-workspace.ts", "utf8")
    expect(loader).toContain('createClient } from "@/lib/supabase/server"')
    expect(loader).not.toContain("createServiceClient")
    expect(loader.match(/\.eq\("shop_id", shopId\)/g)).toHaveLength(2)
  })
})
