import { describe, expect, it } from "vitest"
import { suggestLesson } from "@/lib/lessons"
import { LIVE } from "./_lib"

/** Live check of the one new model call. Run: `npm run eval -- eval/lessons.eval.test.ts` */
describe.skipIf(!LIVE)("learning from an edit [live]", () => {
  it.each([
    ["a tone change", "Dear Sam, we would be delighted to schedule your appointment at your earliest convenience. Regards", "Hey Sam! Want us to get you in? Just text back a day that works.", true],
    ["always asking for photos", "Hi Sam, we can help with those scratches. Want to book?", "Hi Sam, we can help with those scratches. Can you send us a couple of photos first?", true],
    ["a customer's own detail", "Hi Sam, your Tacoma is ready.", "Hi Sam, your Tundra is ready.", false],
    ["a new price", "Hi Sam, that's $400.", "Hi Sam, that's $350.", false],
    ["a typo", "Hi Sam, thanks for teh pictures.", "Hi Sam, thanks for the pictures.", false],
  ])("%s", async (_name, before, after, learns) => {
    expect(Boolean(await suggestLesson({ before, after, customerName: "Sam Carter" }))).toBe(learns)
  }, 60_000)
})
