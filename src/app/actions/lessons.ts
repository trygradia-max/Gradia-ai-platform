"use server"

import { revalidatePath } from "next/cache"

import { checkFeatureAccess, loadShopCreditFields } from "@/lib/credits"
import { addShopKnowledge, publishMemoryRevision, reviewMemoryRevision } from "@/lib/knowledge"
import { LESSON_PREFIX, lessonAllowed, lessonSchema, suggestLesson, type Lesson, type LessonEdit } from "@/lib/lessons"
import { checkRateLimit } from "@/lib/rate-limit"
import { requireShop, requireUser } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import { markVoiceStale } from "@/lib/voice-provider"

/** Runs after an edited message is approved. Never blocks or changes that approval. */
export async function suggestLessonFromEdit(edit: LessonEdit): Promise<Lesson | null> {
  await requireUser()
  const shop = await requireShop()
  const supabase = await createClient()
  const credit = await loadShopCreditFields(supabase, shop.id)
  if (!credit || !(await checkFeatureAccess(supabase, credit)).ok) return null
  if (!(await checkRateLimit(shop.id, "lesson")).allowed) return null
  if (typeof edit?.before !== "string" || typeof edit.after !== "string") return null
  return suggestLesson({ before: edit.before, after: edit.after, customerName: typeof edit.customerName === "string" ? edit.customerName : null })
}

/** The owner's tap is the review and the publication. The database checks that they own the shop. */
export async function rememberLesson(input: Lesson): Promise<{ ok: true } | { ok: false; error: string }> {
  const T = STRINGS.pages.approvals.lesson
  await requireUser()
  const shop = await requireShop()
  const parsed = lessonSchema.safeParse(input)
  if (!parsed.success || !lessonAllowed(parsed.data)) return { ok: false, error: T.notAllowed }
  const supabase = await createClient()
  const saved = await addShopKnowledge(supabase, shop.id, { sourceName: `${LESSON_PREFIX}${parsed.data.title}`, content: parsed.data.lesson })
  if (!saved.ok) return { ok: false, error: T.failed }
  const reviewed = await reviewMemoryRevision(supabase, shop.id, saved.id, saved.revision)
  if (!reviewed.ok) return { ok: false, error: T.waiting }
  const published = await publishMemoryRevision(supabase, shop.id, saved.id, saved.revision, null)
  if (!published.ok) return { ok: false, error: T.waiting }
  await markVoiceStale(supabase, shop.id)
  revalidatePath("/settings")
  return { ok: true }
}
