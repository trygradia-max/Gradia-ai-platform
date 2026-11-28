import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { STRINGS } from "@/lib/strings"

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8")

/**
 * Source locks for the calendar schedule slice (2026-11-28). The calendar
 * tells owners "moving a job never texts the customer by itself; a heads-up
 * waits in Approvals". These locks keep that sentence true: the calendar UI
 * writes only through the existing owner job actions, never touches the
 * approval executor or a transport, and the move's customer heads-up stays a
 * staged approval.
 */

const CALENDAR_UI = [
  "src/components/gradia/calendar-week.tsx",
  "src/components/gradia/calendar-time-grid.tsx",
  "src/components/gradia/calendar-toolbar.tsx",
  "src/components/gradia/calendar-skeleton.tsx",
  "src/components/gradia/job-status.tsx",
]

describe("calendar: approval-first by construction", () => {
  it("the calendar UI reaches the server only through the existing job actions", () => {
    for (const file of CALENDAR_UI) {
      const source = read(file)
      expect(source, file).not.toMatch(
        /@\/lib\/(approvals|aurinko|telephony-provider|voice-provider|vapi|crm-provider|send-policy|supabase)/
      )
      expect(source, file).not.toMatch(/@\/app\/actions\/(?!jobs")/)
      expect(source, file).not.toMatch(/pending_actions/)
    }
    expect(read("src/components/gradia/calendar-week.tsx")).toContain(
      'import { blockTime, rescheduleJob, setJobStatus } from "@/app/actions/jobs"'
    )
  })

  it("the view math is a pure, client-safe module with no imports at all", () => {
    expect(read("src/lib/calendar-view.ts")).not.toMatch(/^\s*import\s/m)
  })

  it("a move stages the customer heads-up as a send_sms approval and the job actions never send", () => {
    const jobs = read("src/app/actions/jobs.ts")
    expect(jobs).not.toMatch(/@\/lib\/(approvals|telephony-provider|voice-provider|vapi)"/)
    const reschedule = jobs.slice(
      jobs.indexOf("export async function rescheduleJob"),
      jobs.indexOf("export async function blockTime")
    )
    expect(reschedule).toMatch(/from\("pending_actions"\)\.insert\(\{[\s\S]*action_type: "send_sms"/)
    expect(reschedule).toContain("notificationStaged")
  })

  it("the job card links each waiting approval to Approvals and has no approve or send control", () => {
    const card = read("src/components/gradia/job-card-sheet.tsx")
    expect(card).toContain("href={`/approvals/${item.id}`}")
    expect(card).not.toMatch(/@\/app\/actions\/approvals/)
  })

  it("the loader reads open approvals as named payload fields only", () => {
    const loader = read("src/lib/data/calendar.ts")
    const select = loader.slice(loader.indexOf('.from("pending_actions")'), loader.indexOf(".limit(OPEN_APPROVAL_LIMIT)"))
    expect(select).toContain('.eq("shop_id", shopId)')
    expect(select).not.toMatch(/select\("\*"|"payload"|payload,|body|to_phone|to_email/)
  })

  it("the copy promises approval before anything reaches a customer", () => {
    const s = STRINGS.pages.calendar
    expect(s.subhead).toMatch(/never texts the customer by itself/)
    expect(s.subhead).toMatch(/waits in Approvals/)
    expect(s.moveHeadsUp("Jordan")).toMatch(/Nothing is sent until you approve it\./)
    expect(s.proposedBookings(2)).toMatch(/not on the calendar until you approve them/)
    expect(s.jobWaitingNote).toMatch(/until you approve it in Approvals/)
    // Narrator voice (Language Pack §1): no exclamation marks, never "the AI".
    for (const value of Object.values(s)) {
      if (typeof value === "string") {
        expect(value).not.toContain("!")
        expect(value).not.toMatch(/\bthe AI\b/i)
      }
    }
  })

  it("new calendar components use semantic tokens, never raw hex colors or the retired serif", () => {
    for (const file of [...CALENDAR_UI, "src/components/gradia/job-card-sheet.tsx"]) {
      const source = read(file)
      expect(source, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(source, file).not.toMatch(/Instrument|font-serif|\bitalic\b/)
      expect(source, file).not.toMatch(/\b(bg|border|text)-primary\b(?!-)/)
    }
  })
})
