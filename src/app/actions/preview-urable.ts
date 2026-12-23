"use server"

import { unstable_rethrow } from "next/navigation"

import { checkFeatureAccess, loadShopCreditFields } from "@/lib/credits"
import { FEATURES } from "@/lib/features"
import { enforceRateLimit } from "@/lib/rate-limit"
import { getOptionalShop, requireUser } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"
import {
  fetchUrableCustomerPreview,
  isValidUrableApiKey,
  URABLE_ERRORS,
  URABLE_PREVIEW_RATE_LIMIT,
  type UrablePreviewResult,
} from "@/lib/urable-preview"

/**
 * Owner-only, read-only Urable customer preview. Returns an internal CSV for
 * the existing structured_csv preview; writes nothing, stores nothing, logs
 * nothing. The API key lives only for the duration of this call and is sent
 * only to the hardcoded official Urable endpoint.
 *
 * Fails closed unless FEATURES.customerRecovery is on AND
 * GRADIA_URABLE_IMPORT_ENABLED === "true". Authority: signed-in user, the
 * session's active shop equals `expectedShopId`, an explicit owner_id = user
 * read of that shop, then the same plan/credit access check as
 * /api/recovery/import, then a soft per-shop rate limit.
 */
export async function previewUrableCustomers(expectedShopId: string, apiKey: string): Promise<UrablePreviewResult> {
  if (!FEATURES.customerRecovery || process.env.GRADIA_URABLE_IMPORT_ENABLED !== "true") {
    return { ok: false, error: URABLE_ERRORS.disabled }
  }

  try {
    const user = await requireUser()
    const shop = await getOptionalShop()
    if (!shop) return { ok: false, error: URABLE_ERRORS.ownerOnly }
    if (typeof expectedShopId !== "string" || expectedShopId === "" || expectedShopId !== shop.id) {
      return { ok: false, error: URABLE_ERRORS.shopChanged }
    }

    const supabase = await createClient()
    const { data: owned, error: ownedError } = await supabase
      .from("shops")
      .select("id")
      .eq("id", shop.id)
      .eq("owner_id", user.id)
      .maybeSingle()
    if (ownedError || (owned as { id: string } | null)?.id !== shop.id) {
      return { ok: false, error: URABLE_ERRORS.ownerOnly }
    }

    const creditFields = await loadShopCreditFields(supabase, shop.id)
    if (!creditFields) return { ok: false, error: URABLE_ERRORS.ownerOnly }
    const access = await checkFeatureAccess(supabase, creditFields)
    if (!access.ok) return { ok: false, error: access.reason }

    if (!isValidUrableApiKey(apiKey)) return { ok: false, error: URABLE_ERRORS.invalidKey }

    const limit = await enforceRateLimit(shop.id, "urable_preview", URABLE_PREVIEW_RATE_LIMIT)
    if (!limit.allowed) return { ok: false, error: URABLE_ERRORS.rateLimited }

    return await fetchUrableCustomerPreview(apiKey)
  } catch (err) {
    unstable_rethrow(err)
    // Deliberately no logging: the error could carry request details.
    return { ok: false, error: URABLE_ERRORS.generic }
  }
}
