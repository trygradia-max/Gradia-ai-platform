/**
 * Jobber OAuth callback:
 *   1. Verify the state cookie set on /start.
 *   2. Exchange the code for access + refresh tokens.
 *   3. Read account info (verifies the token works + gives us a
 *      display name for the settings card).
 *   4. Encrypt both tokens at rest and persist to the shop row.
 *   5. Redirect to /settings with a status flag for the UI.
 */

import { cookies } from "next/headers"

import { encryptSecret } from "@/lib/crypto"
import {
  exchangeAuthorizationCode,
  fetchAccountInfo,
} from "@/lib/jobber"
import { markCrmJustConnected } from "@/lib/crm-health"
import { finishOauth } from "@/lib/oauth-popup"
import { resolveInteractiveOrigin } from "@/lib/request-origin"
import { matchesConnectionState } from "@/lib/connection-state"
import { requireShop, requireUser } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const STATE_COOKIE = "jobber_oauth_state"

function settingsRedirect(status: string): string {
  const params = new URLSearchParams({ jobber: status })
  return `/settings?${params.toString()}`
}

// Must resolve identically to /api/jobber/auth/start's redirectUri — Jobber's
// token exchange rejects a mismatch. Both routes go through
// resolveInteractiveOrigin so a Preview round trip matches itself instead of
// silently falling back to the production host.
function buildRedirectUri(request: Request): string {
  return `${resolveInteractiveOrigin(request)}/api/jobber/auth/callback`
}

export async function GET(request: Request) {
  const shop = await requireShop()
  const owner = await requireUser()

  const url = new URL(request.url)
  const code = url.searchParams.get("code")
  const state = url.searchParams.get("state")
  const oauthError = url.searchParams.get("error")

  const cookieStore = await cookies()
  const stateCookie = cookieStore.get(STATE_COOKIE)?.value
  const codeVerifier = cookieStore.get("jobber_oauth_verifier")?.value
  cookieStore.delete(STATE_COOKIE)
  cookieStore.delete("jobber_oauth_verifier")

  if (oauthError) {
    console.warn("[jobber callback] provider returned error")
    return finishOauth(settingsRedirect("denied"))
  }
  if (!code || !state) {
    return finishOauth(settingsRedirect("missing_params"))
  }

  if (!codeVerifier || !/^[A-Za-z0-9_-]{43}$/.test(codeVerifier) ||
      !matchesConnectionState(stateCookie, state, owner.id, shop.id)) {
    console.warn("[jobber callback] state nonce mismatch")
    return finishOauth(settingsRedirect("state_mismatch"))
  }

  const redirectUri = buildRedirectUri(request)

  let tokens
  try {
    tokens = await exchangeAuthorizationCode({ code, redirectUri, codeVerifier })
  } catch {
    console.error("[jobber callback] token exchange failed")
    return finishOauth(settingsRedirect("token_exchange_failed"))
  }

  let account
  try {
    account = await fetchAccountInfo(tokens.accessToken)
  } catch {
    console.error("[jobber callback] account fetch failed")
    return finishOauth(settingsRedirect("account_fetch_failed"))
  }

  let accessEnc: string | null
  let refreshEnc: string | null
  try {
    accessEnc = encryptSecret(tokens.accessToken)
    refreshEnc = tokens.refreshToken
      ? encryptSecret(tokens.refreshToken)
      : null
  } catch {
    console.error("[jobber callback] token encryption failed")
    return finishOauth(settingsRedirect("save_failed"))
  }

  const supabase = await createClient()
  const { data: saved, error: updateErr } = await supabase
    .from("shops")
    .update({
      jobber_account_id: account.id,
      jobber_account_name: account.name,
      jobber_access_token_enc: accessEnc,
      jobber_refresh_token_enc: refreshEnc,
      jobber_token_expires_at: tokens.expiresAt,
    })
    .eq("id", shop.id)
    .eq("owner_id", owner.id)
    .select("id")
    .maybeSingle()
  if (updateErr || saved?.id !== shop.id) {
    console.error("[jobber callback] shop update failed")
    return finishOauth(settingsRedirect("save_failed"))
  }

  // Pop the CRM cleanup card on Home next time they land.
  await markCrmJustConnected(supabase, shop.id)

  return finishOauth(settingsRedirect("ok"))
}
