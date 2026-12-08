import type { SupabaseClient } from "@supabase/supabase-js"
import { describe, expect, it, vi } from "vitest"

import { EXTRACTOR_LIMITS } from "@/lib/call-copilot/extractor"
import { ProposalError, proposeFromCall } from "@/lib/call-copilot/proposals"

import { FixtureExtractor, SEGMENTS, cite, f, fullOutput } from "./_call-copilot-fixtures"

/**
 * Completion orchestration: proposeFromCall asks the output-cache contract (call_copilot_claim_extraction /
 * call_copilot_finish_extraction) before the extractor seam is called. These tests drive the TypeScript side against a
 * scripted database; eval/integration/call-copilot-prepare.int.test.ts proves the same contract on real Postgres.
 */

const SHOP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const ACTOR = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const CALL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const REVID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
const RUN = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
const ATTEMPT = "ffffffff-ffff-4fff-8fff-ffffffffffff"
const input = { shopId: SHOP, actorId: ACTOR, callId: CALL, evidenceRevisionId: REVID }

type RpcReply = { data?: unknown; error?: { code?: string; details?: string; message?: string } | null }
type Handler = (args: Record<string, unknown>) => RpcReply
function fakeDb(handlers: Record<string, Handler>) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const db = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args })
      const h = handlers[name]
      if (!h) throw new Error(`unexpected rpc ${name}`)
      const r = h(args)
      return { data: r.data ?? null, error: r.error ?? null }
    }),
    from: () => {
      const b: Record<string, unknown> = {}
      for (const op of ["select", "eq", "in", "ilike", "limit"]) b[op] = () => b
      b.maybeSingle = async () => ({ data: null, error: null })
      b.then = (res: (v: unknown) => unknown) => res({ data: [], error: null })
      return b
    },
  }
  const names = () => calls.map((c) => c.name)
  const args = (name: string) => calls.find((c) => c.name === name)?.args
  return { db: db as unknown as SupabaseClient, calls, names, args }
}

const gateOk: Handler = () => ({
  data: {
    status: "ended", reason: "call_ended", capture_permitted_now: false, derivation_permitted: true, call_ended: true, outcome_unknown: false,
    contiguous_through: 7, highest_sequence: 7, unresolved_gap: false, conflict_count: 0, intervals: [], gaps: [], ignored: [],
  },
})
const transcript: Handler = () => ({
  data: {
    evidence_revision_id: REVID, revision: 1, digest: "a".repeat(64), coverage_status: "partial", coverage_reasons: ["completion_not_attested"],
    segment_count: SEGMENTS.length, capture_status: "ended", capture_reason: "call_ended", call_ended: true, outcome_unknown: false, gaps: [],
    segments: SEGMENTS.map((s) => ({
      segment_id: `00000000-0000-4000-8000-${String(s.index).padStart(12, "0")}`, index: s.index, speaker: s.speaker, text: s.text,
      started_at: "2026-11-20T10:00:00.000000Z", ended_at: "2026-11-20T10:00:05.000000Z", redactions: [],
    })),
  },
})
const recorded: Handler = (a) => ({
  data: {
    outcome: "recorded", run_id: RUN, status: (a.p_run as { status: string }).status,
    proposal_ids: (a.p_proposals as unknown[]).map((_, i) => `00000000-0000-4000-8000-${String(900 + i).padStart(12, "0")}`),
    created: (a.p_proposals as unknown[]).length, deduplicated: 0,
  },
})
const claimedReply: Handler = () => ({ data: { outcome: "claimed", attempt_id: ATTEMPT, lease_expires_at: "2026-11-20T10:02:00Z" } })
const echoFinish: Handler = (a) => ({
  data: { outcome: "recorded", attempt_id: ATTEMPT, status: a.p_status, failure_code: a.p_failure_code ?? null, output: a.p_output ?? null },
})
const base = (over: Record<string, Handler> = {}) => fakeDb({
  call_copilot_assert_capture: gateOk,
  call_copilot_read_transcript: transcript,
  call_copilot_find_unknown_run: () => ({ data: null }),
  call_copilot_claim_extraction: claimedReply,
  call_copilot_finish_extraction: echoFinish,
  call_copilot_record_extraction: recorded,
  ...over,
})
const plannedKinds = (args: Record<string, unknown> | undefined) => ((args?.p_proposals ?? []) as { kind: string }[]).map((p) => p.kind).sort()
const ONE_TIMING = { proposals: [{ kind: "timing", preferredTiming: f("Mornings", [cite(SEGMENTS, 4, "Mornings work best")]) }] }

