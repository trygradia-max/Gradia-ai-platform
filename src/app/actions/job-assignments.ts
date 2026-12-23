"use server"

import { z } from "zod"

import type { AssignPerson } from "@/components/gradia/assign-chips"
import { requireShop, requireUser } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"

/** Who can work on this job and who already does. Read on the signed-in session; null when unreadable. */
export async function getJobTeam(jobId: string): Promise<{ shopId: string; people: AssignPerson[] } | null> {
  await requireUser()
  const shop = await requireShop()
  if (!z.string().uuid().safeParse(jobId).success) return null
  const db = await createClient()
  const [members, assigned] = await Promise.all([
    db.from("shop_memberships").select("id, display_name, role").eq("shop_id", shop.id).eq("active", true).order("created_at"),
    db.from("shop_assignments").select("member_id").eq("shop_id", shop.id).eq("appointment_id", jobId),
  ])
  if (members.error || assigned.error) return null
  const on = new Set(((assigned.data as { member_id: string }[] | null) ?? []).map((a) => a.member_id))
  return {
    shopId: shop.id,
    people: ((members.data as { id: string; display_name: string | null; role: string }[] | null) ?? []).map((m) => ({
      id: m.id,
      name: m.display_name?.trim() || (m.role === "owner" ? "Owner" : "Teammate"),
      assigned: on.has(m.id),
    })),
  }
}
