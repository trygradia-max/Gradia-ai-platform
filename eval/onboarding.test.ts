import { describe, it, expect } from "vitest"

import {
  carrierApprovalCopy,
  deriveWizardStep,
  messageApprovalCopy,
  needsOnboarding,
  showsDetailingFields,
} from "@/lib/onboarding"

/**
 * Four-step setup: business → calendar → customers → leads. A saved step in that
 * order wins, so a refresh returns to the same place.
 */

describe("deriveWizardStep — saved progress", () => {
  it("no shop → step 1", () => {
    expect(deriveWizardStep(null)).toBe(1)
  })
  it("a saved setup step is where the owner left off", () => {
    for (const step of [1, 5, 6, 7]) expect(deriveWizardStep({ settings: { onboarding_step: step } })).toBe(step)
  })
  it("a place saved under the earlier order, or none, resumes at the calendar", () => {
    for (const step of [2, 3, 4, 10, "5", undefined]) expect(deriveWizardStep({ settings: { onboarding_step: step } })).toBe(5)
  })
})

describe("detailing fields follow the saved business kind", () => {
  it("defaults to detailing when the kind was never saved", () => {
    expect(showsDetailingFields({})).toBe(true)
    expect(showsDetailingFields(null)).toBe(true)
  })

  it("hides vehicle fields only for a general business", () => {
    expect(showsDetailingFields({ business_kind: "general" })).toBe(false)
    expect(showsDetailingFields({ business_kind: "detailing" })).toBe(true)
  })
})

describe("approval status copy", () => {
  it("names carrier states in plain language", () => {
    expect(carrierApprovalCopy("none").label).toBe("Not started")
    expect(carrierApprovalCopy("brand_pending").label).toBe("Waiting for approval")
    expect(carrierApprovalCopy("approved").label).toBe("Approved")
    expect(carrierApprovalCopy("rejected").label).toBe("Needs a fix")
  })

  it("says texts wait for approval unless the owner turned that off", () => {
    expect(messageApprovalCopy("suggest").label).toBe("Waiting for you")
    expect(messageApprovalCopy("autonomous").detail).toMatch(/still wait/)
  })
})

describe("needsOnboarding — the dashboard gate", () => {
  it("gates only shops explicitly marked onboarding_done:false", () => {
    expect(needsOnboarding({ onboarding_done: false })).toBe(true)
  })

  it("finished wizard → no gate", () => {
    expect(needsOnboarding({ onboarding_done: true })).toBe(false)
  })

  it("existing shops (no key / no settings) are never trapped", () => {
    expect(needsOnboarding({})).toBe(false)
    expect(needsOnboarding(null)).toBe(false)
    expect(needsOnboarding(undefined)).toBe(false)
    expect(needsOnboarding({ autonomy: { default: "suggest" } })).toBe(false)
  })
})