describe("the output cache is asked before the extractor seam", () => {
  it("claims ONE attempt for the exact output identity, calls the seam once and records its outcome before planning", async () => {
    const { db, names, args } = base()
    const ex = new FixtureExtractor(() => fullOutput())
    const out = await proposeFromCall(db, { extractor: ex }, input)
    expect(out).toMatchObject({ status: "recorded", reused: false, runId: RUN })
    expect(ex.calls).toBe(1)
    expect(names()).toEqual([
      "call_copilot_assert_capture", "call_copilot_read_transcript", "call_copilot_find_unknown_run",
      "call_copilot_claim_extraction", "call_copilot_finish_extraction", "call_copilot_record_extraction",
    ])
    // identity comes from trusted input and the extractor; never from the model
    expect(args("call_copilot_claim_extraction")).toEqual({
      p_shop: SHOP, p_actor: ACTOR, p_call: CALL, p_revision: REVID, p_extractor_id: "fixture", p_extractor_version: "1",
      p_schema_version: 1, p_lease_seconds: EXTRACTOR_LIMITS.deadlineMs / 1000 + 60,
    })
    expect(args("call_copilot_finish_extraction")).toMatchObject({ p_shop: SHOP, p_actor: ACTOR, p_attempt: ATTEMPT, p_status: "completed", p_failure_code: null })
    expect((args("call_copilot_finish_extraction")!.p_output as { proposals: unknown[] }).proposals).toHaveLength(10)
  })

  it("a verified cached output is reused: the seam is NOT called and the proposals come from the stored output", async () => {
    const { db, names, args } = base({ call_copilot_claim_extraction: () => ({ data: { outcome: "cached", attempt_id: ATTEMPT, output: ONE_TIMING } }) })
    const ex = new FixtureExtractor(() => fullOutput())
    const out = await proposeFromCall(db, { extractor: ex }, input)
    expect(out).toMatchObject({ status: "recorded", reused: true })
    expect(ex.calls).toBe(0)
    expect(names()).not.toContain("call_copilot_finish_extraction")
    expect(plannedKinds(args("call_copilot_record_extraction"))).toEqual(["timing"])
  })

  it("an attempt in flight is reported, not joined: nothing is called, recorded or planned", async () => {
    const { db, names } = base({ call_copilot_claim_extraction: () => ({ data: { outcome: "in_progress", attempt_id: ATTEMPT, lease_expires_at: "2026-11-20T10:02:00Z" } }) })
    const ex = new FixtureExtractor(() => fullOutput())
    expect(await proposeFromCall(db, { extractor: ex }, input)).toEqual({ status: "in_progress" })
    expect(ex.calls).toBe(0)
    expect(names()).not.toContain("call_copilot_finish_extraction")
    expect(names()).not.toContain("call_copilot_record_extraction")
  })

  it("after three known failures the identity is exhausted: nothing is called or recorded", async () => {
    const { db, names } = base({ call_copilot_claim_extraction: () => ({ data: { outcome: "exhausted", attempts: 3 } }) })
    const ex = new FixtureExtractor(() => fullOutput())
    expect(await proposeFromCall(db, { extractor: ex }, input)).toEqual({ status: "attempts_exhausted" })
    expect(ex.calls).toBe(0)
    expect(names()).not.toContain("call_copilot_record_extraction")
  })

  it("an unknown outcome for this identity is terminal: it is recorded on a run and the seam is never called", async () => {
    const { db, args } = base({ call_copilot_claim_extraction: () => ({ data: { outcome: "unknown", attempt_id: ATTEMPT, failure_code: "lease_expired" } }) })
    const ex = new FixtureExtractor(() => fullOutput())
    expect(await proposeFromCall(db, { extractor: ex }, input)).toMatchObject({ status: "extraction_failed", kind: "unknown_outcome", code: "lease_expired", runId: RUN })
    expect(ex.calls).toBe(0)
    expect(args("call_copilot_record_extraction")).toMatchObject({ p_proposals: [], p_run: { status: "unknown_outcome", failure_code: "lease_expired" } })
  })

  it("an unknown outcome from the seam is stored as terminal and recorded; it is never retried in-process", async () => {
    const { db, args } = base()
    const ex = new FixtureExtractor(() => ({ ok: false, kind: "unknown_outcome", code: "provider_timeout" }))
    expect(await proposeFromCall(db, { extractor: ex }, input)).toMatchObject({ status: "extraction_failed", kind: "unknown_outcome", code: "provider_timeout" })
    expect(ex.calls).toBe(1)
    expect(args("call_copilot_finish_extraction")).toMatchObject({ p_status: "unknown_outcome", p_failure_code: "provider_timeout", p_output: null })
    expect(args("call_copilot_record_extraction")).toMatchObject({ p_proposals: [], p_run: { status: "unknown_outcome" } })
  })

  it("the stored outcome wins over this process: a lease another request already marked unknown is not overridden", async () => {
    const { db, args } = base({
      call_copilot_finish_extraction: () => ({ data: { outcome: "already_recorded", attempt_id: ATTEMPT, status: "unknown_outcome", failure_code: "lease_expired", output: null } }),
    })
    const ex = new FixtureExtractor(() => fullOutput())
    expect(await proposeFromCall(db, { extractor: ex }, input)).toMatchObject({ status: "extraction_failed", kind: "unknown_outcome", code: "lease_expired" })
    // the late output was never planned
    expect(args("call_copilot_record_extraction")).toMatchObject({ p_proposals: [], p_run: { status: "unknown_outcome", failure_code: "lease_expired" } })
  })

  it("plans exactly what was stored, not what this process saw", async () => {
    const { db, args } = base({
      call_copilot_finish_extraction: () => ({ data: { outcome: "already_recorded", attempt_id: ATTEMPT, status: "completed", failure_code: null, output: ONE_TIMING } }),
    })
    const out = await proposeFromCall(db, { extractor: new FixtureExtractor(() => fullOutput()) }, input)
    expect(out).toMatchObject({ status: "recorded", reused: false })
    expect(plannedKinds(args("call_copilot_record_extraction"))).toEqual(["timing"])
  })

  it("a cached output that fails its digest check, or no longer passes the strict schema, is refused and never repaired", async () => {
    for (const claim of [
      { outcome: "cache_invalid", attempt_id: ATTEMPT },
      { outcome: "cached", attempt_id: ATTEMPT, output: { proposals: [{ kind: "charge_card", amount: 100 }] } },
      { outcome: "cached", attempt_id: ATTEMPT, output: { proposals: [], shopId: SHOP } },
    ]) {
      const { db, names } = base({ call_copilot_claim_extraction: () => ({ data: claim }) })
      const ex = new FixtureExtractor(() => fullOutput())
      expect(await proposeFromCall(db, { extractor: ex }, input)).toEqual({ status: "cache_invalid" })
      expect(ex.calls).toBe(0)
      expect(names()).not.toContain("call_copilot_record_extraction")
    }
    const { db, names } = base({ call_copilot_finish_extraction: () => ({ data: { outcome: "cache_invalid", attempt_id: ATTEMPT } }) })
    expect(await proposeFromCall(db, { extractor: new FixtureExtractor(() => fullOutput()) }, input)).toEqual({ status: "cache_invalid" })
    expect(names()).not.toContain("call_copilot_record_extraction")
  })

  it("consent withdrawn, evidence changed or membership revoked at claim time stops before the seam", async () => {
    const cases: [RpcReply, unknown][] = [
      [{ error: { code: "CC403", details: "consent_declined" } }, { status: "denied", reason: "consent_declined" }],
      [{ error: { code: "PT409", details: "evidence_changed" } }, { status: "stale", reason: "evidence_changed" }],
      [{ error: { code: "42501" } }, { status: "unauthorized" }],
    ]
    for (const [reply, expected] of cases) {
      const { db, names } = base({ call_copilot_claim_extraction: () => reply })
      const ex = new FixtureExtractor(() => fullOutput())
      expect(await proposeFromCall(db, { extractor: ex }, input)).toEqual(expected)
      expect(ex.calls).toBe(0)
      expect(names()).not.toContain("call_copilot_record_extraction")
    }
  })

  it("a claim or finish the database cannot answer is an error, never an assumed success", async () => {
    for (const claim of [{ error: { code: "XX000", message: "boom" } }, { data: { outcome: "claimed" } }, { data: "not json" }]) {
      const { db } = base({ call_copilot_claim_extraction: () => claim })
      const ex = new FixtureExtractor(() => fullOutput())
      await expect(proposeFromCall(db, { extractor: ex }, input)).rejects.toBeInstanceOf(ProposalError)
      expect(ex.calls).toBe(0)
    }
    const { db, names } = base({ call_copilot_finish_extraction: () => ({ error: { code: "XX000" } }) })
    const ex = new FixtureExtractor(() => fullOutput())
    await expect(proposeFromCall(db, { extractor: ex }, input)).rejects.toThrow(/outcome was not recorded/)
    // the seam ran once; nothing was planned or recorded from an unrecorded output, and nothing was retried
    expect(ex.calls).toBe(1)
    expect(names()).not.toContain("call_copilot_record_extraction")
  })

  it("an extractor identity the database would refuse is never asked about, claimed or sent", async () => {
    const { db, names } = base()
    const ex = new FixtureExtractor(() => fullOutput(), { id: "Not An Id", version: "1" })
    expect(await proposeFromCall(db, { extractor: ex }, input)).toMatchObject({ status: "extraction_failed", kind: "failed_before_effect", code: "invalid_extractor_identity", runId: null })
    expect(ex.calls).toBe(0)
    expect(names()).toEqual(["call_copilot_assert_capture", "call_copilot_read_transcript"])
  })

  it("the lease covers the extractor's own bounded deadline plus a margin for the database round trips", async () => {
    const lease = async (deadlineMs: number | undefined) => {
      const { db, args } = base()
      const ex = Object.assign(new FixtureExtractor(() => fullOutput()), deadlineMs === undefined ? {} : { deadlineMs })
      await proposeFromCall(db, { extractor: ex }, input)
      return args("call_copilot_claim_extraction")!.p_lease_seconds
    }
    expect(await lease(undefined)).toBe(90)
    expect(await lease(60_000)).toBe(120)
    expect(await lease(10 * 60_000)).toBe(EXTRACTOR_LIMITS.maxDeadlineMs / 1000 + 60)
  })
})
