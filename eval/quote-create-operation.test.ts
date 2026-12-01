import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { OPERATION_LABELS } from "@/lib/agent-os/builder/labels"
import { ACTIONS } from "@/lib/control-center/policy"

const migration = readFileSync("supabase/migrations/20261130180000_quote_create_operation.sql", "utf8")

describe("distinct quote.create operation", () => {
  it("is a CRM hard-approval operation with honest builder copy", () => {
    expect(ACTIONS["quote.create"]).toEqual({ connector: "crm", initial: "approval", hardApproval: true })
    expect(OPERATION_LABELS["quote.create"].label).toBe("Create draft quotes")
    expect(OPERATION_LABELS["quote.create"].help).toMatch(/does not send/i)
  })

  it("updates the database policy vocabulary and maps new snapshots only to quote.create", () => {
    expect(migration).toContain("'quote.create','quote.send'")
    expect(migration).toContain("operations:=ARRAY['quote.create']")
    expect(migration).toContain("operations:=ARRAY['quote.send','quote.discount']")
    expect(migration).toMatch(/IF p_definition->'actionGrants' \? 'quote\.create'/)
  })

  it("keeps the money hard floor in the database", () => {
    expect(migration).toMatch(/'create_quote'[\s\S]*rank:=least\(rank,4\)/)
  })
})
