"use server"

import { revalidatePath } from "next/cache"

import { markVoiceStale } from "@/lib/voice-provider"
import { requireShop } from "@/lib/shop"
import { inGroup, updateShopSettings } from "@/lib/shop-settings"
import { createClient } from "@/lib/supabase/server"
import {
  parseTimeMinutes,
  WEEKDAYS,
  type WorkingHours,
} from "@/lib/working-hours"

export type SaveHoursResult = { ok: true } | { ok: false; error: string }

/** Persist per-day working hours into shops.settings.calendar (jsonb —
 *  no migration). Marks voice stale: the phone agent speaks these hours. */
export async function saveWorkingHours(
  input: WorkingHours
): Promise<SaveHoursResult> {
  for (const day of WEEKDAYS) {
    const h = input[day]
    if (h === null) continue
    if (!h || parseTimeMinutes(h.open) == null || parseTimeMinutes(h.close) == null) {
      return { ok: false, error: "Times need to look like 09:00." }
    }
    if (parseTimeMinutes(h.close)! <= parseTimeMinutes(h.open)!) {
      return { ok: false, error: "Closing time has to come after opening." }
    }
  }

  const shop = await requireShop()
  const supabase = await createClient()
  // The owner set these themselves, so they are confirmed too.
  const saved = await updateShopSettings(supabase, shop.id, (s) =>
    inGroup("playbook", { hours_confirmed_at: new Date().toISOString() })(inGroup("calendar", { working_hours: input })(s)))
  if (!saved) return { ok: false, error: "Couldn't save your hours. Try again." }

  await markVoiceStale(supabase, shop.id) // the agent's hours line changed
  revalidatePath("/settings")
  revalidatePath("/calendar")
  revalidatePath("/onboarding") // B-16: the wizard's hours step saves here too
  return { ok: true }
}
