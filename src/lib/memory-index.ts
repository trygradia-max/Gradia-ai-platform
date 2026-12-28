/**
 * Makes saved conversations findable by meaning when they weren't indexed as they were saved: the search provider was
 * down or refused the key, or the row was written by the database (team notes, records). Runs with the five-minute job.
 * Reading and searching never depend on it, and a row that is already indexed is never touched.
 */
import type { SupabaseClient } from "@supabase/supabase-js"

import { EMBEDDING_MODEL, embedTexts } from "@/lib/embeddings"
import { eachLimit } from "@/lib/scale"

/** One provider call's worth. A long backlog clears over several runs, newest first. */
const BATCH = 100

export async function indexMissedConversations(
  supabase: SupabaseClient,
  embed: (texts: string[]) => Promise<number[][]> = embedTexts
): Promise<{ indexed: number; failed: number }> {
  const { data, error } = await supabase
    .from("interactions")
    .select("id, shop_id, content")
    .is("embedding", null)
    // Held messages were kept away from the AI on purpose.
    .is("metadata->>boundary_hold_key", null)
    .order("occurred_at", { ascending: false })
    .limit(BATCH)
  if (error) throw new Error(error.message)
  // A blank would shift every vector after it onto the wrong conversation.
  const rows = ((data as { id: string; shop_id: string; content: string }[] | null) ?? []).filter((r) => r.content.trim() !== "")
  if (rows.length === 0) return { indexed: 0, failed: 0 }

  const vectors = await embed(rows.map((r) => r.content))
  if (vectors.length !== rows.length) throw new Error("The search provider returned a different number of results")

  let indexed = 0
  await eachLimit(rows.map((r, i) => ({ id: r.id, shopId: r.shop_id, embedding: vectors[i] })), 8, async ({ id, shopId, embedding }) => {
    // Only while it is still not indexed.
    const saved = await supabase.from("interactions").update({ embedding, embedding_model: EMBEDDING_MODEL }).eq("shop_id", shopId).eq("id", id).is("embedding", null).select("id")
    if (!saved.error && saved.data?.length) indexed++
  })
  return { indexed, failed: rows.length - indexed }
}
