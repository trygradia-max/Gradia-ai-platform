import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * Customer Recovery is the one path for moving past customers into Gradia (CSV, contacts,
 * vCard, mbox). The investor/launch story reuses it unchanged, so its three promises are
 * locked here as source facts: it stages, it estimates before it spends, and a person
 * reviews before any customer exists. These fail if someone adds a way around the review.
 */
const read = (p: string) => readFileSync(p, "utf8")
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : []
  })
const WRITES = /\.from\("(customers|leads|vehicles)"\)\s*(\.insert|\.upsert|\.update|\.delete)/

describe("customer recovery import: staged, estimated, reviewed", () => {
  const importCode = [...files("src/lib/recovery"), ...files("src/app/api/recovery")]

  it("no upload, parse, extraction or dedupe code writes a customer, lead or vehicle", () => {
    for (const file of importCode) {
      const code = read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
      expect(code, file).not.toMatch(WRITES)
      expect(code, file).not.toMatch(/\.rpc\("(file_intake_lead|link_intake_customer|merge_customers)"/)
    }
  })

  it("the only writer is the owner's approve action, on the owner's session, for the owner's shop", () => {
    const action = read("src/app/actions/recovery.ts")
    expect(action).toContain("export async function approveRecoveryCandidates")
    expect(action).not.toContain("createServiceClient")
    expect(action).toContain("const shop = await requireShop()")
    expect(action).toContain("const supabase = await createClient()")
    // Rows reach the CRM only as chosen candidate keys, never as a whole file.
    expect(action).toMatch(/selected/i)
  })

  it("an upload never reaches the CRM and the estimate is produced before extraction can run", () => {
    const upload = read("src/app/api/recovery/import/route.ts")
    expect(upload).toContain("ingestImport")
    expect(upload).toMatch(/estimate/i)
    const extract = read("src/app/api/recovery/import/[jobId]/extract/route.ts")
    const run = read("src/lib/recovery/run-extraction.ts")
    // Credits are checked against the stored estimate before the first paid row.
    expect(run).toContain("precheckCredits")
    expect(run).toContain("extractCustomerFromThread(")
    expect(run.indexOf("await precheckCredits(")).toBeGreaterThan(-1)
    expect(run.indexOf("await precheckCredits(")).toBeLessThan(run.indexOf("extractCustomerFromThread("))
    // Both routes resolve the shop from the session, never from the request.
    for (const route of [upload, extract]) {
      expect(route).toContain("auth.getUser()")
      expect(route).not.toMatch(/searchParams\.get\("(shop|shop_id)"\)|formData\.get\("(shop|shop_id)"\)/)
    }
  })

  it("imported people are marked as imported, never as consented", () => {
    const review = read("src/lib/recovery/review.ts")
    expect(review).toContain('source: "import"')
    expect(review).not.toMatch(/marketing_consent|consent_source|sms_consent/)
  })
})
