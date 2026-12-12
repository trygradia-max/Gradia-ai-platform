"use server"
import { revalidatePath } from "next/cache"
import { z } from "zod"

import { configuredChannels } from "@/lib/channel-readiness"
import { encryptSecret, tryDecryptSecret } from "@/lib/crypto"
import { metaDetailsFailing, type MetaPageStamps } from "@/lib/data/channel-readiness"
import { listMetaPages, MetaGraphError, subscribeMetaLeads, unsubscribeMetaLeads } from "@/lib/meta-graph"
import { META_LEAD_ADS_PROVIDER } from "@/lib/meta-lead-ads"
import { retrieveMetaLeadDetails } from "@/lib/meta-lead-details"
import { clearMetaUserToken, readMetaUserToken } from "@/lib/meta-lead-session"
import { listShopsForCurrentUser, requireShop, requireUser } from "@/lib/shop"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * Owner-only Meta Lead Ads connection. `requireShop` resolves the shop the
 * signed-in user owns; every service-role statement is then scoped to it. No
 * token is ever returned to the browser.
 */
export type MetaLeadPage = { pageId: string; name: string; verified: boolean; failing: boolean; lastLeadAt: string | null }
export type MetaLeadAdsState = {
  configured: boolean
  /** null when the connection could not be read: never "not connected". */
  pages: MetaLeadPage[] | null
  /** Pages to choose from right after signing in with Meta; null when no choice is open. */
  choices: { pageId: string; name: string; canConnect: boolean }[] | null
  choicesFailed: boolean
}
type Result = { ok: boolean; message: string }
const pageId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const refresh = () => { for (const path of ["/settings", "/setup", "/dashboard", "/intake"]) revalidatePath(path) }

export async function getMetaLeadAdsState(): Promise<MetaLeadAdsState> {
  const shop = await requireShop()
  const configured = configuredChannels().meta
  const rows = await createServiceClient().from("meta_lead_page_bindings")
    .select("page_id, page_name, subscription_verified_at, last_details_at, last_details_error_at")
    .eq("shop_id", shop.id).order("created_at")
  const pages = rows.error ? null : (rows.data as (MetaPageStamps & { page_id: string; page_name: string | null })[]).map((row) => ({
    pageId: row.page_id, name: row.page_name ?? `Page ${row.page_id}`, verified: Boolean(row.subscription_verified_at),
    failing: metaDetailsFailing(row), lastLeadAt: row.last_details_at,
  }))
  const token = configured ? await readMetaUserToken(shop.id) : null
  if (!token) return { configured, pages, choices: null, choicesFailed: false }
  try {
    const found = await listMetaPages(token)
    return { configured, pages, choicesFailed: false, choices: found.map((p) => ({ pageId: p.id, name: p.name, canConnect: p.canAdvertise })) }
  } catch {
    return { configured, pages, choices: null, choicesFailed: true }
  }
}

export async function connectMetaLeadPage(input: unknown): Promise<Result> {
  const parsed = z.object({ pageId, confirmed: z.literal(true) }).strict().safeParse(input)
  if (!parsed.success) return { ok: false, message: "Choose a page and confirm it first." }
  const [shop, user] = [await requireShop(), await requireUser()]
  const userToken = configuredChannels().meta ? await readMetaUserToken(shop.id) : null
  if (!userToken) return { ok: false, message: "That sign-in expired. Connect with Facebook again." }
  const db = createServiceClient()
  const row = () => db.from("meta_lead_page_bindings")
  // Undo only what this attempt created. A failed reconnect keeps the old connection.
  let claimed: { id: string; token: string } | null = null
  const release = async () => {
    if (!claimed) return
    await unsubscribeMetaLeads(claimed).catch(() => undefined)
    await row().delete().eq("page_id", claimed.id).eq("shop_id", shop.id)
  }
  try {
    // Ask Meta again: the submitted id must be a page this person manages now.
    const page = (await listMetaPages(userToken)).find((p) => p.id === parsed.data.pageId)
    if (!page) return { ok: false, message: "That page isn't in your Facebook account. Connect with Facebook again." }
    if (!page.canAdvertise) return { ok: false, message: "You need permission to manage ads on that page. Ask a page admin to grant it." }
    const tokenEnc = encryptSecret(page.token)
    if (!tokenEnc) return { ok: false, message: "The page could not be saved. Nothing was connected." }

    // Claim the page before touching it on Meta. The primary key decides races.
    const existing = await row().select("shop_id").eq("page_id", page.id).maybeSingle()
    if (existing.error) return { ok: false, message: "The page could not be checked. Try again." }
    if (!existing.data) {
      const insert = await row().insert({ page_id: page.id, shop_id: shop.id, page_name: page.name, connected_by: user.id })
      if (insert.error) return { ok: false, message: "That page is already connected or could not be saved. Refresh and check." }
      claimed = page
    } else if (existing.data.shop_id !== shop.id) {
      return { ok: false, message: "That page is already connected to another Gradia workspace." }
    }

    if (!(await subscribeMetaLeads(page))) {
      await release()
      return { ok: false, message: "Facebook didn't confirm the page will send leads. No change was saved." }
    }
    const saved = await row().update({
      page_name: page.name, page_token_enc: tokenEnc, connected_by: user.id,
      subscription_verified_at: new Date().toISOString(), last_details_error_at: null,
    }).eq("page_id", page.id).eq("shop_id", shop.id).select("page_id")
    if (saved.error || saved.data?.length !== 1) {
      await release()
      return { ok: false, message: "The page could not be saved. Connect it again." }
    }
    await clearMetaUserToken()
    refresh()
    return { ok: true, message: `${page.name} is connected. Send a test lead to check it.` }
  } catch (err) {
    console.error("[meta-lead-ads] connect failed", err instanceof MetaGraphError ? err.kind : "unexpected")
    await release()
    return { ok: false, message: "Facebook couldn't complete the connection. No change was saved." }
  }
}

