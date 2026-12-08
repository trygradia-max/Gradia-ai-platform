"use server"

import type { SupabaseClient } from "@supabase/supabase-js"
import { revalidatePath } from "next/cache"
import { z } from "zod"

import { prepareFromCall } from "@/lib/call-copilot/prepare"
import { ProposalError } from "@/lib/call-copilot/proposals"
import {
  PREPARE_INVALID, PREPARE_NOT_FINISHED, PREPARE_OFF, PREPARE_UNAUTHORIZED, PREPARE_UNAVAILABLE, prepareResultFor,
  type PrepareResult,
} from "@/lib/call-review/prepare-result"
import { callExtractorFromEnvironment } from "@/lib/provider-boundary/call-extractor"
import { getOptionalShop, requireUser } from "@/lib/shop"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * Call Copilot: "Prepare proposals" for one call, on the shop owner's explicit request. Never triggered by a webhook.
 *
 * An untrusted POST carrying ONE reference: the call id. The member is the signed-in user, the shop is the session's own
 * shop (never input), and the evidence revision is resolved on the server; no customer, lead or agent definition is passed.
 * The database functions re-verify membership, consent and evidence currency under lock, and record only APPROVAL
 * REQUIRED proposals. Nothing here sends, books, writes CRM data or approves anything.
 *
 * Fails closed and never retries: without the approved extractor version and credentials nothing is read or sent; without
 * the service client nothing is attempted; an error after that is reported as not finished, never as success. The result
 * is a closed, copy-only shape (no database rows).
 */

const prepareInput = z.object({ callId: z.string().uuid() }).strict()

export async function prepareCallProposals(input: unknown): Promise<PrepareResult> {
  const parsed = prepareInput.safeParse(input)
  if (!parsed.success) return PREPARE_INVALID
  const { callId } = parsed.data
  const user = await requireUser()
  const shop = await getOptionalShop()
  if (!shop) return PREPARE_UNAUTHORIZED

  const extractor = callExtractorFromEnvironment()
  if (!extractor) return PREPARE_OFF

  let db: SupabaseClient
  try {
    db = createServiceClient()
  } catch {
    return PREPARE_UNAVAILABLE
  }

  let result: PrepareResult
  try {
    result = prepareResultFor(await prepareFromCall(db, { extractor }, { shopId: shop.id, actorId: user.id, callId }))
  } catch (e) {
    // Content-free: a ProposalError carries only a fixed sentence and a database error code.
    console.error("[call-copilot] prepare did not finish:", e instanceof ProposalError ? e.message : "unexpected error")
    result = PREPARE_NOT_FINISHED
  }
  revalidatePath(`/calls/copilot/${callId}`)
  revalidatePath("/calls/copilot")
  revalidatePath("/approvals")
  revalidatePath("/dashboard")
  return result
}
