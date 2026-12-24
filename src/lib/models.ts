/**
 * Every AI model Gradia uses, in one place (founder, 2026-12-24). Gradia owns the shop's records, rules and
 * workflows; the model is a part that can be swapped as better ones come out.
 *
 * To try a new one: set its variable and run `npm run scorecard`. It becomes the default here only with its
 * score written in `docs/model-scorecard.json`; `eval/models.test.ts` refuses a default that isn't listed there.
 */
const DEFAULTS = {
  /** Sorting messages, short replies, pulling details out of text. Runs most often. */
  fast: "claude-haiku-4-5-20251001",
  /** Ask Gradia, planning, and checking another model's draft. */
  smart: "claude-sonnet-4-6",
  /** Speaking on a live call, through the voice provider. */
  calls: "gpt-4o-mini",
  /** Reading a finished call. Its version is stored with every result. */
  callReader: "claude-haiku-5-5",
  /** Search by meaning. Changing it means re-reading everything already saved, so it has no variable. */
  search: "text-embedding-3-small",
} as const

export type ModelRole = keyof typeof DEFAULTS
export const MODEL_DEFAULTS: Record<ModelRole, string> = DEFAULTS

/** The older name for the smart one still works. */
const VARIABLES: Partial<Record<ModelRole, readonly string[]>> = {
  fast: ["GRADIA_MODEL_FAST"],
  smart: ["GRADIA_MODEL_SMART", "GRADIA_LLM_MODEL"],
  calls: ["GRADIA_MODEL_CALLS"],
}

export function modelFor(role: ModelRole, env: Record<string, string | undefined> = process.env): string {
  for (const name of VARIABLES[role] ?? []) {
    const chosen = env[name]?.trim()
    if (chosen) return chosen
  }
  return DEFAULTS[role]
}

const SERIES_4 = /^claude-(haiku|sonnet|opus)-4\b/

/**
 * How much a model varies its wording. Models from the 5 series on refuse the setting outright, so it is only sent to
 * the ones that take it. Found by the scorecard: every short task failed on the newer models because of it.
 */
export const withTemperature = (model: string, temperature: number): { temperature?: number } =>
  SERIES_4.test(model) ? { temperature } : {}

/**
 * Newer models think before they answer, and that counts against the limit. Without room for it a short answer is cut
 * off before it starts.
 */
export const roomToThink = (model: string, answerTokens: number): number => (SERIES_4.test(model) ? answerTokens : answerTokens + 1_536)

/** The larger newer models refuse to be made to use a tool, so they're asked to and the caller checks that they did. */
export const mustUse = (model: string, tool: string): { type: "tool"; name: string } | { type: "auto" } =>
  SERIES_4.test(model) || model.startsWith("claude-haiku-") ? { type: "tool", name: tool } : { type: "auto" }
