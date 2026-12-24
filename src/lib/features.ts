/**
 * Feature-flag spine — the single source of truth for what ships in the MVP.
 *
 * Per GRADIA_MVP_PLAN.md §7 / MVP_GATING_PLAN.md: gate, don't delete. Anything
 * set to `false` is intentionally dormant — flip it to `true` to bring the
 * surface back with no other code change.
 *
 * Safety note: `paywall` went live once the full Phase 3 loop landed — Stripe
 * Checkout + webhook lifecycle, the (dashboard) layout gate, metering,
 * fail-closed at credit_limit, and the 'free' default for new signups
 * (20260609 migration). Pre-existing shops are grandfathered plan='active',
 * so enabling it cannot lock out the pilot. Requires STRIPE_SECRET_KEY
 * and STRIPE_WEBHOOK_SECRET in the deploy environment.
 * `freeformPlanner` was enabled in Phase 2 once its executor + guardrails
 * (HITL staging, audience cap, cooldown, opt-out, dry-run preview) landed.
 */
/**
 * P0-004 rollout control. Only the exact string "true" (whitespace-trimmed)
 * enables conflict enforcement; false, missing, malformed, or unknown values
 * disable it — a typo can only leave the feature OFF, never turn it on.
 */
export function readConflictEnforcementEnv(
  value: string | undefined | null
): boolean {
  return typeof value === "string" && value.trim() === "true"
}

export const FEATURES = {
  /**
   * The conversation agent: Gradia answers every message in an open conversation, using
   * the customer's history, and puts one card in Approvals. Off until its quality test
   * passes with a live model (eval/conversation-agent.eval.test.ts). Exact "true" only.
   */
  get conversationAgent(): boolean {
    return process.env.GRADIA_CONVERSATION_AGENT?.trim() === "true"
  },
  /**
   * Ask Gradia is told the shop's own clock instead of UTC, so "Saturday at 3" is 3 at the
   * shop. A prompt change, so it waits for its live test (eval/owner-agent-time.eval.test.ts).
   */
  get shopClockInChat(): boolean {
    return process.env.GRADIA_SHOP_CLOCK?.trim() === "true"
  },
  /**
   * Ask Gradia as the Super Agent: it sees jobs, prices, quotes, the team and what needs the owner, and
   * can prepare quotes and booking changes. New tools and instructions, so it waits for its live test
   * (eval/super-agent.eval.test.ts). Exact "true" only.
   */
  get superAgent(): boolean {
    return process.env.GRADIA_SUPER_AGENT?.trim() === "true"
  },
  /**
   * Setup can read a shop's website or a photo of its price list into a menu to check. A new prompt, so it waits for
   * its live test (eval/menu-reader.eval.test.ts). Pasting a price list works without it. Exact "true" only.
   */
  get menuReader(): boolean {
    return process.env.GRADIA_MENU_READER?.trim() === "true"
  },
  /** Whether an owner can buy or change a package. Exact "true" only, so real cards wait for the founder's yes. */
  get checkout(): boolean {
    return process.env.GRADIA_CHECKOUT?.trim() === "true"
  },
  /** Letting a shop connect its own AI. Gradia is built in and ready to use, so it is hidden. */
  ownAssistant: false,
  /**
   * Whether a new shop must write, test and activate its own agent to finish setup. Gradia
   * comes ready to use, so it doesn't: Setup asks for follow-ups instead. The builder stays
   * where it is for a shop that already uses it.
   */
  ownerBuildsAgents: false,
  agents: {
    voice: true,
    chat: true, // the agentic runtime; catalog entry lights up in Phase 2
    email: true,
    sms: true,
    booking: true,
    memory: true,
    billing: false, // hidden
  },
  integrations: {
    calendar: true,
    crm: true, // Jobber
    email: true,
    sms: true,
    payments: false, // Stripe Connect customer billing — hidden
  },
  whisper: true,
  agenticMode: true, // campaign drafting via the box; the SELF-SERVE scheduled
  // -agent builder surface is gated by workflowBuilder below (FOCUS spec §1)
  freeformPlanner: true, // Phase 2 — executor + guardrails landed
  biChat: true, // Ask Gradia engine — kept; the standalone page is gated below
  workflowBuilder: false, // FOCUS spec §1: hide self-serve scheduled-agent builder for alpha
  askGradiaPage: true, // Ask Gradia surface inside /conversations (/chat is a redirect)
  paywall: true, // Phase 3 — subscription gate + metering live
  customerRecovery: true, // import→extract pipeline surfaced as "Import your customers";
  // review queue + acceptance shipped — verify a CSV import end-to-end before prod deploy
  noShowLadder: true, // NEXT-2 — confirm-by-text + backfill nudge around
  // appointments. Sends are HITL-staged like the reminder; flag for easy disable.
  /**
   * P0-004 — availability checks on every booking/reschedule/block-time path
   * (D-015 hard-block automatic, D-016 documented HITL override). Off =
   * P0-003 service dormant, all paths behave as before.
   *
   * Unlike the constants above, this is an OPERATIONAL rollout flag, driven
   * by NEXT_PUBLIC_GRADIA_CONFLICT_ENFORCEMENT so Preview and Production can
   * differ in Vercel (Preview "true", Production "false" until rollout).
   * Default OFF when unset; only the exact value "true" enables it. Next.js
   * inlines NEXT_PUBLIC_* values at build time, so changing the Vercel
   * variable takes effect only on the next deployment (redeploy to apply).
   */
  get conflictEnforcement(): boolean {
    return readConflictEnforcementEnv(
      process.env.NEXT_PUBLIC_GRADIA_CONFLICT_ENFORCEMENT
    )
  },
} as const

export type AgentId = keyof typeof FEATURES.agents
export type IntegrationId = keyof typeof FEATURES.integrations

export const agentEnabled = (id: string): boolean =>
  (FEATURES.agents as Record<string, boolean>)[id] ?? false

export const integrationEnabled = (id: string): boolean =>
  (FEATURES.integrations as Record<string, boolean>)[id] ?? false
