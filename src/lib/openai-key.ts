/**
 * The OpenAI key, for searching past conversations and reading voice notes (server-only).
 * Vercel holds the working key as OPENAIAPIKEY (founder, 2026-12-28). OPENAI_API_KEY still works when that one isn't set.
 */
export const hasOpenaiKey = (): boolean => Boolean(process.env.OPENAIAPIKEY?.trim() || process.env.OPENAI_API_KEY?.trim())

export function openaiKey(): string {
  const key = process.env.OPENAIAPIKEY?.trim() || process.env.OPENAI_API_KEY?.trim()
  if (!key) throw new Error("OPENAI_API_KEY is not configured")
  return key
}
