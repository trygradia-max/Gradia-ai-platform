"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import { loadMissingBasics } from "@/lib/data/playbook"
import { requireShop, requireUser } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"

const T = STRINGS.runs

/** Start or pause Gradia. The database allows only the owner, only where it is released, and records who did it. */
export async function setRunMode(input: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireUser()
  const mode = z.enum(["run", "paused"]).safeParse(input)
  if (!mode.success) return { ok: false, error: T.failed }
  const shop = await requireShop()
  // The database checks the basics too. This also catches a connected account whose calendars nobody has picked yet.
  if (mode.data === "run" && (await loadMissingBasics(shop.id))?.length) return { ok: false, error: T.needsPlaybook }
  const db = await createClient()
  const { error } = await db.rpc("set_run_mode", { p_shop: shop.id, p_mode: mode.data })
  if (error) return { ok: false, error: error.details === "playbook" ? T.needsPlaybook : error.code === "42501" ? T.ownerOnly : T.failed }
  for (const path of ["/dashboard", "/settings", "/approvals", "/agents"]) revalidatePath(path)
  return { ok: true }
}
