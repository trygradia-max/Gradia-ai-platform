import type { PrepareOutcome } from "@/lib/call-copilot/prepare"
import { STRINGS } from "@/lib/strings"

/**
 * What the owner is told after "Prepare proposals". Built only from the typed outcome: no database rows, no raw codes,
 * no model text. Every message says what did and did not happen, and success is claimed only when proposals were
 * actually recorded (or were already recorded) for this exact evidence.
 *
 * Tones map to the semantic status tokens: good = recorded, info = still in progress, warn = nothing was done and the
 * owner can act, bad = refused or uncertain.
 */
export type PrepareTone = "good" | "info" | "warn" | "bad"
export type PrepareResult = { ok: boolean; tone: PrepareTone; message: string; notes: string[] }

const s = STRINGS.pages.callReview.prepare
const fail = (tone: PrepareTone, message: string): PrepareResult => ({ ok: false, tone, message, notes: [] })

export const PREPARE_INVALID = fail("warn", s.invalid)
export const PREPARE_UNAUTHORIZED = fail("bad", s.unauthorized)
export const PREPARE_OFF = fail("warn", s.off)
export const PREPARE_UNAVAILABLE = fail("warn", s.unavailable)
export const PREPARE_NOT_FINISHED = fail("bad", s.notFinished)

export function prepareResultFor(outcome: PrepareOutcome): PrepareResult {
  switch (outcome.status) {
    case "recorded":
    case "replayed": {
      const notes: string[] = []
      if (outcome.reused) notes.push(s.reused)
      if (outcome.counts.refused > 0) notes.push(s.leftOut(outcome.counts.refused))
      if (outcome.coverage.status === "partial") notes.push(s.partialHint)
      const n = outcome.proposalIds.length
      const message = outcome.status === "replayed" ? s.alreadyPrepared : n > 0 ? s.prepared(n) : s.nothingFound
      return { ok: true, tone: "good", message, notes }
    }
    case "extraction_failed":
      return outcome.kind === "unknown_outcome" ? fail("bad", s.unknownOutcome) : fail("warn", s.failed)
    case "in_progress":
      return fail("info", s.inProgress)
    case "attempts_exhausted":
      return fail("bad", s.exhausted)
    case "cache_invalid":
      return fail("bad", s.cacheInvalid)
    case "denied":
      return outcome.reason === "invalid_identifier" ? PREPARE_INVALID : fail("bad", s.denied)
    case "stale":
      return fail("warn", s.stale)
    case "unauthorized":
      return PREPARE_UNAUTHORIZED
    case "too_large":
      return fail("warn", s.tooLarge)
    case "no_evidence":
      return fail("warn", s.noEvidence)
    case "unknown_call":
      return fail("warn", s.unknownCall)
  }
}
