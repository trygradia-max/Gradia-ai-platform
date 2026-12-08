import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod"

import { requireCaptureGrant, CaptureDeniedError } from "./capture-gate"
import { crmContextDigest, loadCrmSnapshot } from "./crm-resolution"
import { EXTRACTION_SCHEMA_VERSION, extractorOutputSchema, type ExtractorOutput } from "./extraction-schema"
import {
  buildExtractorInput, extractorDeadlineMs, isValidExtractorIdentity, runExtractor, type BoundedExtraction, type CallExtractor,
} from "./extractor"
import { planProposals, type PlanResult, type PlannedProposal } from "./planner"
import { readEvidenceTranscript, type Coverage } from "./transcript"

/**
 * Call Copilot extraction and approval-first proposals (PR E), orchestrated.
 *
 *   gate (model_use) -> gated transcript read -> bounded extractor seam -> strict validation
 *   -> existing CRM resolution -> deterministic planning -> ONE atomic database record
 *
 * What this grants: nothing. Executable proposals become ordinary pending actions in the existing
 * approval queue (APPROVAL REQUIRED); the rest are review-only. No CRM, quote, booking, task or
 * message row is written, no message is sent, no memory is published, and nothing is retried. The
 * existing executor runs an approved proposal only after `control_claim` re-verifies membership,
 * current policy, consent/capture evidence, the sealed evidence revision, the agent definition
 * (when bound) and the CRM identity the proposal was built against, and re-asks immediately before
 * each effect that happens after that claim (see `approvals.ts`, `call_copilot_pre_effect_recheck`).
 *
 * Customer-specific memory is review-only: there is deliberately NO hand-off into the shop-wide
 * reviewed-memory store from here.
 *
 * Failure is visible, not silent: every outcome is a typed result, and a failed or unknown-outcome
 * extraction is recorded on a run so a lead is never silently lost. An `unknown_outcome` run is
 * terminal for its identity and is never replayed automatically.
 *
 * Output cache (completion orchestration). Before the seam is called, `call_copilot_claim_extraction` is asked for the
 * output identity (shop, call, evidence digest, extractor id + version, schema version). A completed outcome is returned
 * as the verified cached output and the seam is NOT called again; an unknown outcome or an expired lease is terminal; an
 * attempt in flight is reported, not joined; otherwise exactly one bounded attempt is claimed, the seam is called once and
 * its outcome is recorded by `call_copilot_finish_extraction` (first outcome wins) before anything is planned. Planning and
 * the run identity are unchanged, so every member, CRM state and definition still gets its own run and proposals.
 */

export type ProposeInput = {
  shopId: string
  /** The authenticated member requesting extraction (owner, or a manager with crm.read). */
  actorId: string
  callId: string
  /** From `sealEvidence`. Extraction is bound to this exact revision. */
  evidenceRevisionId: string
  /** The CRM customer this call is already linked to, from trusted server code. Verified by the database. */
  knownCustomerId?: string | null
  /**
   * The lead this call is already about, from trusted server code (never inferred). A quote from this call then names
   * exactly this lead; it must be in this shop, belong to the call's customer and have no quote yet, or the quote is
   * review-only. Verified again by the database when recorded and when approved.
   */
  knownLeadId?: string | null
  /** Optional: bind proposals to an exact active agent definition revision. Re-checked at approval. */
  definition?: { agentId: string; revision: number } | null
  now?: Date
}

export type ProposeOutcome =
  | {
      status: "recorded" | "replayed"
      runId: string
      coverage: Coverage
      /** True when the stored output for this evidence and extractor was reused: the seam was not called. */
      reused: boolean
      proposalIds: string[]
      counts: { executable: number; reviewOnly: number; refused: number; skipped: number; deduplicated: number }
    }
  | { status: "denied"; reason: string }
  | { status: "stale"; reason: string }
  | { status: "unauthorized" }
  | { status: "extraction_failed"; kind: "failed_before_effect" | "unknown_outcome"; code: string; runId: string | null; coverage: Coverage }
  | { status: "too_large" }
  /** Another attempt for the same evidence and extractor is in flight. Nothing was called; ask again shortly. */
  | { status: "in_progress" }
  /** Three attempts for this evidence and extractor ended with a known failure. Nothing is tried again automatically. */
  | { status: "attempts_exhausted" }
  /** The stored output for this evidence and extractor failed its integrity check. Nothing was called or recorded. */
  | { status: "cache_invalid" }

