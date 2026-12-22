/**
 * Initiates the Aurinko OAuth flow:
 *   1. Bind the return to the signed-in owner and the current shop.
 *   2. Store an HttpOnly binding and send only the nonce as `state`. The callback verifies
 *      they match before exchanging the code (CSRF protection).
 *   3. Redirect to Aurinko's hosted authorize URL.
 *
 * `?access=calendar` asks Google for the calendar only. Without it the request is
 * the full Gmail + Calendar connection.
 */

import { redirect } from "next/navigation"
import { cookies } from "next/headers"

import { buildAuthorizeUrl } from "@/lib/aurinko"
import { connectionStatus } from "@/lib/data/connections"
import { GOOGLE_SCOPES, parseGoogleAccess } from "@/lib/google-access"
import { resolveInteractiveOrigin } from "@/lib/request-origin"
import { safeInternalPath } from "@/lib/safe-internal-path"
import { newConnectionState } from "@/lib/connection-state"
import { requireShop, requireUser } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const STATE_COOKIE = "aurinko_oauth_state"
const NEXT_COOKIE = "aurinko_oauth_next"
const ACCESS_COOKIE = "aurinko_oauth_access"
const STATE_COOKIE_MAX_AGE_SECONDS = 60 * 10 // 10 minutes

export async function GET(request: Request) {
  const shop = await requireShop()
  const owner = await requireUser()

  if (!process.env.AURINKO_CLIENT_ID?.trim()) {
    return new Response(
      "Aurinko is not configured on this server yet.",
      { status: 500 }
    )
  }

  const url = new URL(request.url)
  const next = safeInternalPath(url.searchParams.get("next"))
  const access = parseGoogleAccess(url.searchParams.get("access"))

  // A calendar-only grant would replace a working mailbox and drop its mail access.
  if (access === "calendar") {
    const supabase = await createClient()
    const { data, error } = await supabase
      .from("shops")
      .select("aurinko_access_token_enc, aurinko_account_id, settings")
      .eq("id", shop.id)
      .eq("owner_id", owner.id)
      .maybeSingle()
    if (error) return new Response("Couldn't check the current connection. Try again.", { status: 503 })
    if (connectionStatus(data).email.connected) redirect(next ?? "/settings#email")
  }

  const { state, cookie } = newConnectionState(owner.id, shop.id)
  const cookieStore = await cookies()
  cookieStore.set({
    name: STATE_COOKIE,
    value: cookie,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: STATE_COOKIE_MAX_AGE_SECONDS,
  })

  // Where to land after the callback (the onboarding wizard passes
  // ?next=/onboarding?step=5 so the owner returns mid-flow). Strict
  // same-origin paths only (see safeInternalPath); the callback revalidates,
  // consumes and clears the cookie. A missing or rejected value clears any
  // stale cookie from an earlier attempt so it cannot leak into this flow.
  if (!next) {
    cookieStore.delete(NEXT_COOKIE)
  } else {
    cookieStore.set({
      name: NEXT_COOKIE,
      value: next,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: STATE_COOKIE_MAX_AGE_SECONDS,
    })
  }

  if (access === "calendar") {
    cookieStore.set({
      name: ACCESS_COOKIE,
      value: access,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: STATE_COOKIE_MAX_AGE_SECONDS,
    })
  } else {
    cookieStore.delete(ACCESS_COOKIE)
  }

  const origin = resolveInteractiveOrigin(request)
  const authorizeUrl = buildAuthorizeUrl({
    returnUrl: `${origin}/api/aurinko/auth/callback`,
    state,
    scopes: GOOGLE_SCOPES[access],
  })

  redirect(authorizeUrl)
}
