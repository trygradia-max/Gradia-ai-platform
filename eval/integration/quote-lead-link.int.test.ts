import { randomUUID } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { executeApproval, executeRejection } from "@/lib/approvals"
import { STRINGS } from "@/lib/strings"
import { INTEGRATION_WITH_SESSION, anonClient, cleanup, ownerSessionClient, seedShop, serviceClient, stagePending, type Seeded } from "./_db"

vi.mock("@/lib/memory", async (original) => ({
  ...(await original<typeof import("@/lib/memory")>()),
  recordInteraction: vi.fn(async () => ({ ok: true as const, id: randomUUID(), embedded: false })),
}))

/**
 * Lead-to-draft-quote continuity on real Postgres: an approved create_quote that names its lead
 * (the lead itself, or the create_lead proposal that saved it) creates ONE draft, linked both ways,
 * in one shop, for the same customer. Anything else creates no link, and never a second draft.
 * Every person, phone number and shop here is fictional; the shops are deleted afterwards.
 */
const R = STRINGS.pages.approvals.quoteLeadRefused
const NOT_FOUND = "Action reference not found in this shop."

describe.skipIf(!INTEGRATION_WITH_SESSION)("create_quote lead continuity", () => {
  let db: SupabaseClient
  let owner: SupabaseClient
  let otherOwner: SupabaseClient
  let shop: Seeded
  let other: Seeded

  const phone = () => "+1555" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0")
  const person = (name = "Fictional Lead Person") => ({ customer_name: name, phone: phone(), car_info: "2021 Tesla Model Y, white" })
  type Person = ReturnType<typeof person>

  const approve = (id: string, as: { client: SupabaseClient; seed: Seeded } = { client: owner, seed: shop }) =>
    executeApproval(as.client, id, as.seed.shopId, { userId: as.seed.ownerId })
  const drop = (id: string) => executeRejection(owner, id, shop.shopId, { userId: shop.ownerId })
  const quoteProposal = (p: Person, ref: Record<string, unknown>) =>
    ({ ...p, services: ["Full Detail"], notes: "Fictional request for a written price.", source: "demo", ...ref })

  /** A create_lead proposal, approved through the product executor. */
  async function savedLead(p: Person, as = { client: owner, seed: shop }) {
    const actionId = await stagePending(db, as.seed.shopId, as.seed.ownerId, "create_lead", { ...p, pin_notes: "Asked for a written price.", status: "new" })
    expect(await approve(actionId, as)).toMatchObject({ ok: true, status: "executed", actionType: "create_lead" })
    const leadId = (await action(actionId)).result_id!
    expect(leadId).toBeTruthy()
    return { actionId, leadId }
  }
  const action = async (id: string) =>
    (await db.from("pending_actions").select("status,result_id,payload").eq("id", id).single()).data as { status: string; result_id: string | null; payload: Record<string, unknown> }
  const leadRow = async (id: string) =>
    (await db.from("leads").select("id,shop_id,customer_id,quote_id,stage,stage_entered_at,status").eq("id", id).single()).data!
  const quotesFor = async (seed: Seeded, p?: Person) => {
    const customers = p ? ((await db.from("customers").select("id").eq("shop_id", seed.shopId).eq("phone", p.phone)).data ?? []).map((c) => c.id as string) : null
    let query = db.from("quotes").select("id,shop_id,customer_id,lead_id,status,created_by,sent_at,sent_via,subtotal_cents,discount_cents,total_cents,line_items").eq("shop_id", seed.shopId)
    if (customers) query = query.in("customer_id", customers.length ? customers : [randomUUID()])
    return (await query).data ?? []
  }
  const quoteRow = async (id: string) =>
    (await db.from("quotes").select("id,shop_id,customer_id,lead_id,status,created_by,sent_at,sent_via,subtotal_cents,discount_cents,total_cents,line_items").eq("id", id).single()).data!

  beforeAll(async () => {
    db = serviceClient()
    const password = randomUUID()
    shop = await seedShop(db, { password })
    other = await seedShop(db, { password })
    owner = await ownerSessionClient(shop.email, password)
    otherOwner = await ownerSessionClient(other.email, password)
    for (const s of [shop, other]) {
      expect((await db.from("shops").update({ plan: "active", voice_addon: true }).eq("id", s.shopId)).error).toBeNull()
    }
  })
  afterAll(async () => {
    if (shop) await cleanup(db, shop)
    if (other) await cleanup(db, other)
  })

  it("a proposal that names its lead creates one draft linked both ways, in this shop, for that customer, and changes nothing else", async () => {
    const p = person()
    const { leadId } = await savedLead(p)
    const before = await leadRow(leadId)
    expect(before).toMatchObject({ shop_id: shop.shopId, quote_id: null, stage: "new" })
    const id = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: leadId }))

    const result = await approve(id)
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, status: "executed", actionType: "create_quote", leadLink: { status: "linked", leadId } })
    const quoteId = result.ok && result.status === "executed" ? result.resultId : ""
    expect(await quoteRow(quoteId)).toMatchObject({
      shop_id: shop.shopId, customer_id: before.customer_id, lead_id: leadId, status: "draft", created_by: "agent",
      sent_at: null, sent_via: null, subtotal_cents: 25_000, discount_cents: 0, total_cents: 25_000,
    })
    // The lead points back at the draft. Its stage and the time it entered it are untouched: a draft is not a sent quote.
    expect(await leadRow(leadId)).toEqual({ ...before, quote_id: quoteId })
    expect(await action(id)).toMatchObject({ status: "approved", result_id: quoteId })
    // A linked approval records no "not linked" reason.
    expect((await action(id)).payload).not.toHaveProperty("lead_link_reason")
    expect(await quotesFor(shop, p)).toHaveLength(1)
    expect((await db.from("appointments").select("id").eq("shop_id", shop.shopId)).data).toEqual([])
  })

  it("a double click, a replay and a concurrent approval of the same proposal create exactly one draft", async () => {
    const p = person()
    const { leadId } = await savedLead(p)
    const id = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: leadId }))

    const results = await Promise.all([approve(id), approve(id), approve(id)])
    expect(results.filter((r) => r.ok && r.status === "executed")).toHaveLength(1)
    expect(results.filter((r) => r.ok && r.status === "already_decided")).toHaveLength(2)
    expect(await approve(id)).toEqual({ ok: true, status: "already_decided" })

    const drafts = await quotesFor(shop, p)
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ lead_id: leadId, status: "draft" })
    expect((await leadRow(leadId)).quote_id).toBe(drafts[0].id)
    expect(await action(id)).toMatchObject({ status: "approved", result_id: drafts[0].id })
  })

  it("two different proposals for the same lead, approved at once, create one draft; the other creates no quote and waits", async () => {
    const p = person()
    const { leadId } = await savedLead(p)
    const first = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: leadId }))
    const second = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: leadId }))

    const results = await Promise.all([approve(first), approve(second)])
    const won = results.filter((r) => r.ok && r.status === "executed")
    expect(won, JSON.stringify(results)).toHaveLength(1)
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: R.quoted }])

    const drafts = await quotesFor(shop, p)
    expect(drafts).toHaveLength(1)
    expect((await leadRow(leadId)).quote_id).toBe(drafts[0].id)
    const loser = results[0].ok ? second : first
    expect(await action(loser)).toMatchObject({ status: "pending", result_id: null })
    expect((await action(loser)).payload).not.toHaveProperty("lead_link")
    // Approving it again later is still refused: the lead already has its quote.
    expect(await approve(loser)).toEqual({ ok: false, error: R.quoted })
    expect(await quotesFor(shop, p)).toHaveLength(1)
  })

  it("a proposal that names the lead proposal it came from waits until that lead is saved, then links to the saved lead", async () => {
    const p = person()
    const leadAction = await stagePending(db, shop.shopId, shop.ownerId, "create_lead", { ...p, pin_notes: "Asked for a written price.", status: "new" })
    const id = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_action_id: leadAction }))

    // Refused before any write: no customer, no lead, no quote.
    expect(await approve(id)).toEqual({ ok: false, error: R.waiting })
    expect(await action(id)).toMatchObject({ status: "pending", result_id: null })
    expect((await db.from("customers").select("id").eq("shop_id", shop.shopId).eq("phone", p.phone)).data).toEqual([])
    expect(await quotesFor(shop, p)).toEqual([])

    expect(await approve(leadAction)).toMatchObject({ ok: true, status: "executed" })
    const leadId = (await action(leadAction)).result_id!
    const result = await approve(id)
    expect(result).toMatchObject({ ok: true, status: "executed", leadLink: { status: "linked", leadId } })
    const [draft] = await quotesFor(shop, p)
    expect(draft).toMatchObject({ lead_id: leadId, status: "draft", customer_id: (await leadRow(leadId)).customer_id })
    expect((await leadRow(leadId)).quote_id).toBe(draft.id)
  })

  it("a dropped or unconfirmed lead proposal leaves the draft unlinked, records why, and touches no lead", async () => {
    const dropped = person()
    const droppedLead = await stagePending(db, shop.shopId, shop.ownerId, "create_lead", { ...dropped, pin_notes: "Fictional.", status: "new" })
    expect(await drop(droppedLead)).toMatchObject({ ok: true })
    const a = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(dropped, { lead_action_id: droppedLead }))
    expect(await approve(a)).toMatchObject({ ok: true, status: "executed", leadLink: { status: "not_linked", reason: "lead_not_saved" } })
    expect((await action(a)).payload).toMatchObject({ lead_link: "not_linked", lead_link_reason: "lead_not_saved" })
    expect(await quotesFor(shop, dropped)).toMatchObject([{ lead_id: null, status: "draft" }])
    expect((await db.from("leads").select("id").eq("shop_id", shop.shopId).eq("phone", dropped.phone)).data).toEqual([])

    // An approval whose outcome was never recorded (approved, no result) is not a saved lead.
    const unconfirmed = person()
    const unconfirmedLead = await stagePending(db, shop.shopId, shop.ownerId, "create_lead", { ...unconfirmed, pin_notes: "Fictional.", status: "new" })
    expect((await db.from("pending_actions").update({ status: "approved", decided_at: new Date().toISOString() }).eq("id", unconfirmedLead)).error).toBeNull()
    const b = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(unconfirmed, { lead_action_id: unconfirmedLead }))
    expect(await approve(b)).toMatchObject({ ok: true, status: "executed", leadLink: { status: "not_linked", reason: "lead_unconfirmed" } })
    expect(await quotesFor(shop, unconfirmed)).toMatchObject([{ lead_id: null }])
  })

  it("a dropped, failed or unconfirmed quote proposal changes neither link", async () => {
    const p = person()
    const { leadId } = await savedLead(p)
    const before = await leadRow(leadId)

    const dropped = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: leadId }))
    // Dropping a quote proposal is a clean decision (it used to return "Unsupported action_type").
    expect(await drop(dropped)).toEqual({ ok: true, status: "claimed", actionType: "create_quote", proposal: expect.objectContaining({ lead_id: leadId }) })
    expect(await action(dropped)).toMatchObject({ status: "rejected", result_id: null })
    expect(await approve(dropped)).toEqual({ ok: true, status: "already_decided" })

    const failed = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal({ ...p, customer_name: " " }, { lead_id: leadId }))
    expect(await approve(failed)).toEqual({ ok: false, error: "Quote proposal is missing the customer." })
    expect(await action(failed)).toMatchObject({ status: "pending", result_id: null })

    const unconfirmed = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: leadId }))
    expect((await db.from("pending_actions").update({ status: "approved", decided_at: new Date().toISOString() }).eq("id", unconfirmed)).error).toBeNull()
    expect(await approve(unconfirmed)).toEqual({ ok: true, status: "already_decided" })

    expect(await leadRow(leadId)).toEqual(before)
    expect(await quotesFor(shop, p)).toEqual([])
  })

  it("a wrong-shop or missing lead is refused; a wrong-shop lead proposal is not linked; the other shop is untouched", async () => {
    const theirs = person("Fictional Other Shop Person")
    const foreign = await savedLead(theirs, { client: otherOwner, seed: other })
    const foreignBefore = await leadRow(foreign.leadId)
    const p = { ...person(), phone: theirs.phone }

    const byLead = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: foreign.leadId }))
    expect(await approve(byLead)).toEqual({ ok: false, error: NOT_FOUND })
    expect(await action(byLead)).toMatchObject({ status: "pending", result_id: null })

    const missing = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: randomUUID() }))
    expect(await approve(missing)).toEqual({ ok: false, error: NOT_FOUND })

    const byAction = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_action_id: foreign.actionId }))
    expect(await approve(byAction)).toMatchObject({ ok: true, status: "executed", leadLink: { status: "not_linked", reason: "reference_not_found" } })
    const [draft] = await quotesFor(shop, p)
    expect(draft).toMatchObject({ shop_id: shop.shopId, lead_id: null })

    expect(await leadRow(foreign.leadId)).toEqual(foreignBefore)
    expect(await quotesFor(other)).toEqual([])
  })

  it("a lead that already has a quote, two ways of naming a lead, or a lead on another customer's record never cross-link or duplicate", async () => {
    // Stale: the lead was quoted since the proposal was made.
    const p = person()
    const saved = await savedLead(p)
    const first = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: saved.leadId }))
    expect(await approve(first)).toMatchObject({ ok: true, leadLink: { status: "linked" } })
    const linked = await leadRow(saved.leadId)
    for (const ref of [{ lead_id: saved.leadId }, { lead_action_id: saved.actionId }]) {
      const stale = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, ref))
      expect(await approve(stale)).toEqual({ ok: false, error: R.quoted })
      expect(await action(stale)).toMatchObject({ status: "pending", result_id: null })
    }
    expect(await quotesFor(shop, p)).toHaveLength(1)
    expect(await leadRow(saved.leadId)).toEqual(linked)

    // Ambiguous: named two ways. Not linked, never guessed.
    const q = person()
    const named = await savedLead(q)
    const both = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(q, { lead_id: named.leadId, lead_action_id: named.actionId }))
    expect(await approve(both)).toMatchObject({ ok: true, leadLink: { status: "not_linked", reason: "ambiguous" } })
    expect((await leadRow(named.leadId)).quote_id).toBeNull()
    expect(await quotesFor(shop, q)).toMatchObject([{ lead_id: null }])

    // Customer mismatch: the named lead is on another customer's record. The draft goes to the
    // proposal's customer as before; the other customer's lead is not touched.
    const someoneElse = person("Fictional Different Person")
    const mismatch = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(someoneElse, { lead_id: named.leadId }))
    expect(await approve(mismatch)).toMatchObject({ ok: true, leadLink: { status: "not_linked", reason: "customer_mismatch" } })
    expect((await action(mismatch)).payload).toMatchObject({ lead_link_reason: "customer_mismatch" })
    expect(await quotesFor(shop, someoneElse)).toMatchObject([{ lead_id: null }])
    expect((await leadRow(named.leadId)).quote_id).toBeNull()
  })

  it("approvals racing for one lead inside the database: one draft linked, every other one refused, nothing half-written", async () => {
    const p = person()
    const { leadId } = await savedLead(p)
    const customerId = (await leadRow(leadId)).customer_id
    const ids: string[] = []
    for (let i = 0; i < 4; i++) {
      const id = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: leadId }))
      expect((await db.from("pending_actions").update({ status: "approved", decided_at: new Date().toISOString() }).eq("id", id)).error).toBeNull()
      ids.push(id)
    }
    const draft = { customer_id: customerId, vehicle_id: null, line_items: [], subtotal_cents: 0, discount_cents: 0, total_cents: 0, internal_note: null }
    const results = await Promise.all(ids.map((id) => owner.rpc("create_agent_lead_quote", { p_shop: shop.shopId, p_action: id, p_lead: leadId, p_quote: draft })))
    expect(results.map((r) => r.error)).toEqual([null, null, null, null])
    const outcomes = results.map((r) => r.data as { status: string; reason?: string; quote_id?: string })
    const linked = outcomes.filter((o) => o.status === "linked")
    expect(linked, JSON.stringify(outcomes)).toHaveLength(1)
    expect(outcomes.filter((o) => o.status !== "linked")).toEqual([
      { status: "refused", reason: "lead_quoted" }, { status: "refused", reason: "lead_quoted" }, { status: "refused", reason: "lead_quoted" },
    ])
    expect(await quotesFor(shop, p)).toMatchObject([{ id: linked[0].quote_id, lead_id: leadId }])
    expect((await leadRow(leadId)).quote_id).toBe(linked[0].quote_id)
    const recorded = await Promise.all(ids.map(async (id) => (await action(id)).result_id))
    expect(recorded.filter(Boolean)).toEqual([linked[0].quote_id])
  })

  it("the link function is owner-only, follows only the lead the approval named, and never writes a discount", async () => {
    const p = person()
    const { leadId } = await savedLead(p)
    const otherLead = await savedLead(person())
    const lead = await leadRow(leadId)
    const id = await stagePending(db, shop.shopId, shop.ownerId, "create_quote", quoteProposal(p, { lead_id: leadId }))
    const draft = { customer_id: lead.customer_id, vehicle_id: null, line_items: [], subtotal_cents: 0, discount_cents: 0, total_cents: 0, internal_note: null }
    const call = (client: SupabaseClient, over: Record<string, unknown> = {}, quote: Record<string, unknown> = {}) =>
      client.rpc("create_agent_lead_quote", { p_shop: shop.shopId, p_action: id, p_lead: leadId, p_quote: { ...draft, ...quote }, ...over })

    // Not callable without a session; another shop's owner is refused before anything is read.
    const anon = await call(anonClient())
    expect(anon.error?.code).toBe("42501")
    const foreign = await call(otherOwner)
    expect(foreign.error).toMatchObject({ code: "42501", message: "Quote link not authorized" })

    // Not approved yet: refused.
    expect((await call(owner)).data).toEqual({ status: "refused", reason: "action" })
    expect((await db.from("pending_actions").update({ status: "approved", decided_at: new Date().toISOString() }).eq("id", id)).error).toBeNull()
    // A lead the approval did not name, a customer the lead is not on, or a discount: refused, nothing written.
    expect((await call(owner, { p_lead: otherLead.leadId })).data).toEqual({ status: "refused", reason: "reference" })
    expect((await call(owner, {}, { customer_id: (await leadRow(otherLead.leadId)).customer_id })).data).toEqual({ status: "refused", reason: "customer_mismatch" })
    expect((await call(owner, {}, { subtotal_cents: 1000, discount_cents: 100, total_cents: 900 })).error?.code).toBe("22023")
    expect((await call(owner, {}, { subtotal_cents: 1000, total_cents: 1 })).error?.code).toBe("22023")
    expect((await call(owner, {}, { customer_id: "not-a-uuid" })).error).not.toBeNull()

    expect(await quotesFor(shop, p)).toEqual([])
    expect(await leadRow(leadId)).toEqual(lead)
    expect((await leadRow(otherLead.leadId)).quote_id).toBeNull()
    expect(await action(id)).toMatchObject({ status: "approved", result_id: null })
  })
})
