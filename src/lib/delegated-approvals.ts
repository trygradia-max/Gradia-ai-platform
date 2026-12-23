import { z } from "zod"

import { matchMenuServices } from "@/lib/quotes"
import type { PendingActionType } from "@/lib/types/database"

/** What an owner can hand to a manager. PostgreSQL decides from the live grant; this only refuses the rest. */
export const DELEGABLE_ACTIONS = [
  "send_sms",
  "send_email",
  "create_quote",
  "book_appointment",
  "reschedule_appointment",
  "cancel_appointment",
] as const satisfies readonly PendingActionType[]
export const isDelegable = (type: string): boolean => (DELEGABLE_ACTIONS as readonly string[]).includes(type)

const reviewHash = z.string().regex(/^[0-9a-f]{64}$/)
export const delegatedApprovalCommandSchema = z
  .object({ shopId: z.string().uuid(), actionId: z.string().uuid(), reviewHash })
  .strict()
export const delegatedApprovalsSchema = z.object({
  viewer_role: z.enum(["owner", "manager"]),
  items: z
    .array(
      z.object({
        action_id: z.string().uuid(),
        action_type: z.enum(DELEGABLE_ACTIONS),
        created_at: z.string().datetime({ offset: true }),
        customer_id: z.string().uuid().nullable(),
        customer_name: z.string().nullable(),
        destination: z.string().nullable(),
        subject: z.string().nullable(),
        body: z.string().nullable(),
        purpose: z.enum(["service", "marketing"]).nullable(),
        reason: z.string().nullable(),
        vehicle: z.string().nullable(),
        services: z.array(z.string()),
        starts_at: z.string().nullable(),
        current_at: z.string().nullable(),
        requested_text: z.string().nullable(),
        conflict: z.string().nullable(),
        review_hash: reviewHash,
      })
    )
    .max(21),
  menu: z.array(z.object({ name: z.string(), price_cents: z.number().int().nonnegative() })),
})
export type DelegatedApproval = z.infer<typeof delegatedApprovalsSchema>["items"][number]

/**
 * What a quote would come to at base menu prices, with the same name matching approving uses.
 * The final price can differ by vehicle size, and the card says so. Null when a service isn't on the menu.
 */
export function menuEstimate(services: string[], menu: { name: string; price_cents: number }[]): number | null {
  const lines = services.map((name) => matchMenuServices(menu, [name]).matched)
  if (lines.length === 0 || lines.some((m) => m.length === 0)) return null
  return matchMenuServices(menu, services).matched.reduce((sum, s) => sum + s.price_cents, 0)
}