export async function cancelMetaLeadPick(): Promise<Result> {
  await requireShop()
  await clearMetaUserToken()
  revalidatePath("/settings")
  return { ok: true, message: "No page was connected." }
}

export async function disconnectMetaLeadPage(input: unknown): Promise<Result> {
  const parsed = z.object({ pageId }).strict().safeParse(input)
  if (!parsed.success) return { ok: false, message: "Choose a page to disconnect." }
  const shop = await requireShop()
  const db = createServiceClient()
  const found = await db.from("meta_lead_page_bindings").select("page_token_enc")
    .eq("page_id", parsed.data.pageId).eq("shop_id", shop.id).maybeSingle()
  if (found.error || !found.data) return { ok: false, message: "That page could not be found. Refresh and check." }
  const token = tryDecryptSecret(found.data.page_token_enc)
  let stopped = false
  if (token) {
    try { await unsubscribeMetaLeads({ id: parsed.data.pageId, token }); stopped = true } catch { /* reported below */ }
  }
  const removed = await db.from("meta_lead_page_bindings").delete()
    .eq("page_id", parsed.data.pageId).eq("shop_id", shop.id).select("page_id")
  if (removed.error || removed.data?.length !== 1) return { ok: false, message: "The page could not be disconnected. Try again." }
  refresh()
  return { ok: true, message: stopped
    ? "Page disconnected. Leads already received stay in Gradia."
    : "Page disconnected from Gradia. Facebook didn't confirm, so also remove Gradia in the page's Facebook settings." }
}

/** Owner retry for a lead whose contact details didn't arrive with the notification. */
export async function retryMetaLeadDetails(input: unknown): Promise<Result> {
  const parsed = z.object({ shopId: z.string().uuid(), workflowId: z.string().uuid() }).strict().safeParse(input)
  if (!parsed.success) return { ok: false, message: "Choose a lead first." }
  // The intake page can show any shop this person owns, not only the active one.
  await requireUser()
  const shop = (await listShopsForCurrentUser()).find((s) => s.id === parsed.data.shopId)
  if (!shop) return { ok: false, message: "That lead could not be read. Refresh and try again." }
  const db = createServiceClient()
  const found = await db.from("lead_intake_envelopes").select("payload, received_at")
    .eq("shop_id", shop.id).eq("workflow_id", parsed.data.workflowId).eq("provider", META_LEAD_ADS_PROVIDER)
    .order("received_at").limit(1).maybeSingle()
  const ids = z.object({ page_id: pageId, form_id: pageId, leadgen_id: pageId, created_time: z.string() }).safeParse(found.data?.payload)
  if (found.error || !ids.success) return { ok: false, message: "That lead could not be read. Refresh and try again." }
  const outcome = await retrieveMetaLeadDetails(db, {
    shopId: shop.id, pageId: ids.data.page_id, formId: ids.data.form_id, leadgenId: ids.data.leadgen_id,
    createdTime: ids.data.created_time, notifiedAt: found.data!.received_at,
  })
  refresh()
  switch (outcome) {
    case "recorded": return { ok: true, message: "Contact details added. Review them before creating a customer." }
    case "already_recorded": return { ok: true, message: "Contact details are already here. Refresh to see them." }
    case "not_connected": return { ok: false, message: "Reconnect the Facebook page in Settings first." }
    case "failed": return { ok: false, message: "Facebook didn't return the contact details. Try again, or reconnect the page." }
  }
}
