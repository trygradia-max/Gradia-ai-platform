import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod"

import type { CallExtractor } from "./extractor"
import { ProposalError, proposeFromCall, type ProposeOutcome } from "./proposals"

/**
 * Call Copilot: prepare proposals for one call, on an explicit request from a signed-in member.
 *
 * The caller names a call and nothing else. Everything that carries authority is resolved here or below it, on the server:
 *
 *   tenant     the shop comes from the caller's session (the server action), never from input
 *   authority  the server action admits only the shop's owner. Every function below that reads the transcript, claims an
 *              attempt or records proposals re-verifies the member (call_copilot_actor_ok) in its own transaction; the
 *              consent gate is keyed by the session's shop; an attempt can be finished only by the member who claimed it
 *   evidence   `call_copilot_current_evidence` picks the call's latest sealed revision, and only while it is still current
 *   lead       none: no customer, lead or agent definition is passed, so nothing is inferred about who the call is about.
 *              The planner links only what the CRM proves (exact, tenant-scoped matches); anything else is review-only.
 *
 * Then `proposeFromCall` gates consent, reads the transcript, uses the verified cached output or claims one bounded attempt,
 * and records APPROVAL REQUIRED proposals. Nothing here sends, books, saves CRM data or approves anything.
 */

export type PrepareInput = { shopId: string; actorId: string; callId: string; now?: Date }

export type PrepareOutcome =
  | ProposeOutcome
  /** The call has no sealed evidence revision yet. */
  | { status: "no_evidence" }
  /** The call is not one of this shop's Call Copilot calls. */
  | { status: "unknown_call" }

const ids = z.object({ shopId: z.string().uuid(), actorId: z.string().uuid(), callId: z.string().uuid() })
const code = (s: string): string => (/^[a-z][a-z0-9_]{1,63}$/.test(s) ? s : "evidence_unavailable")
const readJson = (data: unknown): unknown => {
  if (typeof data !== "string") return data
  try {
    return JSON.parse(data)
  } catch {
    return undefined
  }
}

const resolved = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("current"), evidence_revision_id: z.string().uuid(), revision: z.number().int().min(1) }),
  z.object({ outcome: z.literal("not_current"), reason: z.string().max(80), revision: z.number().int().min(1) }),
  z.object({ outcome: z.literal("no_evidence") }),
  z.object({ outcome: z.literal("unknown_call") }),
])

export async function prepareFromCall(
  db: SupabaseClient,
  deps: { extractor: CallExtractor },
  input: PrepareInput,
): Promise<PrepareOutcome> {
  if (!ids.safeParse(input).success) return { status: "denied", reason: "invalid_identifier" }

  const { data, error } = await db.rpc("call_copilot_current_evidence", {
    p_shop: input.shopId, p_actor: input.actorId, p_call: input.callId,
  })
  if (error) {
    if (error.code === "42501") return { status: "unauthorized" }
    throw new ProposalError(`Call evidence could not be resolved (${error.code ?? "unknown"}).`)
  }
  const parsed = resolved.safeParse(readJson(data))
  if (!parsed.success) throw new ProposalError("Call evidence could not be read.")
  const evidence = parsed.data
  if (evidence.outcome === "unknown_call") return { status: "unknown_call" }
  if (evidence.outcome === "no_evidence") return { status: "no_evidence" }
  if (evidence.outcome === "not_current") {
    // Changed evidence is stale; a consent or integrity failure is a denial (the same split the transcript read makes).
    const reason = code(evidence.reason)
    return reason === "evidence_changed" || reason === "evidence_revision_unknown"
      ? { status: "stale", reason }
      : { status: "denied", reason }
  }

  return proposeFromCall(db, deps, {
    shopId: input.shopId,
    actorId: input.actorId,
    callId: input.callId,
    evidenceRevisionId: evidence.evidence_revision_id,
    knownCustomerId: null,
    knownLeadId: null,
    definition: null,
    now: input.now,
  })
}
