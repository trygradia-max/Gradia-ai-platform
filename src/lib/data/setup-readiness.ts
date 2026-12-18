import "server-only"

import { unstable_rethrow } from "next/navigation"

import { getChannelReadiness } from "@/app/actions/channel-readiness"
import { getBaselineStartingPoint } from "@/app/actions/onboarding-baseline"
import { integrationAvailability } from "@/lib/data/connections"
import { loadIntakeSourceEvidence } from "@/lib/data/intake-sources"
import { buildSetupReadiness, type SetupReadiness, type SetupShop } from "@/lib/setup-readiness"
import { requireShop, requireUser } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"
import { verifiedPhoneFromAuthUser, type AuthPhoneEvidence } from "@/lib/voice-test-call"

const SHOP_COLUMNS = [
  "name", "location", "timezone", "settings", "voice_config", "plan", "voice_addon", "voice_live", "vapi_stale",
  "voice_test_called_at", "vapi_assistant_id", "vapi_phone_number_id", "twilio_phone_number", "gradia_number_e164",
  // Presence only. Never decrypted, never returned to the page.
  "aurinko_access_token_enc", "aurinko_account_id",
].join(", ")

/** The same destination rule the test-call guard applies: proven, and not the shop's own number. */
function phoneConfirmed(user: AuthPhoneEvidence, shop: SetupShop): boolean {
  const phone = verifiedPhoneFromAuthUser(user)
  return phone !== null && phone !== shop.gradia_number_e164
}

/**
 * Setup readiness for the signed-in owner's active shop. Reads only: no provider
 * call, no write. Null means the shop itself could not be read, which the page
 * shows as unavailable and never as "nothing set up".
 */
export async function loadSetupReadiness(): Promise<SetupReadiness | null> {
  const user = await requireUser()
  const shop = await requireShop()
  const db = await createClient()
  const [shopRes, servicesRes, readiness, startingPoint, intake] = await Promise.all([
    db.from("shops").select(SHOP_COLUMNS).eq("id", shop.id).maybeSingle(),
    db.from("services").select("id", { count: "exact", head: true }).eq("shop_id", shop.id).eq("active", true),
    getChannelReadiness().catch((err: unknown) => {
      unstable_rethrow(err)
      console.error("[data/setup-readiness] readiness failed:", err)
      return null
    }),
    getBaselineStartingPoint().catch((err: unknown) => {
      unstable_rethrow(err)
      return { status: "unavailable" } as const
    }),
    loadIntakeSourceEvidence(shop.id),
  ])
  if (shopRes.error || !shopRes.data) {
    console.error("[data/setup-readiness] shop read failed:", shopRes.error)
    return null
  }
  if (servicesRes.error) console.error("[data/setup-readiness] services read failed:", servicesRes.error)
  return buildSetupReadiness({
    shop: shopRes.data as unknown as SetupShop,
    activeServices: servicesRes.error ? null : servicesRes.count,
    startingPoint,
    channels: readiness?.ok ? readiness.channels : null,
    available: integrationAvailability(),
    intake,
    ownerPhoneConfirmed: phoneConfirmed(user, shopRes.data as unknown as SetupShop),
  })
}
