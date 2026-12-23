"use server"

import { isMessageId } from "@/lib/email-footer"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * The link in a follow-up or offer email. The message's own unguessable id is the only key:
 * the shop and address come from that record, never from the visitor.
 */
export async function loadUnsubscribe(token: string): Promise<{ shopName: string } | null> {
  if (!isMessageId(token)) return null
  const { data } = await createServiceClient()
    .from("pending_actions").select("shops(name)").eq("id", token).eq("action_type", "send_email").eq("status", "approved").maybeSingle()
  const shop = (data as unknown as { shops: { name: string } | null } | null)?.shops
  return shop ? { shopName: shop.name } : null
}

export async function confirmUnsubscribe(token: string): Promise<{ ok: boolean }> {
  if (!isMessageId(token)) return { ok: false }
  const { data, error } = await createServiceClient().rpc("stop_marketing_email", { p_action: token })
  return { ok: !error && data === true }
}
