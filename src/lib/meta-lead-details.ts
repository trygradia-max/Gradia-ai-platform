import type { SupabaseClient } from "@supabase/supabase-js"

import { tryDecryptSecret } from "@/lib/crypto"
import { recordLeadIntake, type LeadIntakeInput } from "@/lib/lead-intake"
import { fetchMetaLead, MetaGraphError, type MetaLead } from "@/lib/meta-graph"
import { META_LEAD_ADS_PROVIDER } from "@/lib/meta-lead-ads"

/**
 * Contact details for a lead notification that is already on file. The
 * notification is stored first and never depends on this step, so a Meta outage
 * or a revoked token leaves a visible lead to retry, not a lost one.
 *
 * Details are a second piece of evidence on the same workflow. They are what a
 * stranger typed into a form: not identity, not consent, not instructions.
 */
export type MetaLeadDetailsOutcome = "recorded" | "already_recorded" | "not_connected" | "failed"

type Payload = LeadIntakeInput["payload"]
// NUL and a split surrogate pair are the two things Postgres JSON refuses.
const clip = (text: string, max: number) =>
  text.replace(/\u0000/g, "").trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trim()

export function mapMetaLeadFields(fields: MetaLead["fields"]): Payload {
  const known = new Map<string, string>()
  const extra: string[] = []
  for (const field of fields) {
    const name = field.name.trim().toLowerCase()
    const value = field.values.map((v) => v.trim()).filter(Boolean).join(", ")
    if (!name || !value) continue
    if (["full_name", "first_name", "last_name", "phone_number", "email"].includes(name) && !known.has(name)) known.set(name, value)
    else extra.push(`${clip(field.name, 200)}: ${value}`)
  }
  const name = clip(known.get("full_name") ?? [known.get("first_name"), known.get("last_name")].filter(Boolean).join(" "), 200)
  const phone = clip(known.get("phone_number") ?? "", 200)
  const email = clip(known.get("email") ?? "", 200)
  const message = clip(extra.join("\n"), 4000)
  return {
    ...(name ? { display_name: name } : {}),
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
    ...(message ? { message } : {}),
  }
}

export async function retrieveMetaLeadDetails(
  db: SupabaseClient,
  lead: { shopId: string; pageId: string; formId: string; leadgenId: string; createdTime: string; notifiedAt: string },
): Promise<MetaLeadDetailsOutcome> {
  const eventId = `${lead.leadgenId}:details`
  const existing = await db.from("lead_intake_envelopes").select("id")
    .eq("shop_id", lead.shopId).eq("provider", META_LEAD_ADS_PROVIDER).eq("provider_event_id", eventId).maybeSingle()
  if (existing.error) return "failed"
  if (existing.data) return "already_recorded"

  const binding = await db.from("meta_lead_page_bindings").select("page_token_enc")
    .eq("page_id", lead.pageId).eq("shop_id", lead.shopId).maybeSingle()
  if (binding.error) return "failed"
  const token = tryDecryptSecret((binding.data as { page_token_enc?: string | null } | null)?.page_token_enc)
  if (!token) return "not_connected"

  const mark = (column: "last_details_at" | "last_details_error_at") =>
    db.from("meta_lead_page_bindings").update({ [column]: new Date().toISOString() })
      .eq("page_id", lead.pageId).eq("shop_id", lead.shopId)
  try {
    const found = await fetchMetaLead(lead.leadgenId, token)
    // Only the lead that was asked for, from the form that was announced.
    if (found.id !== lead.leadgenId || (found.formId && found.formId !== lead.formId)) throw new MetaGraphError("malformed")
    const details = mapMetaLeadFields(found.fields)
    if (Object.keys(details).length === 0) throw new MetaGraphError("malformed")
    await recordLeadIntake(db, {
      shopId: lead.shopId, channel: "meta", provider: META_LEAD_ADS_PROVIDER, providerEventId: eventId,
      // Strictly newer than the notification, so review shows the details.
      receivedAt: new Date(Math.max(Date.now(), Date.parse(lead.notifiedAt) + 1)).toISOString(),
      evidenceRef: null, threadKey: lead.leadgenId,
      payload: {
        page_id: lead.pageId, form_id: lead.formId, leadgen_id: lead.leadgenId, created_time: lead.createdTime, ...details,
      },
    })
    await mark("last_details_at")
    return "recorded"
  } catch (err) {
    console.error("[meta-lead-details] not retrieved", err instanceof MetaGraphError ? err.kind : "store_failed")
    await mark("last_details_error_at")
    return "failed"
  }
}
