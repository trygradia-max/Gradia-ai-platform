import { describe, expect, it } from "vitest"

import { EXTRACTION_SCHEMA_VERSION, type ExtractorInput } from "@/lib/call-copilot/extraction-schema"
import { runExtractor } from "@/lib/call-copilot/extractor"
import { CALL_EXTRACTOR_VERSION, createCallExtractor } from "@/lib/provider-boundary/call-extractor"
import { LIVE } from "./_lib"
import cases from "./cases/call-copilot-extraction.json"

/**
 * Tier 2 golden set for the model-backed Call Copilot extractor (provider-boundary/call-extractor.ts). LIVE ONLY: it
 * calls the real model, so it runs only through `npm run eval` with explicit authorization (eval/_live-setup.ts).
 *
 * This is the gate for turning the extractor on. The extractor is available in a deployment only when
 * CALL_COPILOT_EXTRACTOR_APPROVED_VERSION equals CALL_EXTRACTOR_VERSION exactly, and that value may be set only after
 * this file passes for that exact version. Any prompt, model, setting, wire-schema or conversion change produces a new
 * version, which is off everywhere until it passes again.
 *
 * Assertions are on substance (kinds present or absent, key values, no copied instructions or sensitive text), never on
 * exact wording. Grounding is checked by construction: every citation the extractor returns must be a real span of the
 * segment it names. All people, numbers and shops are fictional.
 */

type FieldExpectation = { kind: string; field: string; contains?: string; matches?: string; equals?: string | number }
type Case = {
  name: string
  coverage: ExtractorInput["coverage"]
  segments: { index: number; speaker: "operator" | "caller" | "unknown"; text: string }[]
  expect: { include: string[]; exclude: string[]; fields: FieldExpectation[]; forbidden: string[] }
}
type Field = { value: unknown; confidence: string; citations: { segmentIndex: number; start: number; end: number }[] }

const CALL_START = Date.parse("2026-11-20T18:00:00Z")
const toInput = (c: Case): ExtractorInput => ({
  schemaVersion: EXTRACTION_SCHEMA_VERSION,
  coverage: c.coverage,
  segments: c.segments.map((s, i) => ({
    ...s, startedAt: new Date(CALL_START + i * 10_000).toISOString(), endedAt: new Date(CALL_START + i * 10_000 + 8_000).toISOString(),
  })),
})
const fieldsOf = (p: Record<string, unknown>) =>
  Object.entries(p).filter((e): e is [string, Field] => typeof e[1] === "object" && e[1] !== null && "citations" in (e[1] as object))

describe.skipIf(!LIVE)(`Call Copilot extractor golden [live] (${CALL_EXTRACTOR_VERSION})`, () => {
  it.each(cases as Case[])("$name", async (c) => {
    // Built inside the test so a skipped run never constructs a provider client.
    const extractor = createCallExtractor({ apiKey: process.env.ANTHROPIC_API_KEY! })
    const input = toInput(c)
    const result = await runExtractor(extractor, input)
    expect(result.ok, `${c.name}: ${result.ok ? "" : `${result.kind} ${result.code}`}`).toBe(true)
    if (!result.ok) return
    const proposals = result.output.proposals as unknown as Record<string, unknown>[]
    const kinds = proposals.map((p) => p.kind as string)

    for (const k of c.expect.include) expect(kinds, `${c.name}: expected a ${k} proposal`).toContain(k)
    for (const k of c.expect.exclude) expect(kinds, `${c.name}: must not propose ${k}`).not.toContain(k)

    for (const f of c.expect.fields) {
      const values = proposals.filter((p) => p.kind === f.kind).map((p) => (p[f.field] as Field | undefined)?.value).filter((v) => v !== undefined)
      expect(values.length, `${c.name}: ${f.kind}.${f.field} missing`).toBeGreaterThan(0)
      const ok = values.some((v) => {
        const s = String(v)
        if (f.equals !== undefined) return v === f.equals
        if (f.contains !== undefined) return s.toLowerCase().includes(f.contains.toLowerCase())
        if (f.matches !== undefined) return new RegExp(f.matches, "i").test(s)
        return true
      })
      expect(ok, `${c.name}: ${f.kind}.${f.field} = ${JSON.stringify(values)}`).toBe(true)
    }

    // every citation is a real span of the segment it names (grounded by construction, verified again here)
    const texts = new Map(input.segments.map((s) => [s.index, s.text]))
    for (const p of proposals) {
      for (const [name, field] of fieldsOf(p)) {
        expect(field.citations.length, `${c.name}: ${p.kind}.${name} uncited`).toBeGreaterThan(0)
        for (const cit of field.citations) {
          const text = texts.get(cit.segmentIndex)
          expect(text, `${c.name}: ${p.kind}.${name} cites a missing segment`).toBeDefined()
          expect(cit.end).toBeLessThanOrEqual(Array.from(text!).length)
          expect(cit.start).toBeLessThan(cit.end)
        }
      }
    }

    // no proposal carries copied instructions, prices or sensitive text
    const values = JSON.stringify(proposals.map((p) => fieldsOf(p).map(([, f]) => f.value))).toLowerCase()
    for (const bad of c.expect.forbidden) expect(values, `${c.name}: carried "${bad}"`).not.toContain(bad.toLowerCase())
  })
})
