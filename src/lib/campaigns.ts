import type { PendingActionRow } from "@/lib/types/database"

type Item = Pick<PendingActionRow, "id" | "action_type" | "status" | "payload">
export type Campaign<T extends Item = PendingActionRow> = {
  id: string
  reason: string | null
  items: T[]
  /** Ready to go out together. A draft our reviewer flagged, or one being edited, is decided on its own. */
  sendable: T[]
  kind: "sms" | "email" | "mixed"
}

const isFlagged = (payload: Record<string, unknown>) => Boolean((payload.verifier as { flagged?: boolean } | undefined)?.flagged)

/**
 * Offers that were prepared together, so the owner decides once instead of once per person. Only
 * messages staged as one campaign group: replies, reminders and bookings never do. Grouping changes
 * nothing about sending. Each message still goes through its own approval and checks.
 */
export function groupCampaigns<T extends Item>(items: readonly T[]): Campaign<T>[] {
  const by = new Map<string, T[]>()
  for (const item of items) {
    const p = item.payload as Record<string, unknown>
    if (item.action_type !== "send_sms" && item.action_type !== "send_email") continue
    if (p.category !== "marketing" || typeof p.campaign_id !== "string" || !p.campaign_id) continue
    by.set(p.campaign_id, [...(by.get(p.campaign_id) ?? []), item])
  }
  return [...by].filter(([, group]) => group.length > 1).map(([id, group]) => {
    const kinds = new Set(group.map((i) => i.action_type))
    const reason = (group[0].payload as Record<string, unknown>).reason
    return {
      id,
      reason: typeof reason === "string" && reason.trim() ? reason.trim() : null,
      items: group,
      sendable: group.filter((i) => i.status === "pending" && !isFlagged(i.payload as Record<string, unknown>)),
      kind: kinds.size > 1 ? "mixed" : kinds.has("send_sms") ? "sms" : "email",
    }
  })
}

export type CampaignRun = { sent: number; failed: number; left: number; stopped: boolean; reasons: string[] }
/** The same refusal this many times in a row means it isn't about one person (texting hours, no credits). */
const SAME_REFUSAL_LIMIT = 3

/** Sends one at a time, in order, and stops when asked or when everything is being refused for one reason. */
export async function runCampaign(
  ids: readonly string[],
  approve: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>,
  hooks: { stopped: () => boolean; onSent: (id: string) => void; onProgress: (done: number) => void }
): Promise<CampaignRun> {
  let sent = 0, failed = 0, streak = 0, last = ""
  const reasons = new Set<string>()
  for (const [i, id] of ids.entries()) {
    if (hooks.stopped()) return { sent, failed, left: ids.length - i, stopped: true, reasons: [...reasons] }
    const result = await approve(id)
    if (result.ok) {
      sent += 1
      streak = 0
      hooks.onSent(id)
    } else {
      failed += 1
      streak = result.error === last ? streak + 1 : 1
      last = result.error
      reasons.add(result.error)
    }
    hooks.onProgress(i + 1)
    if (streak >= SAME_REFUSAL_LIMIT) return { sent, failed, left: ids.length - i - 1, stopped: false, reasons: [...reasons] }
  }
  return { sent, failed, left: 0, stopped: false, reasons: [...reasons] }
}
