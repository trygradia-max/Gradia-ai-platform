import { z } from "zod"

export const MARKETING_METHODS = ["signed_form", "online_form", "their_message", "in_person"] as const
export type MarketingMethod = (typeof MARKETING_METHODS)[number]
/** Marketing texts need a written yes, so a spoken one is offered for email only. */
export const METHODS_FOR = {
  sms: ["signed_form", "online_form", "their_message"],
  email: MARKETING_METHODS,
} as const satisfies Record<"sms" | "email", readonly MarketingMethod[]>

const channelChoice = z.object({
  channel: z.enum(["sms", "email"]),
  destination: z.string().nullable(),
  state: z.enum(["no_contact", "stopped", "yes", "no", "not_asked"]),
  at: z.string().nullable(),
  source: z.enum(["website_form", "owner", "their_text"]).nullable(),
})
export const marketingChoicesSchema = z.array(channelChoice).length(2)
export type MarketingChoice = z.infer<typeof channelChoice>

export const recordMarketingChoiceSchema = z
  .object({
    shopId: z.string().uuid(),
    customerId: z.string().uuid(),
    channel: z.enum(["sms", "email"]),
    destination: z.string().min(3).max(320),
    agreed: z.boolean(),
    method: z.enum(MARKETING_METHODS).nullable(),
    commandId: z.string().uuid(),
  })
  .strict()
  .refine((v) => (v.agreed ? v.method !== null && (METHODS_FOR[v.channel] as readonly string[]).includes(v.method) : v.method === null))
