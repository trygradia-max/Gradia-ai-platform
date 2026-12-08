import type { SupabaseClient } from "@supabase/supabase-js"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ proposeFromCall: vi.fn() }))
vi.mock("@/lib/call-copilot/proposals", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/call-copilot/proposals")>()),
  proposeFromCall: mocks.proposeFromCall,
}))

import type { ProposeOutcome } from "@/lib/call-copilot/proposals"
import { ProposalError } from "@/lib/call-copilot/proposals"
import { prepareFromCall, type PrepareOutcome } from "@/lib/call-copilot/prepare"
import { prepareResultFor } from "@/lib/call-review/prepare-result"
import { STRINGS } from "@/lib/strings"

import { FixtureExtractor } from "./_call-copilot-fixtures"

const SHOP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const ACTOR = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const CALL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const REVID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
const input = { shopId: SHOP, actorId: ACTOR, callId: CALL }
const extractor = new FixtureExtractor(() => ({ proposals: [] }))

function db(reply: { data?: unknown; error?: { code?: string } | null }) {
  const rpc = vi.fn(async () => ({ data: reply.data ?? null, error: reply.error ?? null }))
  return { client: { rpc } as unknown as SupabaseClient, rpc }
}

beforeEach(() => {
  mocks.proposeFromCall.mockReset()
  mocks.proposeFromCall.mockResolvedValue({ status: "in_progress" })
})

describe("prepareFromCall resolves the evidence on the server", () => {
  it("asks for the call's current evidence with session identity only, then proposes from exactly that revision with no lead, customer or definition", async () => {
    const { client, rpc } = db({ data: { outcome: "current", evidence_revision_id: REVID, revision: 3 } })
    const now = new Date("2026-12-07T12:00:00Z")
    expect(await prepareFromCall(client, { extractor }, { ...input, now })).toEqual({ status: "in_progress" })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith("call_copilot_current_evidence", { p_shop: SHOP, p_actor: ACTOR, p_call: CALL })
    expect(mocks.proposeFromCall).toHaveBeenCalledTimes(1)
    const [passedDb, deps, passed] = mocks.proposeFromCall.mock.calls[0]!
    expect(passedDb).toBe(client)
    expect(deps).toEqual({ extractor })
    expect(passed).toEqual({
      shopId: SHOP, actorId: ACTOR, callId: CALL, evidenceRevisionId: REVID,
      knownCustomerId: null, knownLeadId: null, definition: null, now,
    })
  })

  it("accepts the database's JSON as text too", async () => {
    const { client } = db({ data: JSON.stringify({ outcome: "current", evidence_revision_id: REVID, revision: 1 }) })
    await prepareFromCall(client, { extractor }, input)
    expect(mocks.proposeFromCall.mock.calls[0]![2]).toMatchObject({ evidenceRevisionId: REVID })
  })

  it("never proposes when there is no call, no sealed evidence, or the evidence is no longer current", async () => {
    const cases: [unknown, PrepareOutcome][] = [
      [{ outcome: "unknown_call" }, { status: "unknown_call" }],
      [{ outcome: "no_evidence" }, { status: "no_evidence" }],
      [{ outcome: "not_current", reason: "evidence_changed", revision: 2 }, { status: "stale", reason: "evidence_changed" }],
      [{ outcome: "not_current", reason: "evidence_revision_unknown", revision: 2 }, { status: "stale", reason: "evidence_revision_unknown" }],
      // consent or integrity failures are denials, like the gated transcript read
      [{ outcome: "not_current", reason: "consent_declined", revision: 2 }, { status: "denied", reason: "consent_declined" }],
      [{ outcome: "not_current", reason: "Not A Code!", revision: 2 }, { status: "denied", reason: "evidence_unavailable" }],
    ]
    for (const [data, expected] of cases) {
      const { client } = db({ data })
      expect(await prepareFromCall(client, { extractor }, input)).toEqual(expected)
    }
    expect(mocks.proposeFromCall).not.toHaveBeenCalled()
  })

  it("a member the database does not recognise is unauthorized; malformed identifiers never reach the database", async () => {
    const { client, rpc } = db({ error: { code: "42501" } })
    expect(await prepareFromCall(client, { extractor }, input)).toEqual({ status: "unauthorized" })
    const bad = db({ data: { outcome: "current", evidence_revision_id: REVID, revision: 1 } })
    for (const over of [{ shopId: "x" }, { actorId: "" }, { callId: "not-a-uuid" }]) {
      expect(await prepareFromCall(bad.client, { extractor }, { ...input, ...over })).toEqual({ status: "denied", reason: "invalid_identifier" })
    }
    expect(bad.rpc).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(mocks.proposeFromCall).not.toHaveBeenCalled()
  })

  it("an unanswerable or malformed evidence answer is an error, never a guess", async () => {
    for (const reply of [{ error: { code: "XX000" } }, { data: { outcome: "current", evidence_revision_id: "x", revision: 1 } }, { data: "not json" }, { data: null }]) {
      const { client } = db(reply)
      await expect(prepareFromCall(client, { extractor }, input)).rejects.toBeInstanceOf(ProposalError)
    }
    expect(mocks.proposeFromCall).not.toHaveBeenCalled()
  })
})

