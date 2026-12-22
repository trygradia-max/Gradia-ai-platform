/**
 * Aurinko OAuth callback:
 *   1. Verify state nonce against the HttpOnly cookie set on /start.
 *   2. Exchange the code for an account access token.
 *   3. Read account info, create the /email/messages webhook subscription,
 *      and persist everything to the shop row.
 *   4. Redirect to /settings with a success or error flag for the UI.
 */

import { cookies, headers } from "next/headers"

import {
  createMessagesSubscription,
  exchangeAuthCode,
  getAccount,
} from "@/lib/aurinko"
import { encryptSecret } from "@/lib/crypto"
import { finishOauth } from "@/lib/oauth-popup"
import { safeInternalPath } from "@/lib/safe-internal-path"
import { matchesConnectionState } from "@/lib/connection-state"
import { requireShop, requireUser } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const STATE_COOKIE = "aurinko_oauth_state"

// Deliberately NOT resolveInteractiveOrigin (src/lib/request-origin.ts):
// this builds the Aurinko *webhook* subscription target, a durable
// server-to-server callback Aurinko will POST to long after this request
// ends. It must stay on the stable configured host even when the OAuth
// round trip itself started on a Preview deployment that will disappear.
async function resolveOrigin(): Promise<string> {
  const configured = process.env.GRADIA_DASHBOARD_URL?.trim()
  if (configured) {
    try {
      return new URL(configured).origin
    } catch {
      // fall through
    }
  }
  const h = await headers()
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000"
  const proto =
    h.get("x-forwarded-proto") ??
    (host.startsWith("localhost") ? "http" : "https")
  return `${proto}://${host}`
}

const NEXT_COOKIE = "aurinko_oauth_next"

/** Lands on the wizard step (when the flow started there) or /settings. */
function settingsRedirect(status: "ok" | string, next?: string | null): string {
  const safeNext = safeInternalPath(next)
  if (safeNext) return safeNext
  const params = new URLSearchParams({ email: status })
  return `/settings?${params.toString()}`
}

export async function GET(request: Request) {
  const shop = await requireShop()
  const owner = await requireUser()

  // Consume both one-shot cookies up front so every exit path (provider
  // error, missing params, state mismatch, failures, success) clears them.
  // The next value is untrusted input: revalidate it after reading it back.
  const cookieStore = await cookies()
  const stateCookie = cookieStore.get(STATE_COOKIE)?.value
  const nextPath = safeInternalPath(cookieStore.get(NEXT_COOKIE)?.value)
  cookieStore.delete(STATE_COOKIE)
  cookieStore.delete(NEXT_COOKIE)

  const url = new URL(request.url)
  const code = url.searchParams.get("code")
  const state = url.searchParams.get("state")
  const error = url.searchParams.get("error")

  if (error) {
    console.warn("[aurinko callback] provider returned error")
    return finishOauth(settingsRedirect("denied"))
  }

  if (!code || !state) {
    return finishOauth(settingsRedirect("missing_params"))
  }

  if (!matchesConnectionState(stateCookie, state, owner.id, shop.id)) {
    console.warn("[aurinko callback] state nonce mismatch")
    return finishOauth(settingsRedirect("state_mismatch"))
  }

  let token
  try {
    token = await exchangeAuthCode(code)
  } catch {
    console.error("[aurinko callback] token exchange failed")
    return finishOauth(settingsRedirect("token_exchange_failed"))
  }

  let account
  try {
    account = await getAccount(token.accessToken)
  } catch {
    console.error("[aurinko callback] account fetch failed")
    return finishOauth(settingsRedirect("account_fetch_failed"))
  }

  const origin = await resolveOrigin()
  const notificationUrl = `${origin}/api/aurinko/webhook`

  let subscription
  try {
    subscription = await createMessagesSubscription(
      token.accessToken,
      notificationUrl
    )
  } catch {
    console.error("[aurinko callback] subscription create failed")
    return finishOauth(settingsRedirect("subscription_failed"))
  }

  let encryptedToken: string | null
  try {
    encryptedToken = encryptSecret(token.accessToken)
  } catch {
    console.error("[aurinko callback] token encryption failed")
    return finishOauth(settingsRedirect("save_failed"))
  }

  const supabase = await createClient()
  const { data: saved, error: updateErr } = await supabase
    .from("shops")
    .update({
      aurinko_account_id: account.id,
      aurinko_account_email: account.email,
      aurinko_access_token_enc: encryptedToken,
      aurinko_token_expires_at: token.expiresAt,
      aurinko_subscription_id: subscription.id,
    })
    .eq("id", shop.id)
    .eq("owner_id", owner.id)
    .select("id")
    .maybeSingle()

  if (updateErr || saved?.id !== shop.id) {
    console.error("[aurinko callback] shop update failed")
    return finishOauth(settingsRedirect("save_failed"))
  }

  return finishOauth(settingsRedirect("ok", nextPath))
}
