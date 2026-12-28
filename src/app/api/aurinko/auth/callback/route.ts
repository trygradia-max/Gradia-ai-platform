/**
 * Aurinko OAuth callback:
 *   1. Verify state nonce against the HttpOnly cookie set on /start.
 *   2. Exchange the code for an account access token.
 *   3. Read account info, create the /email/messages webhook subscription,
 *      and persist everything to the shop row.
 *   4. Redirect to /settings with a success or error flag for the UI.
 *
 * A calendar-only connection skips the mail subscription. It is saved only after
 * the calendar answers a read, because Google lets a person untick the calendar.
 */

import { cookies, headers } from "next/headers"

import {
  createMessagesSubscription,
  exchangeAuthCode,
  getAccount,
} from "@/lib/aurinko"
import { probePrimaryCalendarRead } from "@/lib/calendar-read-check"
import { encryptSecret } from "@/lib/crypto"
import { parseGoogleAccess, withGoogleAccess } from "@/lib/google-access"
import { finishOauth } from "@/lib/oauth-popup"
import { safeInternalPath } from "@/lib/safe-internal-path"
import { matchesConnectionState } from "@/lib/connection-state"
import { pickedCalendars } from "@/lib/shop-calendars"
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
const ACCESS_COOKIE = "aurinko_oauth_access"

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
  const access = parseGoogleAccess(cookieStore.get(ACCESS_COOKIE)?.value)
  cookieStore.delete(STATE_COOKIE)
  cookieStore.delete(NEXT_COOKIE)
  cookieStore.delete(ACCESS_COOKIE)

  // Setup sends an unfinished shop away from Settings, so a calendar problem
  // there returns to the calendar step, which explains it.
  const failed = (status: string) =>
    finishOauth(
      access === "calendar" && nextPath?.startsWith("/onboarding")
        ? `/onboarding?step=calendar&calendar=${status}`
        : settingsRedirect(status)
    )

  const url = new URL(request.url)
  const code = url.searchParams.get("code")
  const state = url.searchParams.get("state")
  const error = url.searchParams.get("error")

  if (error) {
    console.warn("[aurinko callback] provider returned error")
    return failed("denied")
  }

  if (!code || !state) {
    return failed("missing_params")
  }

  if (!matchesConnectionState(stateCookie, state, owner.id, shop.id)) {
    console.warn("[aurinko callback] state nonce mismatch")
    return failed("state_mismatch")
  }

  let token
  try {
    token = await exchangeAuthCode(code)
  } catch {
    console.error("[aurinko callback] token exchange failed")
    return failed("token_exchange_failed")
  }

  let account
  try {
    account = await getAccount(token.accessToken)
  } catch {
    console.error("[aurinko callback] account fetch failed")
    return failed("account_fetch_failed")
  }

  let subscriptionId: string | null = null
  if (access === "calendar") {
    const { state: readState } = await probePrimaryCalendarRead(token.accessToken)
    if (readState !== "readable") {
      console.warn(`[aurinko callback] calendar read ${readState}`)
      return failed(readState === "permission_denied" ? "calendar_denied" : "calendar_unreadable")
    }
  } else {
    const origin = await resolveOrigin()
    try {
      const subscription = await createMessagesSubscription(
        token.accessToken,
        `${origin}/api/aurinko/webhook`
      )
      subscriptionId = subscription.id
    } catch {
      console.error("[aurinko callback] subscription create failed")
      return failed("subscription_failed")
    }
  }

  let encryptedToken: string | null
  try {
    encryptedToken = encryptSecret(token.accessToken)
  } catch {
    console.error("[aurinko callback] token encryption failed")
    return failed("save_failed")
  }

  const supabase = await createClient()
  const { data: current, error: readErr } = await supabase
    .from("shops")
    .select("settings, aurinko_account_id")
    .eq("id", shop.id)
    .eq("owner_id", owner.id)
    .maybeSingle()
  if (readErr || !current) {
    console.error("[aurinko callback] shop settings read failed")
    return failed("save_failed")
  }
  const before = current as { settings: Record<string, unknown> | null; aurinko_account_id: number | null }
  const settings = before.settings ?? {}
  // A different Google account has different calendars. The same one keeps what the owner picked.
  const keep = before.aurinko_account_id === account.id && pickedCalendars(settings)
  const next = keep ? settings : { ...settings, calendar: { ...((settings.calendar ?? {}) as Record<string, unknown>), google: { choose: true } } }

  const { data: saved, error: updateErr } = await supabase
    .from("shops")
    .update({
      aurinko_account_id: account.id,
      aurinko_account_email: account.email,
      aurinko_access_token_enc: encryptedToken,
      aurinko_token_expires_at: token.expiresAt,
      aurinko_subscription_id: subscriptionId,
      settings: withGoogleAccess(next, access),
    })
    .eq("id", shop.id)
    .eq("owner_id", owner.id)
    // Never overwrite a setting that changed while Google was open.
    .eq("settings", JSON.stringify(settings))
    .select("id")
    .maybeSingle()

  if (updateErr || saved?.id !== shop.id) {
    console.error("[aurinko callback] shop update failed")
    return failed("save_failed")
  }

  return finishOauth(settingsRedirect(access === "calendar" ? "calendar_ok" : "ok", nextPath))
}
