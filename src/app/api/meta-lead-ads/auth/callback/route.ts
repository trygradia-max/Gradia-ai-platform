/**
 * Returns from Meta's dialog. Verifies the state (nonce and shop), exchanges the
 * code and keeps the encrypted user token for ten minutes so the owner can pick a
 * page. Nothing is bound here: choosing the page is always a separate explicit step.
 */
import { cookies } from "next/headers"
import { redirect } from "next/navigation"

import { constantTimeEqual } from "@/lib/crypto"
import { exchangeMetaCode, MetaGraphError } from "@/lib/meta-graph"
import { META_STATE_COOKIE, stashMetaUserToken } from "@/lib/meta-lead-session"
import { resolveInteractiveOrigin } from "@/lib/request-origin"
import { requireShop } from "@/lib/shop"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const finish = (status: string): never => redirect(`/settings?meta=${status}#meta`)

export async function GET(request: Request) {
  const shop = await requireShop()
  const params = new URL(request.url).searchParams
  const store = await cookies()
  const expected = store.get(META_STATE_COOKIE)?.value
  store.delete({ name: META_STATE_COOKIE, path: "/api/meta-lead-ads" })

  const state = params.get("state")
  if (!expected || !state || !constantTimeEqual(expected, state) || !expected.endsWith(`.${shop.id}`)) finish("state_mismatch")
  if (params.get("error")) finish("denied")
  const code = params.get("code")
  if (!code) finish("missing_params")

  let status = "pick"
  try {
    await stashMetaUserToken(shop.id, await exchangeMetaCode({
      code: code!,
      redirectUri: `${resolveInteractiveOrigin(request)}/api/meta-lead-ads/auth/callback`,
    }))
  } catch (err) {
    console.error("[meta-lead-ads callback] exchange failed", err instanceof MetaGraphError ? err.kind : "store_failed")
    status = "exchange_failed"
  }
  finish(status)
}
