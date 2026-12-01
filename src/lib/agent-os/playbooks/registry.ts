import type { SupabaseClient } from "@supabase/supabase-js"

import { agentDefinitionDraftSchema, type AgentDefinitionDraft } from "@/lib/agent-os/definition-schema"
import { missedLeadFollowUpPlaybook } from "@/lib/agent-os/playbooks/missed-lead-follow-up"
import type { Playbook } from "@/lib/agent-os/run-executor"
import type { ShopRow } from "@/lib/types/database"

export type PlaybookResolution =
  | { ok: true; definition: AgentDefinitionDraft; playbook: Playbook }
  | { ok: false; code: "invalid_definition" | "no_supported_playbook" | "shop_unavailable" }

/** Compile only an explicit, finite playbook id from the immutable run snapshot. */
export async function resolveGovernedPlaybook(input: { db: SupabaseClient; shopId: string; agentId: string; definitionSnapshot: unknown }): Promise<PlaybookResolution> {
  const parsed = agentDefinitionDraftSchema.safeParse(input.definitionSnapshot)
  if (!parsed.success) return { ok: false, code: "invalid_definition" }
  if (parsed.data.job.playbook?.id !== "missed-lead-follow-up-v1") return { ok: false, code: "no_supported_playbook" }
  const row = await input.db.from("shops").select("*").eq("id", input.shopId).maybeSingle()
  if (row.error || !row.data?.owner_id) return { ok: false, code: "shop_unavailable" }
  const definition = parsed.data as AgentDefinitionDraft & { job: AgentDefinitionDraft["job"] & { playbook: Extract<NonNullable<AgentDefinitionDraft["job"]["playbook"]>, { id: "missed-lead-follow-up-v1" }> } }
  return {
    ok: true,
    definition,
    playbook: missedLeadFollowUpPlaybook({ db: input.db, shop: row.data as ShopRow, agentId: input.agentId, ownerId: row.data.owner_id as string, definition }),
  }
}
