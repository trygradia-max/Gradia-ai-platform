import { readFileSync } from "node:fs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { challengeFor, readConnectRequest, returnUrl, zapierApp, ZAPIER_CLIENT_ID } from "@/lib/zapier/connect"
import { jobState, leadSchema, priceCents, sentPhone } from "@/lib/zapier/records"

const redirect = "https://zapier.com/dashboard/auth/oauth/return/App4321CLIAPI/"
const request = { client_id: ZAPIER_CLIENT_ID, response_type: "code", redirect_uri: redirect, state: "s-1", code_challenge: "a".repeat(43), code_challenge_method: "S256" }

describe("Zapier sign-in", () => {
  beforeEach(() => { vi.stubEnv("ZAPIER_APP_ID", "4321"); vi.stubEnv("ZAPIER_APP_URL", "https://zapier.com/apps/gradia/integrations") })
  afterEach(() => vi.unstubAllEnvs())

  it("stays hidden until both settings are real", () => {
    expect(zapierApp()).toEqual({ redirectUri: redirect, url: "https://zapier.com/apps/gradia/integrations" })
    for (const [name, value] of [["ZAPIER_APP_ID", ""], ["ZAPIER_APP_ID", "12/../9"], ["ZAPIER_APP_URL", ""], ["ZAPIER_APP_URL", "https://zapier.com.evil.test/x"], ["ZAPIER_APP_URL", "javascript:alert(1)"]]) {
      vi.stubEnv("ZAPIER_APP_ID", "4321"); vi.stubEnv("ZAPIER_APP_URL", "https://zapier.com/apps/gradia/integrations"); vi.stubEnv(name, value)
      expect(zapierApp(), `${name}=${value}`).toBeNull()
      expect(readConnectRequest(request)).toBeNull()
    }
  })

  it("hands a code to Gradia's own Zapier app and nobody else", () => {
    expect(readConnectRequest(request)).toEqual(request)
    for (const bad of [{ redirect_uri: redirect.replace("4321", "4322") }, { redirect_uri: "https://evil.test/" }, { redirect_uri: `${redirect}?x=1` }, { client_id: "other" }, { code_challenge_method: "plain" }, { code_challenge: "short" }, { state: "" }, { response_type: "token" }]) {
      expect(readConnectRequest({ ...request, ...bad }), JSON.stringify(bad)).toBeNull()
    }
    const url = new URL(returnUrl(request as Parameters<typeof returnUrl>[0], { code: "c&d" }))
    expect([url.origin, url.searchParams.get("code"), url.searchParams.get("state")]).toEqual(["https://zapier.com", "c&d", "s-1"])
  })

  it("matches the published PKCE example", () => {
    expect(challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
  })
})

describe("what other software sends", () => {
  it("reads another tool's words for a job, and never calls an unpaid or unfinished job done", () => {
    for (const s of ["Completed", "Job Complete", "Paid", "Invoiced", "done", "Finished"]) expect(jobState(s), s).toBe("completed")
    for (const s of [undefined, "", "Scheduled", "In progress", "Unpaid", "Not complete", "Incomplete", "not done", "Unfinished", "Confirmed"]) expect(jobState(s), String(s)).toBe("booked")
    for (const s of ["Canceled", "Cancelled by customer", "No show", "Deleted"]) expect(jobState(s), s).toBe("canceled")
  })
  it("takes a phone number the way people write it, and never guesses another country", () => {
    for (const p of ["(503) 555-0142", "503-555-0142", "503.555.0142", "5035550142", "1 503 555 0142", "+1 (503) 555-0142"]) expect(sentPhone(p), p).toBe("+15035550142")
    expect(sentPhone("+44 20 7946 0958")).toBe("+442079460958")
    for (const p of [undefined, "555-0142", "ask for Sam", "020 7946 0958", "503-555-0142 x4"]) expect(sentPhone(p), String(p)).toBeNull()
  })
  it("reads a price or leaves it out", () => {
    expect([priceCents("$1,249.50"), priceCents("300"), priceCents("0")]).toEqual([124950, 30000, 0])
    expect([priceCents(undefined), priceCents("call us"), priceCents("-5"), priceCents("1.999")]).toEqual([null, null, null, null])
  })
  it("treats blanks as missing and refuses an id too long to match exactly", () => {
    expect(leadSchema.parse({ name: " ", phone: 5035551234, email: null, external_id: 77 })).toMatchObject({ phone: "5035551234", external_id: "77" })
    expect(leadSchema.safeParse({ external_id: "x".repeat(201) }).success).toBe(false)
  })
})

describe("a job from other software", () => {
  it("is left out wherever Gradia would message its customer or claim the result", () => {
    for (const [file, times] of [["src/app/api/cron/reminders/route.ts", 1], ["src/app/api/cron/no-show-ladder/route.ts", 1], ["src/lib/agent-runtime.ts", 2], ["src/lib/data/roi-receipt.ts", 1], ["src/lib/data/operating-home.ts", 1], ["src/lib/data/today-money.ts", 1]] as const) {
      expect(readFileSync(file, "utf8").split('.is("external_id", null)').length - 1, file).toBe(times)
    }
    expect(readFileSync("src/lib/automation-sweeps.ts", "utf8")).toContain("?.external_id) return null")
  })
})
