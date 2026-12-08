import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(), getOptionalShop: vi.fn(), createServiceClient: vi.fn(), revalidatePath: vi.fn(),
  prepareFromCall: vi.fn(), callExtractorFromEnvironment: vi.fn(),
}))
vi.mock("@/lib/shop", () => ({ requireUser: mocks.requireUser, getOptionalShop: mocks.getOptionalShop }))
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: mocks.createServiceClient }))
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock("@/lib/call-copilot/prepare", () => ({ prepareFromCall: mocks.prepareFromCall }))
vi.mock("@/lib/provider-boundary/call-extractor", () => ({ callExtractorFromEnvironment: mocks.callExtractorFromEnvironment }))

import { prepareCallProposals } from "@/app/actions/call-copilot-prepare"
import { ProposalError } from "@/lib/call-copilot/proposals"
import { STRINGS } from "@/lib/strings"

const s = STRINGS.pages.callReview.prepare
const USER = "99999999-9999-4999-8999-999999999999"
const SHOP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const CALL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const SERVICE = { rpc: vi.fn() }
const EXTRACTOR = { id: "gradia.call-extractor", version: "v", extract: vi.fn() }
const recorded = {
  status: "recorded", runId: CALL, coverage: { status: "complete", reasons: [] }, reused: false, proposalIds: [CALL, SHOP],
  counts: { executable: 2, reviewOnly: 0, refused: 0, skipped: 0, deduplicated: 0 },
}

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset()
  mocks.requireUser.mockResolvedValue({ id: USER })
  mocks.getOptionalShop.mockResolvedValue({ id: SHOP, name: "Test shop" })
  mocks.createServiceClient.mockReturnValue(SERVICE)
  mocks.callExtractorFromEnvironment.mockReturnValue(EXTRACTOR)
  mocks.prepareFromCall.mockResolvedValue(recorded)
})

describe("Prepare proposals is an untrusted POST that carries one reference", () => {
  it("takes only the call id: a client-supplied shop, member, evidence, lead, customer or definition is rejected, not ignored", async () => {
    for (const extra of [
      { shopId: SHOP }, { actorId: USER }, { userId: USER }, { evidenceRevisionId: CALL }, { revision: 1 },
      { knownLeadId: CALL }, { knownCustomerId: CALL }, { definition: { agentId: CALL, revision: 1 } }, { role: "owner" },
    ]) {
      expect(await prepareCallProposals({ callId: CALL, ...extra })).toMatchObject({ ok: false, message: s.invalid })
    }
    for (const bad of [null, undefined, "x", { callId: "nope" }, { callId: 7 }, {}]) {
      expect(await prepareCallProposals(bad)).toMatchObject({ ok: false, message: s.invalid })
    }
    expect(mocks.requireUser).not.toHaveBeenCalled()
    expect(mocks.createServiceClient).not.toHaveBeenCalled()
    expect(mocks.prepareFromCall).not.toHaveBeenCalled()
  })

  it("derives the shop and the member from the session and hands only those, plus the call id, to the server path", async () => {
    const r = await prepareCallProposals({ callId: CALL })
    expect(r).toEqual({ ok: true, tone: "good", message: s.prepared(2), notes: [] })
    expect(mocks.prepareFromCall).toHaveBeenCalledTimes(1)
    const [db, deps, passed] = mocks.prepareFromCall.mock.calls[0]!
    expect(db).toBe(SERVICE)
    expect(deps).toEqual({ extractor: EXTRACTOR })
    expect(passed).toEqual({ shopId: SHOP, actorId: USER, callId: CALL })
    for (const path of [`/calls/copilot/${CALL}`, "/calls/copilot", "/approvals", "/dashboard"]) expect(mocks.revalidatePath).toHaveBeenCalledWith(path)
  })

  it("a signed-in user without a shop of their own (for example a manager) prepares nothing", async () => {
    mocks.getOptionalShop.mockResolvedValue(null)
    expect(await prepareCallProposals({ callId: CALL })).toMatchObject({ ok: false, message: s.unauthorized })
    expect(mocks.callExtractorFromEnvironment).not.toHaveBeenCalled()
    expect(mocks.createServiceClient).not.toHaveBeenCalled()
    expect(mocks.prepareFromCall).not.toHaveBeenCalled()
  })

  it("fails closed when the extractor is not approved or not configured: no database client, no transcript read, nothing sent", async () => {
    mocks.callExtractorFromEnvironment.mockReturnValue(null)
    expect(await prepareCallProposals({ callId: CALL })).toEqual({ ok: false, tone: "warn", message: s.off, notes: [] })
    expect(mocks.createServiceClient).not.toHaveBeenCalled()
    expect(mocks.prepareFromCall).not.toHaveBeenCalled()
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it("fails closed when the records cannot be reached, and says nothing was read or sent", async () => {
    mocks.createServiceClient.mockImplementation(() => { throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY") })
    expect(await prepareCallProposals({ callId: CALL })).toEqual({ ok: false, tone: "warn", message: s.unavailable, notes: [] })
    expect(mocks.prepareFromCall).not.toHaveBeenCalled()
  })

  it("an error after that is reported as not finished, never as success, and is logged without content", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
    for (const err of [new ProposalError("Extraction outcome was not recorded (XX000)."), new Error("Jordan Rivera +1 555 014 2988")]) {
      mocks.prepareFromCall.mockRejectedValueOnce(err)
      expect(await prepareCallProposals({ callId: CALL })).toEqual({ ok: false, tone: "bad", message: s.notFinished, notes: [] })
    }
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Jordan|555/)
    expect(JSON.stringify(log.mock.calls)).toMatch(/XX000/)
    // the page still re-reads, so whatever was recorded is what the owner sees next
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/calls/copilot/${CALL}`)
    log.mockRestore()
  })

  it("passes every typed outcome through the copy mapping (no rows, no codes)", async () => {
    mocks.prepareFromCall.mockResolvedValue({ status: "extraction_failed", kind: "unknown_outcome", code: "provider_timeout", runId: null, coverage: { status: "complete", reasons: [] } })
    const r = await prepareCallProposals({ callId: CALL })
    expect(r).toEqual({ ok: false, tone: "bad", message: s.unknownOutcome, notes: [] })
    expect(JSON.stringify(r)).not.toMatch(/provider_timeout/)
  })
})
