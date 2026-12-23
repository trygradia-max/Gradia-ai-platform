import type { SupabaseClient } from "@supabase/supabase-js"

import { resolveFreeformAudience } from "@/lib/agent-audience"
import type { AgentDefinitionDraft } from "@/lib/agent-os/definition-schema"
import type { Playbook } from "@/lib/agent-os/run-executor"
import type { ShopRow } from "@/lib/types/database"

type Definition = AgentDefinitionDraft & {
  job: AgentDefinitionDraft["job"] & { playbook: Extract<NonNullable<AgentDefinitionDraft["job"]["playbook"]>, { id: "missed-lead-follow-up-v1" }> }
}

const openStatuses = ["pending", "edit_requested", "approved"] as const

function firstName(value: string | null): string {
  const name = value?.trim().split(/\s+/)[0]?.replace(/[^\p{L}\p{N}'-]/gu, "")
  return name?.slice(0, 40) || "there"
}

export function missedLeadDraftBody(shop: string, customer: string | null): string {
  const safeShop = shop.replace(/[\r\n]+/g, " ").trim().slice(0, 60) || "the shop"
  return `Hi ${firstName(customer)}, this is ${safeShop}. Just following up on your request. Would you like help with the next step? Reply STOP to opt out.`
}

/** Trusted reads plus deterministic approval drafts. No model or messaging provider is called. */
export function missedLeadFollowUpPlaybook(input: {
  db: SupabaseClient
  shop: ShopRow
  agentId: string
  ownerId: string
  definition: Definition
}): Playbook {
  const { db, shop, agentId, ownerId, definition } = input
  const params = definition.job.playbook.params
  return {
    steps: [{
      key: "stage-missed-lead-drafts-v1",
      kind: "effect",
      run: async (scope) => {
        const audience = await resolveFreeformAudience(db, shop, {
          entity: "leads",
          channel: "sms",
          filters: { lead_status: params.leadStatus, min_age_days: params.minimumLeadAgeDays, no_inbound_within_days: params.noInboundWithinDays },
          message_intent: "Approval-only missed-lead follow-up",
          max_recipients: params.maximumDraftsPerRun,
          cooldown_days: params.cooldownDays,
        }, { offersOnly: false })
        if (audience.blocked) return { kind: "fail", code: "audience_blocked", reason: audience.blocked }

        let staged = 0
        let alreadyOpen = 0
        for (const target of audience.targets) {
          if (!target.leadId || !target.phone) continue
          const existing = await db.from("pending_actions").select("id")
            .eq("shop_id", shop.id).eq("action_type", "send_sms").in("status", [...openStatuses])
            .contains("payload", { custom_agent_id: agentId, lead_id: target.leadId, playbook_id: definition.job.playbook.id }).limit(1)
          if (existing.error) return { kind: "fail", code: "approval_lookup_failed", reason: "Gradia could not verify the approval queue." }
          if ((existing.data?.length ?? 0) > 0) { alreadyOpen += 1; continue }

          const payload = {
            category: "marketing", to_phone: target.phone, body: missedLeadDraftBody(shop.name, target.name),
            customer_name: target.name, customer_id: target.customerId,
            reason: "Gradia Agent · missed-lead follow-up", source: "governed_agent",
            custom_agent_id: agentId, lead_id: target.leadId, playbook_id: definition.job.playbook.id,
            definition_revision: definition.revision,
          }
          const command = await scope.command({
            commandKey: `stage:${target.leadId}`, operation: "sms.followup", intent: "stage", payload,
            credits: 1, approvalRequired: false,
            dedupeKey: `${definition.job.playbook.id}:${agentId}:${target.leadId}:r${definition.revision}`,
            safetyVerified: true,
          }, async (ctx) => {
            const inserted = await db.from("pending_actions").insert({
              id: ctx.commandId, shop_id: shop.id, action_type: "send_sms", payload, requested_by: ownerId,
            }).select("id").single()
            if (inserted.error || !inserted.data) return { kind: "unknown", providerStatus: "approval_insert_unconfirmed" }
            return { kind: "accepted", providerRef: `pending_action:${inserted.data.id}`, providerStatus: "staged", pendingActionId: inserted.data.id }
          })
          if (command.outcome === "done") staged += 1
          else if (command.outcome === "blocked") return { kind: "fail", code: "command_blocked", reason: command.reasons.join(", ") }
          else return { kind: "halt" }
        }
        return { kind: "done", evidence: { ...audience.stats, staged, already_open: alreadyOpen } }
      },
    }],
  }
}