const ids = z.object({
  shopId: z.string().uuid(), actorId: z.string().uuid(), callId: z.string().uuid(), evidenceRevisionId: z.string().uuid(),
  knownLeadId: z.string().uuid().nullish(),
})

export class ProposalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ProposalError"
  }
}

/** The shop's IANA timezone (trusted server read). Anything unreadable or invalid is null: an appointment start then cannot be verified. */
async function loadShopTimezone(db: SupabaseClient, shopId: string): Promise<string | null> {
  const { data, error } = await db.from("shops").select("timezone").eq("id", shopId).maybeSingle()
  if (error) throw new ProposalError(`Shop timezone could not be read (${error.code ?? "unknown"}).`)
  const tz = (data as { timezone?: unknown } | null)?.timezone
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 80) return null
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz })
    return tz
  } catch {
    return null
  }
}

const recorded = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("recorded"), run_id: z.string().uuid(), status: z.string(),
    proposal_ids: z.array(z.string().uuid()), created: z.number().int(), deduplicated: z.number().int(),
  }),
  z.object({ outcome: z.literal("replayed"), run_id: z.string().uuid(), status: z.string(), proposal_ids: z.array(z.string().uuid()) }),
])

type RunRecord = {
  status: "completed" | "unknown_outcome" | "failed_before_effect"
  failureCode?: string
  refusedCount: number
  extractor: { id: string; version: string }
  crmDigest: string
}

async function record(
  db: SupabaseClient,
  input: ProposeInput,
  run: RunRecord,
  planned: PlannedProposal[],
): Promise<
  | { ok: true; value: z.infer<typeof recorded> }
  | { ok: false; outcome: Exclude<ProposeOutcome, { status: "recorded" | "replayed" | "extraction_failed" }> }
> {
  const { data, error } = await db.rpc("call_copilot_record_extraction", {
    p_shop: input.shopId,
    p_actor: input.actorId,
    p_call: input.callId,
    p_revision: input.evidenceRevisionId,
    p_run: {
      status: run.status,
      failure_code: run.failureCode ?? null,
      refused_count: run.refusedCount,
      extractor_id: run.extractor.id,
      extractor_version: run.extractor.version,
      schema_version: EXTRACTION_SCHEMA_VERSION,
      crm_context_digest: run.crmDigest,
      definition_agent_id: input.definition?.agentId ?? null,
      definition_revision: input.definition?.revision ?? null,
    },
    p_proposals: planned,
  })
  if (error) {
    const r = refusal(error)
    if (r) return { ok: false, outcome: r }
    throw new ProposalError(`Extraction was not recorded (${error.code ?? "unknown"}).`)
  }
  const parsed = recorded.safeParse(json(data))
  if (!parsed.success) throw new ProposalError("Extraction result could not be read.")
  return { ok: true, value: parsed.data }
}

/** Extra lease beyond the extractor's own deadline, for the finish and record round trips. Bounded by the database. */
const LEASE_MARGIN_SECONDS = 60

const uuid = z.string().uuid()
const failureCode = z.string().regex(/^[a-z][a-z0-9_]{2,63}$/)
const claimed = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("cached"), attempt_id: uuid, output: z.unknown() }),
  z.object({ outcome: z.literal("unknown"), attempt_id: uuid, failure_code: failureCode.nullable().optional() }),
  z.object({ outcome: z.literal("in_progress"), attempt_id: uuid }).passthrough(),
  z.object({ outcome: z.literal("exhausted") }).passthrough(),
  z.object({ outcome: z.literal("cache_invalid") }).passthrough(),
  z.object({ outcome: z.literal("claimed"), attempt_id: uuid }).passthrough(),
])
const finished = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("cache_invalid") }).passthrough(),
  z.object({
    outcome: z.enum(["recorded", "already_recorded"]), attempt_id: uuid,
    status: z.enum(["completed", "failed_before_effect", "unknown_outcome"]), failure_code: failureCode.nullable(), output: z.unknown(),
  }),
])
type Refusal = Extract<ProposeOutcome, { status: "denied" | "stale" | "unauthorized" }>

/** Database refusals shared by the claim and the recorder: consent (CC403), stale evidence (PT409), membership (42501). */
function refusal(error: { code?: string; details?: string | null }): Refusal | null {
  if (error.code === "CC403") return { status: "denied", reason: error.details?.trim() || "capture_not_permitted" }
  if (error.code === "PT409") return { status: "stale", reason: error.details?.trim() || "evidence_changed" }
  if (error.code === "42501") return { status: "unauthorized" }
  return null
}

