import type { SupabaseClient } from "@supabase/supabase-js"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { agentDefinitionDraftSchema } from "@/lib/agent-os/definition-schema"
import { missedLeadFollowUpPlaybook } from "@/lib/agent-os/playbooks/missed-lead-follow-up"
import { runPlaybook } from "@/lib/agent-os/run-executor"
import type { ShopRow } from "@/lib/types/database"
import { INTEGRATION_WITH_SESSION } from "./_db"
import { createGovernedFixture, resilientService } from "./_governed-run-fixture"

describe.skipIf(!INTEGRATION_WITH_SESSION)("governed missed-lead playbook [integration]", { timeout: 180_000 }, () => {
  let db: SupabaseClient
  let fx: ReturnType<typeof createGovernedFixture>
  const prior = { sid: process.env.TWILIO_ACCOUNT_SID, token: process.env.TWILIO_AUTH_TOKEN }

  beforeAll(() => {
    process.env.TWILIO_ACCOUNT_SID = "AC_test_only"
    process.env.TWILIO_AUTH_TOKEN = "test_only"
    db = resilientService()
    fx = createGovernedFixture(db)
  })

  afterAll(async () => {
    await fx.done()
    if (prior.sid === undefined) delete process.env.TWILIO_ACCOUNT_SID; else process.env.TWILIO_ACCOUNT_SID = prior.sid
    if (prior.token === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = prior.token
  })

  it("stages one deterministic approval, records it on the durable run, and never duplicates the same window", async () => {
    const world = await fx.world()
    const ready = await db.from("shops").update({
      twilio_phone_number: "+15555550123", gradia_number_e164: "+15555550123",
      a2p_status: "approved", a2p_verified_at: new Date().toISOString(),
    }).eq("id", world.shop.shopId)
    expect(ready.error).toBeNull()

    const playbookConfig = {
      id: "missed-lead-follow-up-v1" as const,
      params: { leadStatus: "new" as const, minimumLeadAgeDays: 2, noInboundWithinDays: 2, cooldownDays: 7, maximumDraftsPerRun: 10 },
    }
    const governed = await fx.governed(world, {
      job: { ...fx.definition().job, playbook: playbookConfig },
      tools: [{ operation: "sms.followup", maximumMode: "approval" }],
      schedule: { kind: "interval", everyMinutes: 60 },
    })
    const lead = await db.from("leads").insert({
      shop_id: world.shop.shopId, customer_name: "Avery Example", phone: "+15555550199", status: "new",
      created_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    }).select("id").single()
    expect(lead.error).toBeNull()

    const windowKey = `missed-lead-window-${Date.now()}`
    const claimed = await fx.claimWindow(governed.agent, windowKey)
    expect(claimed.outcome).toBe("claimed")
    const raw = claimed as typeof claimed & { definition_snapshot: unknown; policy_revision: number | null }
    const parsed = agentDefinitionDraftSchema.safeParse(raw.definition_snapshot)
    expect(parsed.success).toBe(true)
    if (!parsed.success || parsed.data.job.playbook?.id !== "missed-lead-follow-up-v1") throw new Error("bound playbook missing")
    const shop = await db.from("shops").select("*").eq("id", world.shop.shopId).single()
    expect(shop.error).toBeNull()
    const checks = Object.fromEntries(["policy", "consent", "readiness", "approval", "budget", "grants"].map((name) => [name, async () => ({ name, status: name === "consent" || name === "approval" ? "not_applicable" : "pass" })])) as never
    const result = await runPlaybook({ db, checks }, {
      lease: claimed.lease, shopId: world.shop.shopId, agentId: governed.agent,
      definitionSnapshot: parsed.data, policyRevision: raw.policy_revision,
    }, missedLeadFollowUpPlaybook({
      db, shop: shop.data as ShopRow, agentId: governed.agent, ownerId: world.shop.ownerId,
      definition: parsed.data as typeof parsed.data & { job: typeof parsed.data.job & { playbook: typeof playbookConfig } },
    }))
    expect(result).toEqual({ state: "succeeded" })
    const pending = await db.from("pending_actions").select("id,status,payload").eq("shop_id", world.shop.shopId).eq("action_type", "send_sms")
      .contains("payload", { playbook_id: "missed-lead-follow-up-v1", lead_id: lead.data!.id })
    expect(pending.error).toBeNull()
    expect(pending.data).toHaveLength(1)
    expect(pending.data![0]).toMatchObject({ status: "pending", payload: { body: expect.stringContaining("Reply STOP to opt out"), source: "governed_agent" } })
    expect(await fx.runRow(claimed.lease.runId)).toMatchObject({ state: "succeeded", fired: true, pending_action_ids: [pending.data![0].id] })

    const duplicate = await fx.claimWindow(governed.agent, windowKey)
    expect(duplicate.outcome).toBe("terminal_duplicate")
    const stillOne = await db.from("pending_actions").select("id", { count: "exact", head: true }).eq("shop_id", world.shop.shopId)
      .contains("payload", { playbook_id: "missed-lead-follow-up-v1", lead_id: lead.data!.id })
    expect(stillOne.count).toBe(1)
  })
})
