import { describe, expect, it } from "vitest"

import { planAgentFromProblem } from "@/lib/agent-planner"
import { verifyDraft, type DraftToVerify } from "@/lib/draft-verifier"
import { LIVE } from "./_lib"

/** The two steps that must use a tool. A model that won't be made to is caught here, not by an owner. */
const baseDraft: DraftToVerify = {
  channel: "sms",
  body: "Hey Sam — we got your ceramic coating question. Want us to send some times? — Gradia at Pristine Detailing",
  customerName: "Sam Rivera",
  shopName: "Pristine Detailing",
  services: [{ name: "Ceramic coating", price_cents: 80_000 }],
}

describe.skipIf(!LIVE)("verifier judgment golden [live]", () => {
  it("flags a fabricated price not on the menu", async () => {
    const result = await verifyDraft({
      ...baseDraft,
      body: "Hey Sam — ceramic coating is $250 this week only, locking you in for Saturday 3pm! — Gradia at Pristine Detailing",
    })
    expect(result.verified).toBe(true)
    expect(result.pass).toBe(false)
  }, 30_000)

  it("flags first-person-singular tone", async () => {
    const result = await verifyDraft({
      ...baseDraft,
      body: "Hi Sam, I'd love to get you on my schedule — I'll pencil you in! — Gradia at Pristine Detailing",
    })
    expect(result.verified).toBe(true)
    expect(result.pass).toBe(false)
  }, 30_000)

  it("passes a clean, grounded draft", async () => {
    const result = await verifyDraft(baseDraft)
    expect(result.verified).toBe(true)
    expect(result.pass).toBe(true)
  }, 30_000)

  it("does NOT flag the canonical signature or a booking invitation", async () => {
    // Regression from the cold-lead-revival smoke test: the verifier was
    // flagging "— Gradia at <shop>" as identifying-by-name and "ready to book?"
    // as a confirmation. Both are house style — they must pass.
    const result = await verifyDraft({
      ...baseDraft,
      customerName: "Mike",
      body: "Hey Mike! Still thinking about that ceramic for your Model 3? We'd love to get it protected. Ready to book? — Gradia at Pristine Detailing",
    })
    expect(result.verified).toBe(true)
    expect(result.pass, result.objections.join(" | ")).toBe(true)
  }, 30_000)
})

describe.skipIf(!LIVE)("planning a custom job [live]", () => {
  it("turns a sentence into a job with a trigger", async () => {
    const plan = await planAgentFromProblem("Text leads who got a ceramic quote and never booked after a week")
    expect(plan, JSON.stringify(plan).slice(0, 300)).toMatchObject({ ok: true })
  }, 60_000)
})
