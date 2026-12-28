import { afterEach, expect, it, vi } from "vitest"
import { hasOpenaiKey, openaiKey } from "@/lib/openai-key"

afterEach(() => vi.unstubAllEnvs())
const set = (first: string, second: string) => { vi.stubEnv("OPENAIAPIKEY", first); vi.stubEnv("OPENAI_API_KEY", second) }

it("uses the new key first, the old name when it's the only one, and says when there is none", () => {
  set("new", "old"); expect(openaiKey()).toBe("new")
  set(" ", "old"); expect([openaiKey(), hasOpenaiKey()]).toEqual(["old", true])
  set("", ""); expect(hasOpenaiKey()).toBe(false)
  expect(openaiKey).toThrow("not configured")
})
