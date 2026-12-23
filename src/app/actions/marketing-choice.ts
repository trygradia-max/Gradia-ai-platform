"use server"

import { revalidatePath } from "next/cache"

import { marketingChoicesSchema, recordMarketingChoiceSchema, type MarketingChoice } from "@/lib/marketing-choice"
import { requireShop, requireUser } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"

const COPY = STRINGS.pages.customers.marketing.result

/** What this customer has said about marketing, or null when it can't be read. */
export async function getMarketingChoices(customerId: string): Promise<MarketingChoice[] | null> {
  const shop = await requireShop()
  try {
    const db = await createClient()
    const result = await db.rpc("read_marketing_choices", { p_shop: shop.id, p_customer: customerId })
    const parsed = result.error ? null : marketingChoicesSchema.safeParse(result.data)
    return parsed?.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Records what the customer told the owner. Sends nothing. The database re-checks everything. */
export async function recordMarketingChoice(input: unknown): Promise<{ ok: boolean; message: string }> {
  const parsed = recordMarketingChoiceSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: COPY.invalid }
  await requireUser()
  const c = parsed.data
  try {
    const db = await createClient()
    const result = await db.rpc("record_marketing_choice", {
      p_shop: c.shopId, p_customer: c.customerId, p_channel: c.channel, p_destination: c.destination,
      p_agreed: c.agreed, p_method: c.method, p_command: c.commandId,
    })
    if (result.error) {
      return { ok: false, message: result.error.code === "PT403" ? COPY.stopped : result.error.code === "PT409" ? COPY.changed : COPY.failed }
    }
    if (!["recorded", "already_recorded"].includes(String((result.data as { status?: unknown } | null)?.status))) return { ok: false, message: COPY.uncertain }
    revalidatePath(`/customers/${c.customerId}`)
    return { ok: true, message: c.agreed ? COPY.yes : COPY.no }
  } catch {
    return { ok: false, message: COPY.uncertain }
  }
}
