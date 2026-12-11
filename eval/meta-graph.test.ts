import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { encryptSecret } from "@/lib/crypto"
import { exchangeMetaCode, fetchMetaLead, listMetaPages, metaAuthorizeUrl, subscribeMetaLeads, META_LEAD_SCOPES } from "@/lib/meta-graph"
import { mapMetaLeadFields, retrieveMetaLeadDetails } from "@/lib/meta-lead-details"

const TOKEN = "fixture-page-token"
const SECRET = "fixture-app-secret"
const SHOP = "00000000-0000-4000-8000-000000000001"
const fetchMock = vi.fn()
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const urls = () => fetchMock.mock.calls.map((c) => String(c[0]))

beforeEach(() => {
  vi.stubEnv("META_APP_ID", "123")
  vi.stubEnv("META_APP_SECRET", SECRET)
  vi.stubEnv("META_GRAPH_API_BASE", "https://graph.fixture.test/v1")
  vi.stubEnv("ENCRYPTION_KEY", "07".repeat(32))
  vi.stubGlobal("fetch", fetchMock.mockReset())
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe("Meta Graph seam", () => {
  it("asks only for lead and page-subscription permissions", () => {
    const url = new URL(metaAuthorizeUrl({ redirectUri: "https://app.fixture.test/cb", state: "s" }))
    expect(url.origin).toBe("https://www.facebook.com")
    expect(url.searchParams.get("scope")).toBe(META_LEAD_SCOPES.join(","))
    expect(url.searchParams.get("scope")).not.toMatch(/messag|publish|manage_posts|business_management/)
    expect(url.href).not.toContain(SECRET)
  })
  it("never puts a code, token or secret in a URL", async () => {
    fetchMock.mockResolvedValueOnce(reply({ access_token: "short-token" })).mockResolvedValueOnce(reply({ access_token: "long-token" }))
      .mockResolvedValueOnce(reply({ data: [] })).mockResolvedValueOnce(reply({ id: "1", field_data: [] }))
    expect(await exchangeMetaCode({ code: "fixture-code", redirectUri: "https://app.fixture.test/cb" })).toBe("long-token")
    await listMetaPages("long-token")
    await fetchMetaLead("1", TOKEN)
    for (const secret of ["fixture-code", "short-token", "long-token", TOKEN, SECRET]) expect(urls().join(" ")).not.toContain(secret)
    expect(fetchMock.mock.calls[3][1].headers.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(urls()[3]).toContain("appsecret_proof=")
  })
  it("a failure names a kind and never repeats Meta's text", async () => {
    for (const [body, status, kind] of [[{ error: { code: 190, message: TOKEN } }, 400, "denied"], [{ error: { code: 200, message: TOKEN } }, 403, "denied"], [{ error: { code: 1 } }, 500, "rejected"], [{ error: { code: 4 } }, 200, "rejected"]] as const) {
      fetchMock.mockResolvedValueOnce(reply(body, status))
      const err = await fetchMetaLead("1", TOKEN).catch((e) => e)
      expect(err.kind).toBe(kind)
      expect(String(err)).not.toContain(TOKEN)
    }
    fetchMock.mockRejectedValueOnce(new Error("proxy refused"))
    expect((await fetchMetaLead("1", TOKEN).catch((e) => e)).kind).toBe("unreachable")
  })
  it("follows the page cursor without using Meta's token-bearing next URL", async () => {
    const page = (id: string, tasks: string[]) => ({ id, name: `Page ${id}`, access_token: `t${id}`, tasks })
    fetchMock.mockResolvedValueOnce(reply({ data: [page("1", ["ADVERTISE"])], paging: { next: "https://evil.fixture.test/?access_token=x", cursors: { after: "c1" } } }))
      .mockResolvedValueOnce(reply({ data: [page("2", ["MODERATE"]), { id: "3" }] }))
    expect((await listMetaPages("u")).map((p) => [p.id, p.canAdvertise])).toEqual([["1", true], ["2", false]])
    expect(urls()[1]).toContain("https://graph.fixture.test/v1/me/accounts?")
    expect(urls()[1]).toContain("after=c1")
  })
  it("a subscription counts only when Meta lists this app with leadgen", async () => {
    for (const [data, expected] of [
      [[{ id: "123", subscribed_fields: ["leadgen"] }], true],
      [[{ id: "123", subscribed_fields: ["feed"] }], false],
      [[{ id: "123" }], false],
      [[{ id: "999", subscribed_fields: ["leadgen"] }], false],
      [[], false],
    ] as const) {
      fetchMock.mockResolvedValueOnce(reply({ success: true })).mockResolvedValueOnce(reply({ data }))
      expect(await subscribeMetaLeads({ id: "77", token: TOKEN })).toBe(expected)
    }
    expect(String(fetchMock.mock.calls[0][1].body)).toContain("subscribed_fields=leadgen")
  })
})

type Row = Record<string, unknown>
function fakeDb(input: { binding?: Row | null; existing?: boolean; rpcError?: boolean }) {
  const updates: Row[] = []
  const rpc = vi.fn(async () => input.rpcError ? { data: null, error: { message: "down" } } : { error: null, data: {
    status: "recorded", envelope_id: SHOP, workflow_id: SHOP, transition_id: SHOP, revision: 2, state: "identity_review",
  } })
  const filters: Record<string, unknown[]> = {}
  const from = (table: string) => {
    const q = {
      select: () => q,
      update: (row: Row) => { updates.push(row); return q },
      eq: (k: string, v: unknown) => { (filters[`${table}.${k}`] ??= []).push(v); return q },
      maybeSingle: async () => ({ error: null, data: table === "lead_intake_envelopes" ? (input.existing ? { id: "x" } : null) : (input.binding ?? null) }),
      then: (done: (r: unknown) => unknown) => done({ error: null }),
    }
    return q
  }
  return { db: { from, rpc } as never, rpc, updates, filters }
}
const lead = { shopId: SHOP, pageId: "77", formId: "f1", leadgenId: "L1", createdTime: "1710000001", notifiedAt: "2099-01-01T00:00:00.000Z" }
const bound = () => ({ page_token_enc: encryptSecret(TOKEN) })

describe("Meta lead details", () => {
  it("maps contact fields, keeps the rest as text and never as consent", () => {
    expect(mapMetaLeadFields([
      { name: "FIRST_NAME", values: ["Fictional"] }, { name: "last_name", values: ["Person"] },
      { name: "phone_number", values: ["+15555550111"] }, { name: "email", values: ["p@example.test"] },
      { name: "which_vehicle?", values: ["Coupe", " "] }, { name: "sms_consent", values: ["yes"] }, { name: "empty", values: [] },
    ])).toEqual({ display_name: "Fictional Person", phone: "+15555550111", email: "p@example.test", message: "which_vehicle?: Coupe\nsms_consent: yes" })
    const long = mapMetaLeadFields([{ name: "q", values: ["a\u0000".repeat(9000)] }])
    expect(long.message).toHaveLength(4000)
    expect(long.message).not.toContain("\u0000")
    expect(mapMetaLeadFields([])).toEqual({})
  })
  it("records details on the lead's own thread, newer than the notification", async () => {
    fetchMock.mockResolvedValueOnce(reply({ id: "L1", form_id: "f1", field_data: [{ name: "email", values: ["p@example.test"] }] }))
    const { db, rpc, updates, filters } = fakeDb({ binding: bound() })
    expect(await retrieveMetaLeadDetails(db, lead)).toBe("recorded")
    expect(rpc).toHaveBeenCalledWith("record_lead_intake", expect.objectContaining({
      p_shop: SHOP, p_event_id: "L1:details", p_thread_key: "L1", p_received_at: "2099-01-01T00:00:00.001Z",
      p_payload: expect.objectContaining({ leadgen_id: "L1", email: "p@example.test" }),
    }))
    expect(updates).toEqual([{ last_details_at: expect.any(String) }])
    expect(filters["meta_lead_page_bindings.shop_id"]!.every((v) => v === SHOP)).toBe(true)
  })
  it("does not call Meta twice or without a connected page", async () => {
    expect(await retrieveMetaLeadDetails(fakeDb({ existing: true, binding: bound() }).db, lead)).toBe("already_recorded")
    expect(await retrieveMetaLeadDetails(fakeDb({ binding: null }).db, lead)).toBe("not_connected")
    expect(await retrieveMetaLeadDetails(fakeDb({ binding: { page_token_enc: "garbage" } }).db, lead)).toBe("not_connected")
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it("another lead, another form, no answers, an outage or a failed save is a visible failure", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {})
    const field_data = [{ name: "email", values: ["p@example.test"] }]
    for (const body of [{ id: "L2", form_id: "f1", field_data }, { id: "L1", form_id: "f2", field_data }, { id: "L1", form_id: "f1", field_data: [] }]) {
      fetchMock.mockResolvedValueOnce(reply(body))
      const fake = fakeDb({ binding: bound() })
      expect(await retrieveMetaLeadDetails(fake.db, lead)).toBe("failed")
      expect(fake.rpc).not.toHaveBeenCalled()
      expect(fake.updates).toEqual([{ last_details_error_at: expect.any(String) }])
    }
    fetchMock.mockRejectedValueOnce(new Error(TOKEN))
    expect(await retrieveMetaLeadDetails(fakeDb({ binding: bound() }).db, lead)).toBe("failed")
    fetchMock.mockResolvedValueOnce(reply({ id: "L1", form_id: "f1", field_data }))
    const unsaved = fakeDb({ binding: bound(), rpcError: true })
    expect(await retrieveMetaLeadDetails(unsaved.db, lead)).toBe("failed")
    expect(unsaved.updates).toEqual([{ last_details_error_at: expect.any(String) }])
    expect(JSON.stringify(quiet.mock.calls)).not.toContain(TOKEN)
    expect(JSON.stringify(quiet.mock.calls)).not.toContain("p@example.test")
  })
})
