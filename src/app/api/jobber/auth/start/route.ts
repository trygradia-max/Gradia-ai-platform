/**
 * Initiates the Jobber OAuth flow. Mirrors the Aurinko start route:
 *   1. Require a logged-in user with a shop.
 *   2. Bind the nonce to this owner and shop in an HttpOnly cookie.
 *   3. Redirect to Jobber's hosted authorize URL.
 *
 * The callback verifies the state cookie before exchanging the code.
 */

import { createHash, randomBytes } from "node:crypto"
import { redirect } from "next/navigation"
import { cookies } from "next/headers"

import { buildAuthorizeUrl } from "@/lib/jobber"
import { resolveInteractiveOrigin } from "@/lib/request-origin"
import { newConnectionState } from "@/lib/connection-state"
import { requireShop, requireUser } from "@/lib/shop"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const STATE_COOKIE = "jobber_oauth_state"
const STATE_COOKIE_MAX_AGE_SECONDS = 60 * 10 // 10 minutes

export async function GET(request: Request) {
  const shop = await requireShop()
  const owner = await requireUser()

  if (!process.env.JOBBER_CLIENT_ID?.trim() || !process.env.JOBBER_CLIENT_SECRET?.trim()) {
    return new Response("Jobber is not configured on this server yet.", {
      status: 500,
    })
  }

  const { state, cookie } = newConnectionState(owner.id, shop.id)
  const verifier = randomBytes(32).toString("base64url")
  const cookieStore = await cookies()
  const cookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: STATE_COOKIE_MAX_AGE_SECONDS,
  } as const
  cookieStore.set({ ...cookieOptions, name: STATE_COOKIE, value: cookie })
  cookieStore.set({ ...cookieOptions, name: "jobber_oauth_verifier", value: verifier })

  const origin = resolveInteractiveOrigin(request)
  const authorizeUrl = buildAuthorizeUrl({
    redirectUri: `${origin}/api/jobber/auth/callback`,
    state,
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
  })

  redirect(authorizeUrl)
}
