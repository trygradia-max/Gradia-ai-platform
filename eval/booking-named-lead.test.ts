import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * A booking card that names its lead books THAT lead or none. Both producers of a
 * booking `lead_id` (the owner's "Book this job" and Call Copilot) name one exact
 * lead, so a lead that is gone by approval time must never be replaced by a fresh
 * one. The behavior is proven on a real database in
 * `eval/integration/live-lead-loop-acceptance.int.test.ts`; this locks the rule.
 */
const approvals = readFileSync(join(__dirname, "..", "src", "lib", "approvals.ts"), "utf8")
const resolve = approvals.slice(approvals.indexOf("async function resolveQuoteLeadRefs("), approvals.indexOf("type QuoteBookkeepingOutcome"))
const bookkeeping = approvals.slice(approvals.indexOf("async function applyQuoteBookingBookkeeping("), approvals.indexOf("async function executeBookAppointment("))

describe("a booking that names its lead never creates a second lead", () => {
  it("a named lead_id, like a named create_lead action, disables the create fallback", () => {
    expect(resolve).toMatch(/const noFallback = rawLeadActionId !== null \|\| rawLeadId !== null/)
  })
  it("an unresolved named lead records reconciliation and returns createFallback: false", () => {
    expect(bookkeeping).toMatch(/if \(!refs\.leadId && !refs\.readError && \(refs\.noFallback \|\| opts\.strictLead\)\) \{[\s\S]{0,600}kind: "lead_reference_unresolved"[\s\S]{0,300}return \{ leadId: null, createFallback: false \}/)
  })
  it("the owner's booking card names its lead by id, read from the records", () => {
    const action = readFileSync(join(__dirname, "..", "src", "app", "actions", "lead-booking.ts"), "utf8")
    expect(action).toMatch(/\.\.\.\(booking\.leadId \? \{ lead_id: booking\.leadId \} : \{\}\)/)
  })
  it("a reference-free or quote-only payload keeps the historical create fallback", () => {
    expect(resolve).toMatch(/if \(!rawQuoteId && !rawLeadId && !rawLeadActionId\) \{\s*return \{ quoteId: null, leadId: null, hadRefs: false/)
    expect(bookkeeping).toMatch(/return \{ leadId: refs\.leadId, createFallback: !refs\.leadId \}/)
  })
})

describe("a job that exists starts as booked, so its outcome can be recorded", () => {
  const sql = readFileSync(join(__dirname, "..", "supabase", "migrations", "20261218120000_appointment_job_status_default.sql"), "utf8")
  it("appointments.status defaults to booked, and the NULL backlog follows the C1 rule only", () => {
    expect(sql).toMatch(/ALTER TABLE public\.appointments ALTER COLUMN status SET DEFAULT 'booked';/)
    expect(sql).toMatch(/SET status = CASE WHEN confirmed_at IS NOT NULL THEN 'confirmed'::public\.job_status ELSE 'booked' END\s*WHERE status IS NULL;/)
    const statements = sql.replace(/--.*$/gm, "")
    expect(statements).not.toMatch(/completed|in_progress|checked_in|paid|closed/)
  })
})