/** A reply that is not JSON is unreadable (undefined), so it fails the reply schema as a ProposalError, never a raw throw. */
const json = (data: unknown): unknown => {
  if (typeof data !== "string") return data
  try {
    return JSON.parse(data)
  } catch {
    return undefined
  }
}

async function claimExtraction(
  db: SupabaseClient, input: ProposeInput, extractor: CallExtractor, leaseSeconds: number,
): Promise<{ ok: true; value: z.infer<typeof claimed> } | { ok: false; outcome: Refusal }> {
  const { data, error } = await db.rpc("call_copilot_claim_extraction", {
    p_shop: input.shopId, p_actor: input.actorId, p_call: input.callId, p_revision: input.evidenceRevisionId,
    p_extractor_id: extractor.id, p_extractor_version: extractor.version, p_schema_version: EXTRACTION_SCHEMA_VERSION,
    p_lease_seconds: leaseSeconds,
  })
  if (error) {
    const r = refusal(error)
    if (r) return { ok: false, outcome: r }
    throw new ProposalError(`Extraction could not be claimed (${error.code ?? "unknown"}).`)
  }
  const parsed = claimed.safeParse(json(data))
  if (!parsed.success) throw new ProposalError("Extraction claim could not be read.")
  return { ok: true, value: parsed.data }
}

/** Records the attempt's outcome. A failure to record is a failure to prepare: nothing is planned from an unrecorded output. */
async function finishExtraction(db: SupabaseClient, input: ProposeInput, attemptId: string, result: BoundedExtraction) {
  const { data, error } = await db.rpc("call_copilot_finish_extraction", {
    p_shop: input.shopId, p_actor: input.actorId, p_attempt: attemptId,
    p_status: result.ok ? "completed" : result.kind,
    p_failure_code: result.ok ? null : result.code,
    p_output: result.ok ? result.output : null,
  })
  if (error) throw new ProposalError(`Extraction outcome was not recorded (${error.code ?? "unknown"}).`)
  const parsed = finished.safeParse(json(data))
  if (!parsed.success) throw new ProposalError("Extraction outcome could not be read.")
  return parsed.data
}

