/**
 * The two things US law asks of a follow-up or offer email: the shop's mailing address and a
 * working way to stop. Added when the email is sent, so an edited draft can't lose them.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

import { configuredAppOrigin } from "@/lib/app-origin"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.unsubscribe

/** Key on `shops.settings`. */
export const MAILING_ADDRESS_KEY = "mailing_address"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function readMailingAddress(settings: Record<string, unknown> | null | undefined): string | null {
  const value = settings?.[MAILING_ADDRESS_KEY]
  return typeof value === "string" && value.trim() ? value.trim() : null
}

/** One line, long enough to be an address and with a number in it. Null when it can't be one. */
export function cleanMailingAddress(raw: string): string | null {
  const line = raw.replace(/\s*[\r\n]+\s*/g, ", ").replace(/\s+/g, " ").trim()
  return line.length >= 10 && line.length <= 200 && /\d/.test(line) && !/[<>]|https?:/i.test(line) ? line : null
}

export const isMessageId = (value: string): boolean => UUID.test(value)
export const unsubscribePath = (messageId: string): string => `/u/${messageId}`

/** Offers, and check-ins the customer didn't ask for. An answer in their own thread is neither. */
export function needsFooter(payload: { category?: unknown; follow_up?: unknown }, inTheirThread: boolean): boolean {
  return payload.follow_up === true || (payload.category !== "transactional" && !inTheirThread)
}

export type FooterResult = { ok: true; footer: string } | { ok: false; error: string }

/** The footer for this message, or why it can't be sent yet. */
export async function followUpFooter(
  db: SupabaseClient,
  shop: { id: string; name: string; settings: Record<string, unknown> | null },
  messageId: string,
  destination: string
): Promise<FooterResult> {
  const address = readMailingAddress(shop.settings)
  if (!address) return { ok: false, error: T.hold.address }
  const origin = configuredAppOrigin()
  if (!origin) return { ok: false, error: T.hold.link }
  const { data, error } = await db.from("marketing_email_stops").select("destination").eq("shop_id", shop.id).eq("destination", destination).maybeSingle()
  if (error) return { ok: false, error: T.hold.unread }
  if (data) return { ok: false, error: T.hold.stopped }
  return { ok: true, footer: `\n\n--\n${shop.name}\n${address}\n${T.footer(`${origin}${unsubscribePath(messageId)}`)}` }
}
