import { describe, expect, it } from "vitest"

import { seedForm, toDefinitionInput } from "@/lib/agent-os/builder/form"
import { agentDefinitionDraftSchema } from "@/lib/agent-os/definition-schema"
import { missedLeadDraftBody } from "@/lib/agent-os/playbooks/missed-lead-follow-up"
import { resolveGovernedPlaybook } from "@/lib/agent-os/playbooks/registry"
import { governedExecutorEnabled, GOVERNED_EXECUTOR_ENABLED } from "@/lib/agent-runtime"

const base = () => ({
  schemaVersion: 1 as const,
  key: "missed-lead-follow-up",
  revision: 1,
  lifecycle: "draft" as const,
  job: { roleLabel: "Missed lead follow-up", goal: "Prepare a safe follow-up for quiet leads.", expectedOutcomes: ["Each eligible lead gets one draft"], stopConditions: ["Customer asks to stop"] },
  knowledge: { sourceIds: [] as string[], includeShopKnowledge: false, includeCustomerMemory: false, maxResultsPerQuery: 4 },
  tools: [{ operation: "sms.followup" as const, maximumMode: "approval" as const }],
  schedule: { kind: "interval" as const, everyMinutes: 60 },
  limits: { maximumStepsPerRun: 5, maximumRuntimeSeconds: 60, maximumCreditsPerRun: 25, maximumRunsPerDay: 24, maximumConcurrentRuns: 1 as const },
  routing: { strategy: "cost_aware" as const, semanticCache: false },
})

const playbook = {
  id: "missed-lead-follow-up-v1" as const,
  params: { leadStatus: "new" as const, minimumLeadAgeDays: 2, noInboundWithinDays: 2, cooldownDays: 7, maximumDraftsPerRun: 10 },
}

describe("the first governed playbook boundary", () => {
  it("keeps all historical definitions valid and treats no playbook as non-runnable", async () => {
    expect(agentDefinitionDraftSchema.safeParse(base()).success).toBe(true)
    const db = { from: () => { throw new Error("unsupported definitions must not read") } }
    await expect(resolveGovernedPlaybook({ db: db as never, shopId: crypto.randomUUID(), agentId: crypto.randomUUID(), definitionSnapshot: base() }))
      .resolves.toEqual({ ok: false, code: "no_supported_playbook" })
  })

  it("requires the explicit SMS approval grant and an interval schedule", () => {
    expect(agentDefinitionDraftSchema.safeParse({ ...base(), job: { ...base().job, playbook } }).success).toBe(true)
    expect(agentDefinitionDraftSchema.safeParse({ ...base(), job: { ...base().job, playbook }, tools: [] }).success).toBe(false)
    expect(agentDefinitionDraftSchema.safeParse({ ...base(), job: { ...base().job, playbook }, schedule: { kind: "manual" } }).success).toBe(false)
  })

  it("round-trips the bounded params through the same builder/server schema", () => {
    const form = seedForm("missed-lead-follow-up")
    form.job = base().job
    form.playbook = { id: playbook.id, params: { leadStatus: "new", minimumLeadAgeDays: "2", noInboundWithinDays: "2", cooldownDays: "7", maximumDraftsPerRun: "10" } }
    form.tools = base().tools
    form.schedule = { kind: "interval", everyMinutes: "60" }
    const result = toDefinitionInput(form)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.definition.job.playbook).toEqual(playbook)
  })

  it("uses fixed, bounded copy with opt-out language and strips line breaks", () => {
    const body = missedLeadDraftBody("Shop\nInjected", "Avery <script>")
    expect(body).toContain("Hi Avery")
    expect(body).toContain("Reply STOP to opt out")
    expect(body).not.toContain("\n")
    expect(body.length).toBeLessThan(240)
  })

  it("does not enable broad execution and requires the exact server feature flag", () => {
    expect(GOVERNED_EXECUTOR_ENABLED).toBe(false)
    expect(governedExecutorEnabled({})).toBe(false)
    expect(governedExecutorEnabled({ GRADIA_GOVERNED_MISSED_LEAD_V1: "TRUE" })).toBe(false)
    expect(governedExecutorEnabled({ GRADIA_GOVERNED_MISSED_LEAD_V1: "true" })).toBe(true)
  })
})