export async function proposeFromCall(
  db: SupabaseClient,
  deps: { extractor: CallExtractor },
  input: ProposeInput,
): Promise<ProposeOutcome> {
  if (!ids.safeParse(input).success) return { status: "denied", reason: "invalid_identifier" }

  // 1. Gate. Declined, missing, mismatched, paused-gap, stopped, unknown or conflicting consent means
  //    no transcript is read and the extractor is never called. A failure to ask is a denial.
  try {
    await requireCaptureGrant(db, { shopId: input.shopId, callId: input.callId, purpose: "model_use" })
  } catch (e) {
    if (e instanceof CaptureDeniedError) return { status: "denied", reason: e.reason }
    return { status: "denied", reason: "gate_unavailable" }
  }

  // 2. Gated, bounded transcript read for exactly this evidence revision.
  const read = await readEvidenceTranscript(db, {
    shopId: input.shopId, actorId: input.actorId, callId: input.callId, evidenceRevisionId: input.evidenceRevisionId,
  })
  if (read.outcome === "denied") return { status: "denied", reason: read.reason }
  if (read.outcome === "stale") return { status: "stale", reason: read.reason }
  if (read.outcome === "unauthorized") return { status: "unauthorized" }
  if (read.outcome === "too_large") return { status: "too_large" }
  const transcript = read.transcript
  const coverage = transcript.coverage

  // 2b. An earlier unknown-outcome run for this evidence and extractor identity is terminal: the seam may have
  //     processed the transcript, so it is NEVER called again automatically. Surfaced for a human instead.
  const extractor = deps.extractor
  // An identity the database would refuse is never asked about, claimed or sent (nothing can be recorded for it).
  if (!isValidExtractorIdentity(extractor)) {
    return { status: "extraction_failed", kind: "failed_before_effect", code: "invalid_extractor_identity", runId: null, coverage }
  }
  const prior = await db.rpc("call_copilot_find_unknown_run", {
    p_shop: input.shopId, p_actor: input.actorId, p_call: input.callId, p_revision: input.evidenceRevisionId,
    p_extractor_id: extractor.id, p_extractor_version: extractor.version, p_schema_version: EXTRACTION_SCHEMA_VERSION,
  })
  if (prior.error) throw new ProposalError(`Extraction history could not be read (${prior.error.code ?? "unknown"}).`)
  if (typeof prior.data === "string" && z.string().uuid().safeParse(prior.data).success) {
    return { status: "extraction_failed", kind: "unknown_outcome", code: "previous_outcome_unknown", runId: prior.data, coverage }
  }

  // 3. Claim the output identity. A verified completed outcome is the output (the seam is not called again); an unknown
  //    outcome or an expired lease is terminal; an attempt in flight is reported; otherwise ONE bounded attempt is claimed.
  const failed = async (kind: "failed_before_effect" | "unknown_outcome", code: string): Promise<ProposeOutcome> => {
    // Recorded so the failure is visible. Nothing is staged and nothing is retried automatically.
    const emptyDigest = crmContextDigest({ byPhone: {}, byEmail: {}, byName: {}, known: null, vehiclesByCustomer: {} })
    const rec = await record(db, input, {
      status: kind, failureCode: code, refusedCount: 0,
      extractor: { id: extractor.id, version: extractor.version }, crmDigest: emptyDigest,
    }, [])
    return { status: "extraction_failed", kind, code, runId: rec.ok ? rec.value.run_id : null, coverage }
  }
  const deadlineMs = extractorDeadlineMs(extractor)
  const claim = await claimExtraction(db, input, extractor, Math.ceil(deadlineMs / 1000) + LEASE_MARGIN_SECONDS)
  if (!claim.ok) return claim.outcome
  let stored: unknown
  let reused = false
  switch (claim.value.outcome) {
    case "in_progress":
      return { status: "in_progress" }
    case "exhausted":
      return { status: "attempts_exhausted" }
    case "cache_invalid":
      return { status: "cache_invalid" }
    case "unknown":
      return failed("unknown_outcome", claim.value.failure_code ?? "previous_outcome_unknown")
    case "cached":
      stored = claim.value.output
      reused = true
      break
    case "claimed": {
      // 3b. Bounded extractor seam, called exactly once for this attempt. Its output is untrusted and re-validated.
      const result = await runExtractor(extractor, buildExtractorInput(transcript), { deadlineMs })
      const fin = await finishExtraction(db, input, claim.value.attempt_id, result)
      if (fin.outcome === "cache_invalid") return { status: "cache_invalid" }
      // The stored outcome wins over this process's view (e.g. a lease that another request already marked unknown).
      if (fin.status !== "completed") return failed(fin.status, fin.failure_code ?? "extractor_failed")
      stored = fin.output
      break
    }
  }
  // Whatever was stored is re-validated against the strict closed schema before anything is planned from it.
  const cached = extractorOutputSchema.safeParse(stored)
  if (!cached.success) return { status: "cache_invalid" }
  const output: ExtractorOutput = cached.data

  // 4. Existing customer/vehicle resolution (read-only), then deterministic planning.
  const crm = await loadCrmSnapshot(db, { shopId: input.shopId, output, knownCustomerId: input.knownCustomerId, knownLeadId: input.knownLeadId })
  const timezone = await loadShopTimezone(db, input.shopId)
  const plan: PlanResult = planProposals(output, {
    callId: input.callId,
    evidence: { revisionId: transcript.evidenceRevisionId, revision: transcript.revision },
    segments: new Map(transcript.segments.map((s) => [s.index, { index: s.index, text: s.text }])),
    crm,
    now: input.now ?? new Date(),
    timezone,
  })

  // 5. One atomic record: run + proposals + staging of executable proposals as pending actions.
  const rec = await record(db, input, {
    status: "completed", refusedCount: plan.refused.length,
    extractor: { id: extractor.id, version: extractor.version }, crmDigest: crmContextDigest(crm, { timezone }),
  }, plan.planned)
  if (!rec.ok) return rec.outcome
  const executable = plan.planned.filter((p) => p.route === "pending_action").length
  return {
    status: rec.value.outcome,
    runId: rec.value.run_id,
    coverage,
    reused,
    proposalIds: rec.value.proposal_ids,
    counts: {
      executable,
      reviewOnly: plan.planned.length - executable,
      refused: plan.refused.length,
      skipped: plan.skipped.length,
      deduplicated: rec.value.outcome === "recorded" ? rec.value.deduplicated : plan.planned.length,
    },
  }
}
