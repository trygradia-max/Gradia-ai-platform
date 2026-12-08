import type { ReviewDetail } from "@/lib/call-copilot/review-dto"
import { CALL_EXTRACTOR_ID, CALL_EXTRACTOR_VERSION, callExtractorAvailability } from "@/lib/provider-boundary/call-extractor"
import { STRINGS } from "@/lib/strings"

import { PreparePanel } from "./prepare-panel"

/**
 * The owner route's "Prepare proposals" control (server-rendered). A hint only: it decides whether to OFFER the button,
 * and says why not when it doesn't. The action re-resolves the shop, member and evidence, and the database decides.
 *
 * Offered only to the shop owner, when the extractor is approved for this deployment, the call's consent and capture
 * permit derivation, and the latest saved transcript is still current. Not offered again for a transcript whose reading
 * by this exact extractor ended with an unknown outcome: that is terminal and never retried.
 */
export function PrepareSlot({ detail }: { detail: ReviewDetail }) {
  if (!detail.can_approve) return null
  const s = STRINGS.pages.callReview.prepare
  const sel = detail.evidence.selected
  const identity = `${CALL_EXTRACTOR_ID}@${CALL_EXTRACTOR_VERSION}`
  const forThis = sel ? detail.runs.filter((r) => r.revision === sel.revision) : []

  let note: string | null = null
  if (!callExtractorAvailability().enabled) note = s.offNote
  else if (!detail.capture.review_permitted || !detail.capture.derivation_permitted) note = s.notPermittedNote
  else if (!sel) note = s.noEvidenceNote
  else if (!sel.current || !sel.is_latest) note = s.staleNote
  else if (forThis.some((r) => r.status === "unknown_outcome" && r.extractor === identity)) note = s.unknownNote

  return (
    <PreparePanel
      callId={detail.call.id}
      note={note}
      label={forThis.some((r) => r.status === "completed" && r.requested_by_me) ? s.again : s.button}
      primary={detail.proposals.length === 0}
      partial={sel?.coverage_status === "partial"}
    />
  )
}
