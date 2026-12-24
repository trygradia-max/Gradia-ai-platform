import type { SupabaseClient } from "@supabase/supabase-js"

type Settings = Record<string, unknown>

/**
 * Change part of a shop's saved settings without losing what someone else just saved. The write only lands on the
 * exact settings that were read, and tries again on the newer ones if they moved.
 */
export async function updateShopSettings(db: SupabaseClient, shopId: string, change: (settings: Settings) => Settings): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data, error } = await db.from("shops").select("settings").eq("id", shopId).maybeSingle()
    if (error || !data) return false
    const current = ((data as { settings: Settings | null }).settings ?? {}) as Settings
    const { data: saved, error: failed } = await db.from("shops").update({ settings: change(current) }).eq("id", shopId).eq("settings", JSON.stringify(current)).select("id")
    if (failed) return false
    if ((saved as unknown[] | null)?.length) return true
  }
  return false
}

/** Change one named group inside the settings, keeping the rest of it. */
export const inGroup = (group: "calendar" | "playbook", patch: Settings) => (settings: Settings): Settings => ({
  ...settings,
  [group]: { ...((settings[group] ?? {}) as Settings), ...patch },
})
