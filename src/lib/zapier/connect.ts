import { createHash, randomBytes } from "node:crypto"
import { z } from "zod"

import type { SupabaseClient } from "@supabase/supabase-js"

/**
 * Zapier's sign-in. The owner taps Allow in Gradia and Zapier gets one key for that shop: nobody copies anything.
 * PKCE stands in for a client secret, and codes go back to Gradia's own Zapier app only.
 */
export const ZAPIER_CLIENT_ID = "gradia-zapier"
const KEY = /^gzk_[0-9a-f]{64}$/

/** Neither value is secret. Null until Gradia's Zapier app exists, and nothing about Zapier is shown until then. */
export function zapierApp(): { redirectUri: string; url: string } | null {
  const id = process.env.ZAPIER_APP_ID?.trim() ?? ""
  const url = process.env.ZAPIER_APP_URL?.trim() ?? ""
  if (!/^[0-9]{1,12}$/.test(id) || !/^https:\/\/zapier\.com\/[^\s"'<>\\]+$/.test(url)) return null
  return { redirectUri: `https://zapier.com/dashboard/auth/oauth/return/App${id}CLIAPI/`, url }
}

export const digest = (value: string) => createHash("sha256").update(value).digest("hex")
export const challengeFor = (verifier: string) => createHash("sha256").update(verifier).digest("base64url")
export const newCode = () => randomBytes(32).toString("hex")
const newKey = () => `gzk_${randomBytes(32).toString("hex")}`

const requestSchema = z.object({
  client_id: z.literal(ZAPIER_CLIENT_ID),
  response_type: z.literal("code"),
  redirect_uri: z.string().max(300),
  state: z.string().min(1).max(1000),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal("S256"),
})
export type ConnectRequest = z.infer<typeof requestSchema>

/** What Zapier sent the owner here with, or null when any part is not exactly ours. */
export function readConnectRequest(input: unknown): ConnectRequest | null {
  const app = zapierApp()
  const parsed = requestSchema.safeParse(input)
  return app && parsed.success && parsed.data.redirect_uri === app.redirectUri ? parsed.data : null
}

export function returnUrl(request: ConnectRequest, answer: { code: string } | { error: "access_denied" }): string {
  const url = new URL(request.redirect_uri)
  for (const [key, value] of Object.entries(answer)) url.searchParams.set(key, value)
  url.searchParams.set("state", request.state)
  return url.toString()
}

const redeemSchema = z.object({
  grant_type: z.literal("authorization_code"),
  client_id: z.literal(ZAPIER_CLIENT_ID),
  code: z.string().regex(/^[0-9a-f]{64}$/),
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  redirect_uri: z.string().max(300),
})

/** One code for one key. Null for anything expired, used, or not from the sign-in it belongs to. */
export async function redeemCode(db: SupabaseClient, input: unknown): Promise<string | null> {
  const parsed = redeemSchema.safeParse(input)
  if (!parsed.success || parsed.data.redirect_uri !== zapierApp()?.redirectUri) return null
  const key = newKey()
  const { data, error } = await db.rpc("redeem_app_connection", {
    p_code_hash: digest(parsed.data.code), p_challenge: challengeFor(parsed.data.code_verifier), p_redirect: parsed.data.redirect_uri, p_token_hash: digest(key),
  })
  if (error) throw new Error("Zapier sign-in could not be saved")
  return data ? key : null
}

export type ZapierShop = { connectionId: string; id: string; name: string; timezone: string | null }

/** The shop a key opens. The key decides the shop; nothing in a request can. */
export async function shopForKey(db: SupabaseClient, authorization: string | null): Promise<ZapierShop | null> {
  const key = /^Bearer (\S+)$/i.exec(authorization ?? "")?.[1] ?? ""
  if (!KEY.test(key)) return null
  const { data, error } = await db.from("app_connections").select("id, shop:shops!inner(id, name, timezone)").eq("token_hash", digest(key)).eq("provider", "zapier").is("revoked_at", null).maybeSingle()
  if (error) throw new Error("Zapier key could not be read")
  const row = data as unknown as { id: string; shop: { id: string; name: string; timezone: string | null } } | null
  return row ? { connectionId: row.id, ...row.shop } : null
}
