"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import { getOptionalShop, requireUser } from "@/lib/shop"
import {
  confirmationMarker,
  isAcceptedTimeZone,
  readShopTimeZone,
  TIME_ZONE_CONFIRMED_KEY,
} from "@/lib/shop-time-zone"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"

const T = STRINGS.timeZone.errors

const inputSchema = z
  .object({
    timezone: z.string().trim().max(64),
    /** The zone the owner was looking at. A different stored zone means another tab changed it. */
    expected: z.string().max(64).nullable(),
  })
  .strict()

export type SaveShopTimeZoneResult =
  | { ok: true; timezone: string; unchanged: boolean }
  | { ok: false; error: string }

type Row = { timezone: string | null; settings: Record<string, unknown> | null }

/**
 * Owner-only: sets shops.timezone for the signed-in owner's active shop and
 * records that this exact zone was confirmed. The shop comes from the session
 * (owner_id = auth user), never from input; RLS shops_update_own enforces the
 * same. Only `timezone` and the settings marker are written: no appointment,
 * hours or quiet-hours value changes, so every stored instant stays put.
 * Replays and double submits of the same zone write nothing.
 */
export async function saveShopTimeZone(input: unknown): Promise<SaveShopTimeZoneResult> {
  const parsed = inputSchema.safeParse(input)
  if (!parsed.success || !isAcceptedTimeZone(parsed.data.timezone)) return { ok: false, error: T.invalid }
  const { timezone, expected } = parsed.data

  await requireUser()
  const shop = await getOptionalShop()
  if (!shop) return { ok: false, error: T.ownerOnly }
  const supabase = await createClient()

  const read = async (): Promise<Row | null> => {
    const { data, error } = await supabase.from("shops").select("timezone, settings").eq("id", shop.id).maybeSingle()
    return error ? null : ((data as Row | null) ?? null)
  }

  const current = await read()
  if (!current) return { ok: false, error: T.unreadable }
  const state = readShopTimeZone(current)
  if (current.timezone === timezone && state.confirmed) return { ok: true, timezone, unchanged: true }
  if (expected !== null && current.timezone !== expected && current.timezone !== timezone) {
    return { ok: false, error: T.stale }
  }

  const settings = {
    ...(current.settings ?? {}),
    [TIME_ZONE_CONFIRMED_KEY]: confirmationMarker(timezone, new Date()),
  }
  let update = supabase
    .from("shops")
    .update({ timezone, settings })
    .eq("id", shop.id)
    .eq("settings", JSON.stringify(current.settings ?? {}))
  update = current.timezone === null ? update.is("timezone", null) : update.eq("timezone", current.timezone)
  const { data: saved, error } = await update.select("id")
  if (error) return { ok: false, error: T.notSaved }

  if (!saved?.length) {
    // Lost a race. Fine if the winner saved this same zone (a double submit).
    const after = await read()
    if (after && after.timezone === timezone && readShopTimeZone(after).confirmed) {
      return { ok: true, timezone, unchanged: true }
    }
    return { ok: false, error: T.stale }
  }

  revalidatePath("/", "layout")
  return { ok: true, timezone, unchanged: false }
}