describe("what the owner is told", () => {
  const s = STRINGS.pages.callReview.prepare
  const coverage = { status: "complete" as const, reasons: [] }
  const counts = { executable: 2, reviewOnly: 1, refused: 0, skipped: 0, deduplicated: 0 }
  const recorded = (over: Partial<Extract<ProposeOutcome, { proposalIds: string[] }>> = {}): ProposeOutcome => ({
    status: "recorded", runId: REVID, coverage, reused: false, proposalIds: [REVID, CALL, SHOP], counts, ...over,
  })

  it("success is claimed only when proposals were recorded, and says nothing happens until approval", () => {
    expect(prepareResultFor(recorded())).toEqual({ ok: true, tone: "good", message: s.prepared(3), notes: [] })
    expect(prepareResultFor(recorded({ proposalIds: [] }))).toMatchObject({ ok: true, message: s.nothingFound })
    expect(prepareResultFor({ ...recorded(), status: "replayed" } as ProposeOutcome)).toMatchObject({ ok: true, message: s.alreadyPrepared })
    expect(s.prepared(1)).toMatch(/^1 proposal ready for review\. Nothing happens until you approve\.$/)
  })

  it("says when the earlier reading was reused, what was left out, and that a partial transcript stays partial", () => {
    const r = prepareResultFor(recorded({ reused: true, counts: { ...counts, refused: 2 }, coverage: { status: "partial", reasons: ["gap"] } }))
    expect(r.notes).toEqual([s.reused, s.leftOut(2), s.partialHint])
  })

  it("every failure is not ok, and an uncertain one never invites a retry", () => {
    const cases: [ProposeOutcome | PrepareOutcome, string, string][] = [
      [{ status: "extraction_failed", kind: "unknown_outcome", code: "provider_timeout", runId: null, coverage }, "bad", s.unknownOutcome],
      [{ status: "extraction_failed", kind: "failed_before_effect", code: "provider_busy", runId: null, coverage }, "warn", s.failed],
      [{ status: "in_progress" }, "info", s.inProgress],
      [{ status: "attempts_exhausted" }, "bad", s.exhausted],
      [{ status: "cache_invalid" }, "bad", s.cacheInvalid],
      [{ status: "denied", reason: "consent_declined" }, "bad", s.denied],
      [{ status: "denied", reason: "invalid_identifier" }, "warn", s.invalid],
      [{ status: "stale", reason: "evidence_changed" }, "warn", s.stale],
      [{ status: "unauthorized" }, "bad", s.unauthorized],
      [{ status: "too_large" }, "warn", s.tooLarge],
      [{ status: "no_evidence" }, "warn", s.noEvidence],
      [{ status: "unknown_call" }, "warn", s.unknownCall],
    ]
    for (const [outcome, tone, message] of cases) {
      expect(prepareResultFor(outcome as PrepareOutcome)).toEqual({ ok: false, tone, message, notes: [] })
    }
    expect(s.unknownOutcome).toMatch(/won't try again on its own/)
    expect(s.unknownOutcome).not.toMatch(/try again\.$/)
  })

  it("never shows a raw code, a reason string or a model value", () => {
    const r = prepareResultFor({ status: "denied", reason: "consent_declined_4111" })
    expect(JSON.stringify(r)).not.toMatch(/consent_declined|4111/)
    const f = prepareResultFor({ status: "extraction_failed", kind: "failed_before_effect", code: "provider_rejected", runId: null, coverage })
    expect(JSON.stringify(f)).not.toMatch(/provider_rejected/)
  })
})
