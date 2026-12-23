import { readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

const customerPricingSurfaces = [
  "src/app/billing/page.tsx",
  "src/components/gradia/package-picker.tsx",
  "src/components/gradia/upgrade-note.tsx",
  "src/components/gradia/usage-meters.tsx",
  "src/components/gradia/commercial-billing-panel.tsx",
  "src/components/gradia/founder-pilot-terms.tsx",
  "src/lib/commercial-billing-view.ts",
]

describe("customer-facing billing claims", () => {
  it("does not publish superseded numeric plan, add-on or pack prices", () => {
    for (const file of customerPricingSurfaces) {
      const source = readFileSync(resolve(process.cwd(), file), "utf8")
      expect(source, file).not.toMatch(/\$(?:10|20|29|49)(?!\d)/)
    }
  })

  it("owner billing surfaces type no price; amounts come from the approved catalog", () => {
    for (const file of customerPricingSurfaces) {
      const source = readFileSync(resolve(process.cwd(), file), "utf8")
      expect(source, file).not.toMatch(/\$\d/)
    }
  })

  it("no message anywhere quotes a retired price or add-on", () => {
    const files = readdirSync(resolve(process.cwd(), "src"), { recursive: true, encoding: "utf8" }).filter((p) => /\.tsx?$/.test(p))
    for (const file of files) {
      const code = readFileSync(resolve(process.cwd(), "src", file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
      expect(code, file).not.toMatch(/\+\$29|950 credits|\$29\/mo/)
    }
  })

  it("cannot call the retired checkout or add-on, and buying is behind the switch", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/app/actions/billing.ts"),
      "utf8"
    )
    expect(source).not.toContain("createSubscriptionCheckoutSession")
    expect(source).not.toContain("createPackCheckoutSession")
    expect(source).not.toContain("addVoiceAddonItem")
    const buying = readFileSync(resolve(process.cwd(), "src/app/actions/packages.ts"), "utf8")
    expect(buying.match(/FEATURES\.checkout/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it("owner copy uses one set of words: shop, package, custom job, Gradia crew", () => {
    const source = readFileSync(resolve(process.cwd(), "src/lib/strings.ts"), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "")
    expect(source).not.toMatch(/\bworkspace\b|Gradia Agents?\b|\b[Vv]oice minutes\b|\btop up\b/)
  })
})
