import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod"

import { publicFormOriginSchema } from "@/lib/public-form-intake"

/** A lead page is a normal inquiry form whose website is Gradia itself. */
export function leadPageForm<T extends { allowed_origin: string }>(forms: readonly T[], appOrigin: string): T | undefined {
  return forms.find((f) => f.allowed_origin === appOrigin)
}
export const leadPageAvailable = (appOrigin: string): boolean => publicFormOriginSchema.safeParse(appOrigin).success
export const leadPageUrl = (appOrigin: string, formId: string): string => `${appOrigin}/l/${formId}`

const pageSchema = z.object({ shop_name: z.string().min(1), services: z.array(z.string()) })
export type LeadPage = { shopName: string; services: string[] }

/** The shop's name and menu names, only while the owner has this page on. */
export async function loadLeadPage(db: SupabaseClient, formId: string, appOrigin: string): Promise<LeadPage | null> {
  if (!z.string().uuid().safeParse(formId).success || !leadPageAvailable(appOrigin)) return null
  const { data, error } = await db.rpc("public_lead_page", { p_form: formId, p_origin: appOrigin })
  const page = error ? null : pageSchema.safeParse(data)
  return page?.success ? { shopName: page.data.shop_name, services: page.data.services } : null
}
