/** Starts the owner's Meta page connection for lead ads. Owner only; state is bound to the shop. */
import { randomBytes } from "node:crypto"
import { cookies } from "next/headers"
import { redirect } from "next/navigation"

import { configuredChannels } from "@/lib/channel-readiness"
import { metaAuthorizeUrl } from "@/lib/meta-graph"
import { META_STATE_COOKIE, metaCookie } from "@/lib/meta-lead-session"
import { resolveInteractiveOrigin } from "@/lib/request-origin"
import { requireShop } from "@/lib/shop"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const shop = await requireShop()
  if (!configuredChannels().meta) redirect("/settings?meta=not_configured#meta")
  const state = `${randomBytes(24).toString("hex")}.${shop.id}`
  ;(await cookies()).set({ name: META_STATE_COOKIE, value: state, ...metaCookie("/api/meta-lead-ads") })
  redirect(metaAuthorizeUrl({
    redirectUri: `${resolveInteractiveOrigin(request)}/api/meta-lead-ads/auth/callback`,
    state,
  }))
}
