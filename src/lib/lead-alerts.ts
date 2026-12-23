/**
 * Tells the owner a new lead arrived. The database decides what is due, once per
 * inquiry; this sends it through the independent operational sender, never the
 * shop's customer mailbox. Off until that sender is configured. The email carries
 * no customer details.
 */
import { after } from "next/server"
import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod"

import { managerNotificationConfig, sendManagerNotification } from "@/lib/notification-email-provider"

const jobSchema = z.object({
  id: z.string().uuid(),
  shop_id: z.string().uuid(),
  shop_name: z.string(),
  channel: z.enum(["website_form", "meta", "sms"]),
  recipient_email: z.email(),
  sender_email: z.email(),
  attempts: z.number().int().min(1).max(3),
})
const SOURCE = { website_form: "your website", meta: "Facebook", sms: "a text message" } as const
const MAX_PER_RUN = 25

export type LeadAlertRun = { state: "disabled" | "done" | "unavailable"; sent: number; unsent: number }

export function leadAlertMessage(job: z.infer<typeof jobSchema>, baseUrl: string): { subject: string; body: string } {
  // One line, no header injection from a shop name.
  const shop = job.shop_name.replace(/[\r\n\t]+/g, " ").trim().slice(0, 80) || "your shop"
  return {
    subject: `New lead for ${shop}`,
    body: [
      `A new lead came in from ${SOURCE[job.channel]}.`,
      "",
      `Open it to check the details and reply: ${baseUrl}/intake/${job.id}?shop=${job.shop_id}`,
      "",
      "Gradia sent this because new-lead alerts are on. Change that in Settings.",
    ].join("\n"),
  }
}

function baseUrl(): string | null {
  try {
    return new URL(process.env.GRADIA_DASHBOARD_URL?.trim() ?? "").origin
  } catch {
    return null
  }
}

export function leadAlertsAvailable(): boolean {
  return managerNotificationConfig() !== null && baseUrl() !== null
}

/** After the visitor or provider has its answer. The five-minute cron catches anything this misses. */
export function alertOwnersAfterResponse(db: SupabaseClient, limit = 3): void {
  if (!leadAlertsAvailable()) return
  try {
    after(() => deliverLeadAlerts(db, limit))
  } catch {
    // Outside a request there is nothing to run after.
  }
}

/** Sends every alert that is due now. Never throws. */
export async function deliverLeadAlerts(db: SupabaseClient, limit = MAX_PER_RUN): Promise<LeadAlertRun> {
  const config = managerNotificationConfig()
  const base = baseUrl()
  const run: LeadAlertRun = { state: "done", sent: 0, unsent: 0 }
  if (!config || !base) return { ...run, state: "disabled" }
  try {
    for (let i = 0; i < limit; i += 1) {
      const claimed = await db.rpc("claim_new_lead_alert", { p_sender: config.from })
      if (claimed.error) return { ...run, state: "unavailable" }
      if (claimed.data === null) return run
      const job = jobSchema.safeParse(claimed.data)
      if (!job.success || job.data.sender_email !== config.from) return { ...run, state: "unavailable" }
      const { state, providerId } = await sendManagerNotification({
        id: job.data.id,
        sender_email: job.data.sender_email,
        recipient_email: job.data.recipient_email,
        ...leadAlertMessage(job.data, base),
      })
      const finished = await db.rpc("finish_new_lead_alert", {
        p_id: job.data.id, p_attempt: job.data.attempts, p_outcome: state, p_provider_id: providerId,
      })
      if (finished.error || finished.data !== true) return { ...run, state: "unavailable" }
      if (state === "accepted") run.sent += 1
      else run.unsent += 1
    }
    return run
  } catch {
    return { ...run, state: "unavailable" }
  }
}
