/**
 * Initiates the Aurinko OAuth flow:
 *   1. Bind the return to the signed-in owner and the current shop.
 *   2. Store an HttpOnly binding and send only the nonce as `state`. The callback verifies
 *      they match before exchanging the code (CSRF protection).
 *   3. Redirect to Aurinko's hosted authorize URL.
 */

import { redirect } from "next/navigation"
import { cookies } from "next/headers"

import { buildAuthorizeUrl } from "@/lib/aurinko"
import { resolveInteractiveOrigin } from "@/lib/request-origin"
import { safeInternalPath } from "@/lib/safe-internal-path"
import { newConnectionState } from "@/lib/connection-state"
import { requireShop, requireUser } from "@/lib/shop"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const STATE_COOKIE = "aurinko_oauth_state"
const NEXT_COOKIE = "aurinko_oauth_next"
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
  const next = safeInternalPath(new URL(request.url).searchParams.get("next"))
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

  const origin = resolveInteractiveOrigin(request)
  const authorizeUrl = buildAuthorizeUrl({
    returnUrl: `${origin}/api/aurinko/auth/callback`,
    state,
  })

  redirect(authorizeUrl)
}
