import { describe, expect, it, vi } from "vitest"

import { indexMissedConversations } from "@/lib/memory-index"

function db(rows: { id: string; shop_id?: string; content: string }[], failing: string[] = []) {
  const saved: Record<string, unknown>[] = []
  const filters: unknown[][] = []
  const from = () => {
    const q: Record<string, unknown> = {}
    let values: Record<string, unknown> | null = null
    const where: Record<string, unknown> = {}
    q.select = () => q
    q.is = (...a: unknown[]) => (filters.push(a), q)
    q.order = q.limit = () => q
    q.eq = (k: string, v: unknown) => ((where[k] = v), q)
    q.update = (v: Record<string, unknown>) => ((values = v), q)
    q.then = (done: (r: unknown) => unknown) => {
      if (!values) return done({ data: rows.map((r) => ({ shop_id: "s", ...r })), error: null })
      if (failing.includes(String(where.id))) return done({ data: null, error: { message: "x" } })
      saved.push({ ...where, ...values })
      return done({ data: [{ id: where.id }], error: null })
    }
    return q
  }
  return { client: { from } as never, saved, filters }
}

describe("conversations that weren't indexed when they were saved", () => {
  it("gives each one its own vector, inside its own shop, and leaves blanks and held messages alone", async () => {
    const { client, saved, filters } = db([{ id: "a", content: "Do you do PPF?" }, { id: "blank", content: "  " }, { id: "b", shop_id: "t", content: "Rock chips on my hood" }])
    const embed = vi.fn(async (texts: string[]) => texts.map((_, i) => [i + 1]))
    expect(await indexMissedConversations(client, embed)).toEqual({ indexed: 2, failed: 0 })
    expect(embed).toHaveBeenCalledWith(["Do you do PPF?", "Rock chips on my hood"])
    expect(saved).toEqual([expect.objectContaining({ id: "a", shop_id: "s", embedding: [1] }), expect.objectContaining({ id: "b", shop_id: "t", embedding: [2] })])
    expect(filters).toContainEqual(["embedding", null])
    expect(filters).toContainEqual(["metadata->>boundary_hold_key", null])
  })
  it("pays for nothing when there is nothing to do, and writes nothing on a bad answer", async () => {
    const embed = vi.fn(async () => [[1]])
    expect(await indexMissedConversations(db([]).client, embed)).toEqual({ indexed: 0, failed: 0 })
    expect(embed).not.toHaveBeenCalled()
    const two = db([{ id: "a", content: "one" }, { id: "b", content: "two" }])
    await expect(indexMissedConversations(two.client, embed)).rejects.toThrow("different number")
    expect(two.saved).toEqual([])
  })
  it("counts a row that wouldn't save, and still does the others", async () => {
    const { client, saved } = db([{ id: "a", content: "one" }, { id: "b", content: "two" }], ["a"])
    expect(await indexMissedConversations(client, async (t) => t.map(() => [1]))).toEqual({ indexed: 1, failed: 1 })
    expect(saved).toHaveLength(1)
  })
})
