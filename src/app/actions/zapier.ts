"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import { getOptionalShop, requireShop } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import { digest, newCode, readConnectRequest, returnUrl, zapierApp } from "@/lib/zapier/connect"

export type ZapierState = { url: string; connected: boolean; lastReceivedAt: string | null }

/** Null until Gradia's Zapier app exists, so a shop is never offered something that can't work. */
export async function getZapierState(): Promise<ZapierState | null> {
  const app = zapierApp()
  if (!app) return null
  const shop = await requireShop()
  const { data, error } = await (await createClient()).rpc("app_connection_status", { p_shop: shop.id, p_provider: "zapier" })
  const parsed = z.object({ connected: z.boolean(), last_received_at: z.string().nullable() }).safeParse(data)
  if (error || !parsed.success) return null
  return { url: app.url, connected: parsed.data.connected, lastReceivedAt: parsed.data.last_received_at }
}

/** The owner's tap on Allow. The shop is the one the page named; if they switched shops since, nothing is connected. */
export async function allowZapier(input: unknown): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  const parsed = z.object({ shopId: z.string().uuid(), request: z.unknown() }).strict().safeParse(input)
  const request = parsed.success ? readConnectRequest(parsed.data.request) : null
  const shop = await getOptionalShop()
  if (!parsed.success || !request || !shop || shop.id !== parsed.data.shopId) return { ok: false, message: STRINGS.zapier.allow.stale }
  const code = newCode()
  const { error } = await (await createClient()).rpc("allow_app_connection", {
    p_shop: shop.id, p_provider: "zapier", p_code_hash: digest(code), p_challenge: request.code_challenge, p_redirect: request.redirect_uri,
  })
  if (error) return { ok: false, message: STRINGS.zapier.allow.failed }
  return { ok: true, url: returnUrl(request, { code }) }
}

export async function disconnectZapier(): Promise<{ ok: boolean; message: string }> {
  const shop = await requireShop()
  const { error } = await (await createClient()).rpc("disconnect_app", { p_shop: shop.id, p_provider: "zapier" })
  revalidatePath("/settings")
  return error ? { ok: false, message: STRINGS.zapier.card.disconnectFailed } : { ok: true, message: STRINGS.zapier.card.disconnected }
}
