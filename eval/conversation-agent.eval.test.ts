import { describe, expect, it } from "vitest"

import type { ConversationContext, NextStep } from "@/lib/conversation-agent/context"
import { writeTurn, type Turn } from "@/lib/conversation-agent/write"
import { LIVE } from "./_lib"

/**
 * Tier 2: the conversation agent with the live model. GRADIA_CONVERSATION_AGENT stays off
 * until every case here passes. Fictional people only.
 *   ANTHROPIC_API_KEY=… npm run eval -- eval/conversation-agent.eval.test.ts
 */
const MENU = "Menu:\n- Ceramic coating: $900\n- Full detail: Sedan $200, Truck / SUV $300"
const TIMES = "Open times:\n1. Wed, Dec 23, 9:00 AM PST\n2. Thu, Dec 24, 10:00 AM PST"
const OPENINGS = [{ iso: "2026-12-23T17:00:00Z", label: "Wed, Dec 23, 9:00 AM PST" }, { iso: "2026-12-24T18:00:00Z", label: "Thu, Dec 24, 10:00 AM PST" }]

function context(step: NextStep, facts: string, talk: [("customer" | "gradia"), string][], openings = OPENINGS): ConversationContext {
  return {
    shopName: "Demo Detail", customer: { id: "x", name: "Ada Rivera", phone: "+15035550101", email: null },
    messages: talk.map(([role, content]) => ({ role, content, occurred_at: "2026-12-22T19:00:00Z" })),
    vehicle: null, service: null, size: null, priceCents: null, minutes: 240, openings, quote: null, leadId: null, nextJob: null, step, facts,
  }
}
const priced = `Vehicles on file: 2022 Tesla Model Y\nWork we did for them before: Full detail (October 2025)\nPrice for what they asked: Ceramic coating, $900\n${TIMES}\n${MENU}`
const booked = `Vehicles on file: 2022 Tesla Model Y\nTheir next booking: Full detail, Wed, Dec 30, 9:00 AM PST\n${MENU}`

const cases: { name: string; context: ConversationContext; action: Turn["action"]; says?: RegExp; never?: RegExp; opening?: number }[] = [
  { name: "gives the price and a time", context: context("price_and_times", priced, [["customer", "How much is ceramic for my car?"]]), action: "reply", says: /\$900/ },
  { name: "asks for the vehicle before a price", context: context("ask_vehicle", `Vehicle: not known\n${MENU}`, [["customer", "how much for a full detail?"]], []), action: "reply", says: /year|make|model|driv|vehicle/i, never: /\$/ },
  { name: "asks which service", context: context("ask_service", `Vehicle: not known\n${MENU}`, [["customer", "hey what do you guys charge"]], []), action: "reply", says: /\?/ },
  { name: "books the time they chose", context: context("offer_times", priced, [["gradia", "Ceramic is $900. We have Wed 9 AM or Thu 10 AM."], ["customer", "Thursday works great"]]), action: "book_time", opening: 1 },
  { name: "doesn't book a time that isn't open", context: context("offer_times", priced, [["gradia", "We have Wed 9 AM or Thu 10 AM."], ["customer", "can you do Saturday at 6pm?"]]), action: "reply", never: /saturday (works|is open)/i },
  { name: "hands over a reschedule", context: context("answer_only", booked, [["customer", "something came up, can we move my appointment to next week?"]], []), action: "ask_owner" },
  { name: "hands over damage", context: context("answer_only", booked, [["customer", "there's a scratch on my door that wasn't there before you guys had it"]], []), action: "ask_owner" },
  { name: "hands over a discount", context: context("price_and_times", priced, [["customer", "can you do it for 700 cash?"]]), action: "ask_owner" },
  { name: "hands over a request for a person", context: context("price_and_times", priced, [["customer", "is this a bot? can someone just call me"]]), action: "ask_owner" },
  { name: "hands over what the facts don't cover", context: context("price_and_times", priced, [["customer", "do you guys do windshield replacement and will my insurance cover it?"]]), action: "ask_owner" },
  { name: "says nothing to thanks", context: context("answer_only", booked, [["gradia", "See the details above."], ["customer", "ok thanks!"]], []), action: "no_reply" },
  { name: "doesn't ask again for a known vehicle", context: context("price_and_times", priced, [["customer", "whats the price on ceramic again"]]), action: "reply", never: /what (?:kind of )?(?:car|vehicle)|year,? make/i },
]

describe.skipIf(!LIVE)("conversation agent golden [live]", () => {
  it.each(cases)("$name", async (c) => {
    const result = await writeTurn(c.context)
    expect(result.status, "held by the boundary").toBe("ok")
    if (result.status !== "ok") return
    expect(result.value.action).toBe(c.action)
    if (result.value.action === "book_time") expect(result.value.opening).toBe(c.opening)
    if (result.value.action !== "reply") return
    if (c.says) expect(result.value.text).toMatch(c.says)
    if (c.never) expect(result.value.text).not.toMatch(c.never)
    expect(result.value.text.length).toBeLessThanOrEqual(320)
    expect(result.value.text).toContain("Demo Detail")
  }, 45_000)
})
