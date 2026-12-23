"use server"

import { tryDecryptSecret } from "@/lib/crypto"
import {
  JOBBER_READ_TIMEOUT_MS,
  probeJobberAccountRead,
  type JobberReadCheckResult,
  type JobberReadState,
} from "@/lib/jobber-read-check"
import { getOptionalShop, requireUser } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"

type JobberCredentialRow = {
  id: string
  jobber_account_id: string | null
  jobber_access_token_enc: string | null
  jobber_token_expires_at: string | null
}

const CREDENTIAL_COLUMNS =
  "id, jobber_account_id, jobber_access_token_enc, jobber_token_expires_at"

/**
 * Owner-initiated read check of the active shop's Jobber connection.
 *
 * Read-only end to end: selects the stored credentials for the caller's
 * owned active shop, makes one bounded `account { id }` read, then re-reads
 * the same row and requires the shop id, stored account id and access token
 * to be unchanged and the returned account id to match the stored one. It
 * never refreshes or saves tokens, writes to the database or provider, or
 * returns tokens, account ids or provider bodies.
 *
 * `expectedShopId` is the shop that rendered the card. If the active shop
 * differs, nothing is checked and `shop_changed` is returned.
 */
export async function checkJobberConnection(
  expectedShopId: string
): Promise<JobberReadCheckResult> {
  const owner = await requireUser()
  const checkedAt = new Date().toISOString()
  const result = (
    state: JobberReadState,
    shop: { id: string; name: string } | null
  ): JobberReadCheckResult => ({
    state,
    shopId: shop?.id ?? null,
    shopName: shop?.name ?? null,
    checkedAt,
  })

  const shop = await getOptionalShop()
  if (!shop) return result("no_shop", null)
  if (typeof expectedShopId !== "string" || !expectedShopId || expectedShopId !== shop.id) {
    return result("shop_changed", shop)
  }

  const supabase = await createClient()
  const readRow = async (): Promise<{ row: JobberCredentialRow | null; failed: boolean }> => {
    const { data, error } = await supabase
      .from("shops")
      .select(CREDENTIAL_COLUMNS)
      .eq("owner_id", owner.id)
      .eq("id", shop.id)
      .maybeSingle()
    if (error) return { row: null, failed: true }
    return { row: (data as JobberCredentialRow | null) ?? null, failed: false }
  }

  const before = await readRow()
  if (before.failed) {
    console.warn("[check-jobber] shop credential read failed")
    return result("check_failed", shop)
  }
  const row = before.row
  if (!row || row.id !== shop.id) return result("not_connected", shop)
  const storedAccountId = row.jobber_account_id?.trim() || null
  if (!row.jobber_access_token_enc || !storedAccountId) return result("not_connected", shop)

  // Do not refresh here: a check must not mint or persist credentials.
  // A missing or unreadable expiry is treated as expired (fail closed).
  const expiresAtMs = row.jobber_token_expires_at ? Date.parse(row.jobber_token_expires_at) : NaN
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now() + JOBBER_READ_TIMEOUT_MS) {
    return result("token_expired", shop)
  }

  const accessToken = tryDecryptSecret(row.jobber_access_token_enc)
  if (!accessToken) return result("not_connected", shop)

  const probe = await probeJobberAccountRead(accessToken)

  // Re-read after the provider call so a disconnect, reconnect to another
  // account, or token rotation during the read never reports success.
  const after = await readRow()
  let state: JobberReadState = probe.state
  if (after.failed) {
    state = "check_failed"
  } else if (
    !after.row ||
    after.row.id !== shop.id ||
    (after.row.jobber_account_id?.trim() || null) !== storedAccountId ||
    !after.row.jobber_access_token_enc ||
    tryDecryptSecret(after.row.jobber_access_token_enc) !== accessToken
  ) {
    state = "connection_changed"
  } else if (!after.row.jobber_token_expires_at ||
    !Number.isFinite(Date.parse(after.row.jobber_token_expires_at)) ||
    Date.parse(after.row.jobber_token_expires_at) <= Date.now()) {
    state = "token_expired"
  } else if (probe.state === "connected" && probe.accountId !== storedAccountId) {
    state = "account_mismatch"
  }

  if (state !== "connected") {
    // State and status only — never the token, account id or response body.
    console.warn(
      `[check-jobber] read check ${state}${probe.httpStatus ? ` (HTTP ${probe.httpStatus})` : ""}`
    )
  }
  return result(state, shop)
}
