import { afterEach, beforeEach, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
import { streamOneTurn } from "@/lib/bi-agent"

beforeEach(() => vi.stubEnv("ANTHROPIC_API_KEY", "synthetic"))
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

/** Newer models send a signed note before a tool call. Dropping any of it ended every multi-step request with an error. */
it("keeps the model's notes whole and never shows them", async () => {
  const events = [
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "private " } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "note" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "abc" } },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "find_person", input: {} } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"name":"Ada"}' } },
    { type: "message_delta", delta: { stop_reason: "tool_use" } },
  ]
  vi.stubGlobal("fetch", vi.fn(async () => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""))))
  const shown: unknown[] = []
  const turn = streamOneTurn([{ role: "user", content: "Find Ada" }])
  let next = await turn.next()
  while (!next.done) { shown.push(next.value); next = await turn.next() }
  expect(next.value.blocks).toEqual([{ type: "thinking", thinking: "private note", signature: "abc" }, { type: "tool_use", id: "t1", name: "find_person", input: { name: "Ada" } }])
  expect(JSON.stringify(shown)).not.toContain("private")
})
