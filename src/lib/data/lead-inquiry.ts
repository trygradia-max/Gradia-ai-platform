import "server-only"

import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod"

import { loadLeadQualification } from "@/lib/data/lead-qualification"
import type { LeadQualification } from "@/lib/lead-qualification"
import { QUALIFICATION_NEXT_TARGET_LABELS } from "@/lib/qualification-review"

const found = z.object({ workflow_id: z.string().uuid() })

export type LeadInquiry =
  | { status: "none" }
  | { status: "unreadable" }
  | {
      status: "found"
      href: string
      /** What nobody has established yet. Null when that could not be read, or no one has started. */
      missing: string[] | null
      review: LeadQualification["review_state"] | "unreadable"
    }

const label = (key: LeadQualification["missing"][number]) =>
  key === "vehicle" ? "Vehicle" : key === "open_questions" ? "Open questions" : QUALIFICATION_NEXT_TARGET_LABELS[key]

/**
 * The inquiry behind a lead, and what is still unknown about the request. Read on the
 * owner's session; the database checks the owner. A failed read is never "no inquiry".
 */
export async function readLeadInquiry(db: SupabaseClient, shopId: string, leadId: string): Promise<LeadInquiry> {
  const { data, error } = await db.rpc("lead_inquiry", { p_shop: shopId, p_lead: leadId })
  if (error) {
    console.error("[data/lead-inquiry] read failed:", error.code)
    return { status: "unreadable" }
  }
  if (data === null) return { status: "none" }
  const parsed = found.safeParse(data)
  if (!parsed.success) return { status: "unreadable" }
  const id = parsed.data.workflow_id
  const record = await loadLeadQualification(db, shopId, id)
  const review = record.ok ? record.data.review_state : "unreadable"
  return {
    status: "found",
    href: `/intake/${id}?shop=${shopId}`,
    review,
    missing: record.ok && review !== "not_started" ? record.data.missing.map(label) : null,
  }
}
