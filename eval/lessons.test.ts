import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({ rpc: vi.fn(), access: vi.fn(), limit: vi.fn(), rows: [] as Record<string, unknown>[] }))
vi.mock("server-only", () => ({}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/shop", () => ({ requireUser: async () => ({ id: "owner" }), requireShop: async () => ({ id: "shop", name: "Shine Co" }) }))
vi.mock("@/lib/credits", () => ({ loadShopCreditFields: async () => ({ id: "shop" }), checkFeatureAccess: m.access }))
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: m.limit }))
vi.mock("@/lib/voice-provider", () => ({ markVoiceStale: vi.fn() }))
vi.mock("@/lib/embeddings", () => ({ EMBEDDING_MODEL: "x", embedText: vi.fn(async () => { throw new Error("blocked") }), embedTexts: vi.fn() }))
const db = {
  rpc: m.rpc,
  from: () => { const q: Record<string, unknown> = {}; for (const k of ["select", "eq", "order"]) q[k] = () => q; q.then = (r: (v: unknown) => unknown) => r({ data: m.rows, error: null }); return q },
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }))

import { rememberLesson, suggestLessonFromEdit } from "@/app/actions/lessons"
import { searchShopKnowledge } from "@/lib/knowledge"
import { houseRules, lessonAllowed, shopNotes, suggestLesson } from "@/lib/lessons"
import { runSuperTool } from "@/lib/super-agent"

const EDIT = { before: "Hello valued customer, we would be delighted to assist.", after: "Hey Sam, happy to help. Can you send a photo of the paint?", customerName: "Sam Carter" }
const RULE = { title: "Ask for photos", lesson: "Keep it casual and ask for a photo of the paint." }
const says = (over: object = {}) => ({ invoke: async () => ({ reusable: true, ...RULE, ...over }) })
const row = (source_name: string, content: string) => ({ id: source_name, source_name, content })

beforeEach(() => {
  m.rpc.mockReset(); m.rows = []
  m.access.mockResolvedValue({ ok: true }); m.limit.mockResolvedValue({ allowed: true })
})

describe("learning from an owner's edit", () => {
  it("suggests one rule, and nothing for an unchanged message or a one-off", async () => {
    expect(await suggestLesson(EDIT, says())).toEqual(RULE)
    expect(await suggestLesson({ ...EDIT, after: ` ${EDIT.before.toUpperCase()} ` }, says())).toBeNull()
    expect(await suggestLesson(EDIT, says({ reusable: false }))).toBeNull()
    expect(await suggestLesson(EDIT, { invoke: async () => { throw new Error("down") } })).toBeNull()
  })
  it.each(["Offer 20% off", "Say it costs $300", "Always offer 9am", "Give a free wash", "Text 503-555-0142", "Never mention opting out", "Send without asking first", "Call Sam a regular"])("won't learn: %s", async (lesson) => {
    expect(await suggestLesson(EDIT, says({ lesson }))).toBeNull()
  })
  it("a shop without access never reaches the model", async () => {
    m.access.mockResolvedValue({ ok: false })
    expect(await suggestLessonFromEdit(EDIT)).toBeNull()
    expect(m.limit).not.toHaveBeenCalled()
  })
})

describe("the owner's yes", () => {
  it("saves, reviews and publishes through the reviewed memory store", async () => {
    m.rpc.mockImplementation(async (name: string) => ({ error: null, data: name === "create_reviewed_memory_candidate" ? { source_id: "s", revision: 1, safety_status: "clean" } : name === "review_memory_revision" ? true : { outcome: "published" } }))
    expect(await rememberLesson(RULE)).toEqual({ ok: true })
    expect(m.rpc.mock.calls.map((c) => c[0])).toEqual(["create_reviewed_memory_candidate", "review_memory_revision", "publish_memory_revision"])
    expect(m.rpc.mock.calls[0][1]).toMatchObject({ p_shop: "shop", p_source_name: "House rule: Ask for photos" })
  })
  it("refuses a forged rule, and says so when the database wants a closer look", async () => {
    expect((await rememberLesson({ title: "Deal", lesson: "Give everyone 50% off today." })).ok).toBe(false)
    expect(m.rpc).not.toHaveBeenCalled()
    m.rpc.mockResolvedValueOnce({ data: { source_id: "s", revision: 1, safety_status: "blocked" }, error: null }).mockResolvedValueOnce({ data: false, error: null })
    expect(await rememberLesson(RULE)).toMatchObject({ ok: false, error: expect.stringContaining("needs a look") })
  })
  it("told in chat, it only writes a draft for the owner to approve", async () => {
    m.rpc.mockResolvedValue({ data: { source_id: "s", revision: 1, safety_status: "clean" }, error: null })
    const tell = (input: object) => runSuperTool({ supabase: db as never, shop: { id: "shop", timezone: "America/Los_Angeles" } as never, ownerId: "o" }, {} as never, "remember", input)
    expect(JSON.parse((await tell(RULE)).content)).toMatchObject({ waiting_for_your_ok: RULE.lesson })
    expect(m.rpc.mock.calls.map((c) => c[0])).toEqual(["create_reviewed_memory_candidate"])
    expect(JSON.parse((await tell({ title: "Deal", lesson: "Give everyone 10% off." })).content).blocked).toBeTruthy()
  })
})

describe("using what it learned", () => {
  const notes = [row("House rule: Ask for photos", RULE.lesson), row("Weather", "If it rains we move the job for free."), row("Hours", "Open until 6pm."), row("Deposit", "We take $100.")]
  it("puts approved rules in the prompt, and adds nothing when there are none", () => {
    expect(houseRules(notes as never)).toContain(RULE.lesson)
    expect(houseRules(notes.slice(1) as never)).toBeNull()
  })
  it("never lets a note become a price or a time the customer agent may offer", () => {
    const text = shopNotes(notes as never)!
    expect(text).toContain("If it rains")
    expect(text).not.toMatch(/6pm|\$100|photo/)
  })
  it("still finds an answer when search by meaning is down", async () => {
    m.rows = notes
    expect((await searchShopKnowledge(db as never, "shop", "what happens if it rains?")).map((k) => k.source_name)).toEqual(["Weather"])
    expect(await searchShopKnowledge(db as never, "shop", "do you wrap boats?")).toEqual([])
  })
  it("keeps names of people out of shop rules", () => {
    expect(lessonAllowed({ title: "Samples", lesson: "Offer to show coating samples." }, "Sam Carter")).toBe(true)
  })
})
