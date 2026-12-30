"use server"

import { revalidatePath } from "next/cache"
import type { ShopRow } from "@/lib/types/database"
import { needsPackage } from "@/lib/package-copy"
import { packageFor, packageHas } from "@/lib/packages"
import { configuredAppOrigin } from "@/lib/app-origin"
import { managerNotificationConfig, sendManagerNotification } from "@/lib/notification-email-provider"
import { checkRateLimit } from "@/lib/rate-limit"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import {
  APPROVAL_GRANTS,
  canTeamCommand,
  teamCommandSchema,
  type TeamWorkspace,
} from "@/lib/team-permissions"

export type TeamResult = { ok: boolean; message: string; token?: string; emailed?: boolean }

/**
 * Emails the join link to the address the owner just typed, through Gradia's own sender and never the
 * shop's mailbox. False when that sender isn't set up or didn't confirm: the owner has the link either way.
 */
async function emailInvitation(shopId: string, shopName: string, invite: { id: string; token: string; email: string; name: string }): Promise<boolean> {
  const config = managerNotificationConfig()
  const base = configuredAppOrigin()
  if (!config || !base) return false
  try {
    if (!(await checkRateLimit(shopId, "team_invite_email")).allowed) return false
    const line = (value: string) => value.replace(/[\r\n\t]+/g, " ").trim().slice(0, 80)
    const mail = STRINGS.pages.inviteEmail
    const { state } = await sendManagerNotification({
      id: invite.id,
      sender_email: config.from,
      recipient_email: invite.email,
      subject: mail.subject(line(shopName)),
      // After the # nothing reaches a server log; the join page reads it in the browser.
      body: mail.body(line(shopName), line(invite.name), `${base}/join#${invite.token}`),
    })
    return state === "accepted"
  } catch {
    return false
  }
}

/** Session client only: no service-role bypass, caller-supplied actor or provider. */
export async function runTeamCommand(input: unknown): Promise<TeamResult> {
  const parsed = teamCommandSchema.safeParse(input)
  if (!parsed.success)
    return {
      ok: false,
      message: "Check the required fields and permitted role settings.",
    }
  const db = await createClient()
  const {
    data: { user },
    error: authError,
  } = await db.auth.getUser()
  if (authError || !user)
    return { ok: false, message: "Sign in again before changing shop data." }
  const c = parsed.data
  let shopName = ""
  if (c.operation !== "accept") {
    const { data, error } = await db.rpc("team_workspaces")
    const workspace = (
      Array.isArray(data) ? (data as TeamWorkspace[]) : []
    ).find((w) => w.id === c.shopId)
    if (error || !workspace || !canTeamCommand(workspace, c))
      return {
        ok: false,
        message: "Your current membership does not permit this action.",
      }
    shopName = workspace.name
    if ((c.operation === "invite" || c.operation === "member") && c.capabilities.some((x) => APPROVAL_GRANTS.includes(x))) {
      const { data: shop } = await db.from("shops").select("plan, tier").eq("id", c.shopId).maybeSingle()
      if (!shop || !packageHas(shop as Pick<ShopRow, "plan" | "tier">, "manager_approvals")) return { ok: false, message: STRINGS.packages.managerApprovals(needsPackage("manager_approvals")) }
    }
  }
  // Say it before the invitation goes out, not to the person opening it. The database still decides on joining.
  if (c.operation === "invite") {
    const [{ data: shop }, { count }] = await Promise.all([
      db.from("shops").select("tier").eq("id", c.shopId).maybeSingle(),
      db.from("shop_memberships").select("id", { count: "exact", head: true }).eq("shop_id", c.shopId).eq("active", true),
    ])
    if (shop && (count ?? 0) >= packageFor(shop as Pick<ShopRow, "tier">).seats) return { ok: false, message: STRINGS.packages.seatLimit }
  }
  // Database RPCs lock the shop, recheck permissions and commit audit atomically.
  const result =
    c.operation === "accept"
      ? await db.rpc("team_accept_invite", { p_token: c.token })
      : c.operation === "invite"
        ? await db.rpc("team_invite", {
            p_shop: c.shopId,
            p_email: c.email,
            p_name: c.name,
            p_role: c.role,
            p_capabilities: c.capabilities,
          })
        : c.operation === "member"
          ? await db.rpc("team_set_member", {
              p_shop: c.shopId,
              p_member: c.memberId,
              p_role: c.role,
              p_active: c.active,
              p_capabilities: c.capabilities,
            })
          : c.operation === "cancel"
            ? await db.rpc("team_cancel_invite", {
                p_shop: c.shopId,
                p_invitation: c.invitationId,
              })
            : c.operation === "assign"
              ? await db.rpc("team_assign", {
                  p_shop: c.shopId,
                  p_member: c.memberId,
                  p_customer: c.customerId,
                  p_appointment: c.appointmentId,
                  p_remove: c.remove,
                })
              : c.operation === "note"
                ? await db.rpc("team_add_note", {
                    p_shop: c.shopId,
                    p_customer: c.customerId,
                    p_content: c.content,
                  })
                : await db.rpc("team_job_progress", {
                    p_shop: c.shopId,
                    p_appointment: c.appointmentId,
                    p_expected: c.expected,
                    p_status: c.status,
                  })
  if (result.error)
    return {
      ok: false,
      message: result.error.details === "seat_limit" ? STRINGS.packages.seatLimit :
        "No changes saved. Access, invitation or record state may have changed. Refresh and check with the owner.",
    }
  revalidatePath("/team")
  revalidatePath("/customers")
  revalidatePath("/calendar")
  const invite = c.operation === "invite" ? (result.data as { id: string; token: string }) : null
  const emailed = invite && c.operation === "invite" ? await emailInvitation(c.shopId, shopName, { ...invite, email: c.email, name: c.name }) : false
  return {
    ok: true,
    message:
      c.operation === "invite"
        ? STRINGS.pages.team.ready(c.name)
        : "Saved.",
    ...(invite ? { token: invite.token, emailed } : {}),
  }
}
