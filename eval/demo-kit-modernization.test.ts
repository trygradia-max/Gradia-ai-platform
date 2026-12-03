import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const seed = readFileSync("scripts/seed-smoke.mjs", "utf8")
const runbook = readFileSync("docs/demo/INVESTOR_DEMO_RUNBOOK.md", "utf8")
const clearAction = readFileSync("src/app/actions/demo-data.ts", "utf8")

/** The object literal passed to the insert that stages one pending action type. */
function stagedPayload(actionType: string): string {
  const start = seed.indexOf(`action_type: "${actionType}"`)
  expect(start, actionType).toBeGreaterThan(-1)
  return seed.slice(start, seed.indexOf(".select(", start))
}

describe("investor demo kit", () => {
  it("refuses accidental remote service-role writes", () => {
    expect(seed).toContain('const ALLOW_REMOTE = has("--allow-remote")')
    expect(seed).toContain("Refusing to write demo rows to a remote Supabase target")
    expect(seed).toContain("if (!isLoopback && !ALLOW_REMOTE)")
  })

  it("does not seed a legacy agent identity", () => {
    expect(seed).not.toContain('.from("custom_agents")\n    .insert')
    expect(seed).toContain("create live in /agents/build (no legacy row seeded)")
  })

  it("seeds one cleanable draft-quote proposal with no price of its own", () => {
    const block = stagedPayload("create_quote")
    expect(block).toContain("smoke: true")
    expect(block).toContain('source: "demo"')
    expect(block).toContain('customer_name: "Ada Rivera (Demo)"')
    expect(block).toContain('services: ["Ceramic Coating (Demo)"]')
    expect(block).not.toMatch(/cents|price|discount/)
    expect(seed).toContain('.from("quotes").delete().eq("shop_id", shopId).eq("internal_note", "[smoke-seed]")')
    expect(runbook).toContain("Draft quote")
  })

  it("tells one story: the new lead and the draft quote are the same synthetic person, each with a logged reason", () => {
    const lead = stagedPayload("create_lead")
    const quote = stagedPayload("create_quote")
    for (const block of [lead, quote]) {
      expect(block).toContain('customer_name: "Ada Rivera (Demo)"')
      expect(block).toContain('phone: "+15550000101"')
      expect(block).toContain('car_info: "2022 Tesla Model Y, white"')
    }
    // She is a known customer whose vehicle size is on file, so the menu price is exact.
    expect(seed).toMatch(/customer_id: ada, year: 2022, make: "Tesla", model: "Model Y", color: "White", size_class: "truck_suv"/)
    expect(seed).toContain('name: "Ceramic Coating (Demo)"')
    expect(seed).toMatch(/base_price_by_size: \{ sedan: 60000, truck_suv: 70000 \}/)
    // Both proposals carry a decision-log row, labelled as seeded.
    expect(seed).toMatch(/pending_action_id: pendingLead\.id, source: "demo"/)
    expect(seed).toMatch(/pending_action_id: pendingQuote\.id, source: "demo"/)
    // The quote names the lead proposal it belongs to (its real causal reference), so the
    // approved draft links to the saved lead. The lead is staged first so its id exists.
    expect(quote).toContain("lead_action_id: pendingLead.id")
    expect(quote).not.toMatch(/lead_id:/)
    expect(seed.indexOf("const pendingLead = must(")).toBeLessThan(seed.indexOf("const pendingQuote = must("))
    // The queue still reads lead, then quote (newest first).
    expect(lead).toContain("created_at: minutesAgo(120)")
    expect(quote).toContain("created_at: minutesAgo(121)")
    // Her message is the evidence behind the lead.
    expect(seed).toContain("What would ceramic coating cost?")
  })

  it("labels every person and service as synthetic without showing technical markers", () => {
    for (const name of ["Ada Rivera (Demo)", "Cy Brooks (Demo)", "Bo Tran (Demo)", "Dee Walker (Demo)", "Eli Moss (Demo)"]) {
      expect(seed).toContain(`"${name}"`)
    }
    // The old visible markers are cleanup-only now.
    expect(seed).not.toMatch(/name: "SMOKE:|customer_name: "SMOKE:/)
    expect(seed).not.toMatch(/(pin_notes|notes|content): "[^"]*\[smoke-seed\]/)
    // Synthetic contact details only.
    expect(seed.match(/\+1555000\d{4}/g)?.length).toBeGreaterThan(5)
    expect(seed).not.toMatch(/@(?!example\.com)[a-z0-9-]+\.[a-z]+/i)
  })

  it("removes exactly the marked rows and the rows linked to a demo customer, in the seed and the Settings action alike", () => {
    expect(seed).toContain('.or("name.like.SMOKE:%,source.eq.demo")')
    expect(seed).toContain('.from("leads").delete().eq("shop_id", shopId).in("customer_id", demoIds)')
    expect(seed).toContain('.from("appointments").delete().eq("shop_id", shopId).in("customer_id", demoIds)')
    expect(seed).toContain('.like("description", `%${MARKER}%`)')
    expect(clearAction).toContain('.or("name.like.SMOKE:%,source.eq.demo")')
    expect(clearAction).toMatch(/from\("leads"\)[\s\S]{0,140}\.in\("customer_id", demoIds\)/)
    expect(clearAction).toMatch(/from\("appointments"\)[\s\S]{0,140}\.in\("customer_id", demoIds\)/)
    expect(clearAction).toContain('.like("description", "%[smoke-seed]%")')
    // A failed lookup removes nothing rather than guessing.
    expect(clearAction).toContain("Demo rows could not be identified. Nothing was removed.")
  })

  it("never changes the shop's time zone and places jobs in it (reversible: only marked rows are written)", () => {
    // No write to shops.timezone anywhere in the seed; --clean-only could not undo one.
    expect(seed).not.toMatch(/update\(\{\s*timezone/)
    expect(seed).not.toContain('valOf("--timezone")')
    expect(seed).toContain('if (has("--timezone"))')
    // Tomorrow's job is 10:00 on the shop's clock, not the machine's.
    expect(seed).toContain("const tomorrow = shopLocalInstant(Date.now(), shopZone, 1, 10)")
    expect(seed).not.toMatch(/setHours\(/)
    expect(runbook).not.toContain("--timezone")
  })

  it("uses the governed seven-step builder in the demo story", () => {
    for (const step of ["Job", "Schedule", "Tools", "Knowledge", "Limits", "Test", "Activate"]) {
      expect(runbook).toContain(`${step}:`)
    }
    expect(runbook).toContain("immutable revision")
    expect(runbook).toContain("owner-reviewed shop knowledge")
  })
})
