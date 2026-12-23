/**
 * A drafted follow-up can wait in Approvals while the world moves on. This says, from the
 * record, why one should no longer go out. Read at sending and by the hourly tidy-up.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

import { isQuoteExpired } from "@/lib/quotes"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.approvals.stale
/** Messages about a visit that hasn't happened yet. */
const BEFORE_VISIT = ["appointment_reminder", "appointment_confirm", "booking_confirmation"]

export async function staleMessageReason(db: SupabaseClient, shopId: string, payload: Record<string, unknown>, now: Date = new Date()): Promise<string | null> {
  const source = String(payload.source ?? "")
  if (BEFORE_VISIT.includes(source) && payload.appointment_id) {
    const { data, error } = await db.from("appointments").select("scheduled_at").eq("shop_id", shopId).eq("id", String(payload.appointment_id)).maybeSingle()
    if (error) return T.unread
    if (!data) return T.jobGone
    const at = Date.parse((data as { scheduled_at: string }).scheduled_at)
    if (at <= now.getTime()) return T.jobStarted
    if (typeof payload.iso_start_time === "string" && Date.parse(payload.iso_start_time) !== at) return T.jobMoved
    return null
  }
  if (source === "automation:quote_followup" && payload.quote_id) {
    const { data, error } = await db.from("quotes").select("status, valid_until, customer_id").eq("shop_id", shopId).eq("id", String(payload.quote_id)).maybeSingle()
    if (error) return T.unread
    const quote = data as { status: string; valid_until: string | null; customer_id: string | null } | null
    if (!quote || !["sent", "viewed"].includes(quote.status)) return T.quoteAnswered
    if (isQuoteExpired(quote.valid_until)) return T.quoteExpired
    if (quote.customer_id && typeof payload.drafted_at === "string" && await wroteSince(db, shopId, quote.customer_id, payload.drafted_at)) return T.wroteBack
  }
  return null
}

/** Has this customer written or called since then? Unreadable counts as yes. */
export async function wroteSince(db: SupabaseClient, shopId: string, customerId: string, sinceIso: string): Promise<boolean> {
  const { data, error } = await db.from("interactions").select("id").eq("shop_id", shopId).eq("customer_id", customerId).eq("role", "customer").gt("occurred_at", sinceIso).limit(1)
  return Boolean(error) || (data?.length ?? 0) > 0
}

const TIDY_SOURCES = [...BEFORE_VISIT, "automation:quote_followup"]

/** Take back waiting cards that no longer make sense, so Approvals only holds real work. */
export async function withdrawStaleMessages(db: SupabaseClient, shopId: string, now: Date = new Date()): Promise<number> {
  const { data, error } = await db
    .from("pending_actions").select("id, payload").eq("shop_id", shopId).eq("status", "pending")
    .in("action_type", ["send_sms", "send_email"]).in("payload->>source", TIDY_SOURCES).order("created_at", { ascending: true }).limit(100)
  if (error) return 0
  let withdrawn = 0
  for (const row of (data as { id: string; payload: Record<string, unknown> }[] | null) ?? []) {
    const reason = await staleMessageReason(db, shopId, row.payload, now)
    if (!reason || reason === T.unread) continue
    // Only a card still waiting. One the owner is deciding right now is left alone.
    const { data: gone } = await db.from("pending_actions").delete().eq("id", row.id).eq("shop_id", shopId).eq("status", "pending").select("id")
    if (!gone?.length) continue
    withdrawn += 1
    // The job moved, so its reminder is due again at the new time.
    if (reason === T.jobMoved) {
      for (const stamp of ["reminder_pending_action_id", "confirm_pending_action_id"]) {
        await db.from("appointments").update({ [stamp]: null }).eq("shop_id", shopId).eq("id", String(row.payload.appointment_id)).eq(stamp, row.id)
      }
    }
  }
  return withdrawn
}
