import { z } from "zod"

import type { ChannelKey, ChannelReadiness, ReadinessState } from "@/lib/channel-readiness"
import type { SetupState } from "@/lib/setup-readiness"
import { formatShortDate } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"

/**
 * Where inquiries come from, and what has been shown to work for each one. Only a real
 * inquiry makes a source "Receiving": a setting, a connected account or Gradia's own
 * test never does. A source that could not be read is unknown, not missing.
 */

const T = STRINGS.pages.setup.sources
const count = z.number().int().nonnegative()

/** `intake_source_evidence`. Form counts cover switched-on forms since their last change. */
export const intakeSourceEvidenceSchema = z.object({
  website: z.object({
    forms: count,
    enabled: count,
    tested: count,
    received: count,
    last_inquiry_at: z.string().nullable(),
  }),
  last_text_at: z.string().nullable(),
  /** Real inquiries with no lead on the board yet. */
  waiting: count,
  next_inquiry_id: z.string().uuid().nullable(),
})
export type IntakeSourceEvidence = z.infer<typeof intakeSourceEvidenceSchema>

export type IntakeSource = {
  id: "website" | "meta" | "texting" | "copilot"
  title: string
  detail: string
  state: SetupState
  badge: string
  action: { label: string; href: string } | null
}

const source = (
  id: IntakeSource["id"],
  state: SetupState,
  detail: string,
  action: IntakeSource["action"] = null
): IntakeSource => ({
  id,
  title: T.names[id],
  detail,
  state,
  badge: state === "complete" ? T.receiving : STRINGS.pages.setup.badge[state],
  action,
})

function website(evidence: IntakeSourceEvidence | null, zone: string): IntakeSource {
  const act = (label: string) => ({ label, href: "/settings?manage=website#website" })
  const W = T.website
  if (!evidence) return source("website", "unknown", T.unknown, act(W.manage))
  const { forms, enabled, tested, received, last_inquiry_at } = evidence.website
  if (forms === 0) return source("website", "not_started", W.none, act(W.setUp))
  if (enabled === 0) return source("website", "needs_you", W.off, act(W.turnOn))
  if (received >= enabled && last_inquiry_at) {
    return source("website", "complete", W.receiving(formatShortDate(last_inquiry_at, zone)), act(W.manage))
  }
  if (received > 0) return source("website", "test_ready", W.partial(received, enabled), act(W.test))
  return source("website", "test_ready", tested >= enabled ? W.tested : W.untested, act(W.test))
}

const META_STATE: Record<ReadinessState, SetupState> = {
  ready: "complete",
  ready_to_test: "test_ready",
  limited: "test_ready",
  action_needed: "attention",
  in_progress: "in_review",
  not_set_up: "not_started",
  unavailable: "unavailable",
}

function meta(channels: Record<ChannelKey, ChannelReadiness> | null): IntakeSource {
  const act = (label: string) => ({ label, href: "/settings#meta" })
  if (!channels) return source("meta", "unknown", T.unknown, act(T.meta.manage))
  const { state, message } = channels.meta
  if (state === "unavailable") return source("meta", "unavailable", STRINGS.pages.setup.unavailableHold)
  return source("meta", META_STATE[state], message, act(state === "not_set_up" ? T.meta.connect : T.meta.manage))
}

function texting(
  evidence: IntakeSourceEvidence | null,
  channels: Record<ChannelKey, ChannelReadiness> | null,
  zone: string
): IntakeSource {
  const act = (label: string) => ({ label, href: "/settings#sms" })
  const X = T.texting
  if (!channels || !evidence) return source("texting", "unknown", T.unknown, act(X.manage))
  const { state } = channels.texting
  if (state === "unavailable") return source("texting", "unavailable", STRINGS.pages.setup.unavailableHold)
  if (state === "not_set_up") return source("texting", "not_started", X.none, act(X.setUp))
  if (!evidence.last_text_at) return source("texting", "test_ready", X.untested, act(X.manage))
  // Receiving and replying are separate: carrier registration holds replies only.
  const held = state === "action_needed" || state === "in_progress" ? ` ${X.held}` : ""
  return source("texting", "complete", X.receiving(formatShortDate(evidence.last_text_at, zone)) + held, act(X.manage))
}

export function buildIntakeSources(facts: {
  evidence: IntakeSourceEvidence | null
  channels: Record<ChannelKey, ChannelReadiness> | null
  zone: string
}): IntakeSource[] {
  return [
    website(facts.evidence, facts.zone),
    meta(facts.channels),
    texting(facts.evidence, facts.channels, facts.zone),
    // No route hands a live call to Call Copilot. The change that adds one must change this row.
    source("copilot", "unavailable", T.copilot),
  ]
}
