import type { SupabaseClient } from "@supabase/supabase-js"

/**
 * Where a draft quote's own text or email stands, read from its approval cards. A draft is
 * not always "not sent": its message can be waiting in Approvals, can have no confirmed
 * result, or can have gone out without the quote being marked as sent.
 */
export type QuoteSendState = {
  state: "waiting" | "unconfirmed" | "unmarked"
  actionId: string
  via: "sms" | "email"
}

export type QuoteSendRow = { id: string; action_type: string; status: string; result_id: string | null; quote_id: string | null }

export const SEND_ACTION = { sms: "send_sms", email: "send_email" } as const

/** Worst first: a message that went out matters more than one still waiting. */
const RANK = { unmarked: 0, unconfirmed: 1, waiting: 2 } as const

export function quoteSendState(rows: readonly QuoteSendRow[]): QuoteSendState | null {
  const states = rows.flatMap((row): QuoteSendState[] => {
    const via = row.action_type === SEND_ACTION.sms ? "sms" : row.action_type === SEND_ACTION.email ? "email" : null
    if (!via) return []
    if (row.status === "pending" || row.status === "edit_requested") return [{ state: "waiting", actionId: row.id, via }]
    // Approved is not sent: only a recorded result says the message left.
    if (row.status === "approved") return [{ state: row.result_id ? "unmarked" : "unconfirmed", actionId: row.id, via }]
    return []
  })
  return states.sort((a, b) => RANK[a.state] - RANK[b.state])[0] ?? null
}

const IDS_PER_READ = 50

/** The messages staged for these quotes, by quote. Null when they could not be read: unknown, never "none". */
export async function readQuoteSends(
  db: SupabaseClient,
  shopId: string,
  quoteIds: readonly string[]
): Promise<Map<string, QuoteSendRow[]> | null> {
  const byQuote = new Map<string, QuoteSendRow[]>()
  // The ids travel in the request's address, which has a length limit.
  const chunks = Array.from({ length: Math.ceil(quoteIds.length / IDS_PER_READ) }, (_, i) =>
    quoteIds.slice(i * IDS_PER_READ, (i + 1) * IDS_PER_READ)
  )
  const reads = await Promise.all(
    chunks.map((ids) =>
      db
        .from("pending_actions")
        .select("id, action_type, status, result_id, quote_id:payload->>quote_id")
        .eq("shop_id", shopId)
        .in("action_type", Object.values(SEND_ACTION))
        .in("status", ["pending", "edit_requested", "approved"])
        .in("payload->>quote_id", ids)
    )
  )
  for (const { data, error } of reads) {
    if (error || !data) return null
    for (const row of data as unknown as QuoteSendRow[]) {
      if (row.quote_id) byQuote.set(row.quote_id, [...(byQuote.get(row.quote_id) ?? []), row])
    }
  }
  return byQuote
}
