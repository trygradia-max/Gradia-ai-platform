import "server-only"

import { unstable_rethrow } from "next/navigation"
import { cache } from "react"

import { intakeSourceEvidenceSchema, type IntakeSourceEvidence } from "@/lib/intake-sources"
import { createClient } from "@/lib/supabase/server"

/**
 * What has arrived from each source, for the signed-in owner's shop. The database checks
 * the owner. Null means it could not be read, which is never shown as "nothing arrived".
 * Memoized per request: Setup asks twice.
 */
export const loadIntakeSourceEvidence = cache(async (shopId: string): Promise<IntakeSourceEvidence | null> => {
  try {
    const db = await createClient()
    const result = await db.rpc("intake_source_evidence", { p_shop: shopId })
    const parsed = result.error ? null : intakeSourceEvidenceSchema.safeParse(result.data)
    if (parsed?.success) return parsed.data
    console.error("[data/intake-sources] evidence read failed:", result.error?.code ?? "unreadable")
    return null
  } catch (err) {
    unstable_rethrow(err)
    console.error("[data/intake-sources] evidence read failed:", err)
    return null
  }
})
