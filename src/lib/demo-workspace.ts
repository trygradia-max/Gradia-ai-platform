import type { ChannelKey, ChannelReadiness } from "@/lib/channel-readiness"
import type { IntakeSourceEvidence } from "@/lib/intake-sources"
import { formatShortDate } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"

/**
 * What in a demo workspace is real, simulated, blocked or not set up.
 *
 * Evidence only. A line is "Real" when a real request or message arrived through that
 * path; a setting, a connected account or a seeded row never makes it Real. The only
 * "Simulated" line is the demo kit's own sample conversation, because that is the one
 * thing here that never travelled over a channel. Nothing is inferred from a name or a
 * "(Demo)" label: the markers are the seed's own rows (`source = demo`, `smoke` metadata).
 */

const T = STRINGS.demoWorkspace

export type DemoLabel = keyof typeof T.labels
export type DemoChannelRow = { id: "website" | "texts" | "calls" | "meta" | "sample"; title: string; label: DemoLabel; detail: string }

/** The demo kit's rows in this shop, read under the owner's session. Null: could not be read. */
export type DemoFootprint = { customers: number; sampleMessages: number }

const fromReadiness = (c: ChannelReadiness | undefined, waiting: string): { label: DemoLabel; detail: string } => {
  if (!c) return { label: "not_configured", detail: T.detail.notSetUp }
  switch (c.state) {
    case "unavailable": return { label: "blocked", detail: T.detail.unavailable }
    case "not_set_up": return { label: "not_configured", detail: T.detail.notSetUp }
    case "action_needed": return { label: "blocked", detail: T.detail.needsAction }
    case "in_progress": return { label: "blocked", detail: c.message }
    default: return { label: "waiting", detail: waiting }
  }
}

export function demoWorkspaceRows(facts: {
  footprint: DemoFootprint | null
  evidence: IntakeSourceEvidence | null
  channels: Record<ChannelKey, ChannelReadiness> | null
  zone: string
}): DemoChannelRow[] | null {
  // Not a demo workspace: nothing is shown, so nothing can be mislabelled.
  if (!facts.footprint || (facts.footprint.customers === 0 && facts.footprint.sampleMessages === 0)) return null
  const { evidence, channels, zone } = facts
  const row = (id: DemoChannelRow["id"], label: DemoLabel, detail: string): DemoChannelRow => ({ id, title: T.rows[id], label, detail })

  let website: DemoChannelRow
  if (!evidence) website = row("website", "not_configured", T.detail.websiteUnknown)
  else if (evidence.website.forms === 0) website = row("website", "not_configured", T.detail.websiteNone)
  else if (evidence.website.enabled === 0) website = row("website", "blocked", T.detail.websiteOff)
  else if (evidence.website.received > 0 && evidence.website.last_inquiry_at) {
    website = row("website", "real", T.detail.websiteReal(formatShortDate(evidence.website.last_inquiry_at, zone)))
  } else website = row("website", "waiting", T.detail.websiteWaiting)

  const texting = channels?.texting
  let texts: DemoChannelRow
  if (evidence?.last_text_at && texting) {
    const held = texting.state === "action_needed" || texting.state === "in_progress"
    texts = row("texts", "real", held ? T.detail.textsHeld : T.detail.textsReal(formatShortDate(evidence.last_text_at, zone)))
  } else {
    const r = fromReadiness(texting, T.detail.textsWaiting)
    texts = row("texts", r.label, r.detail)
  }

  // A call is never evidence here: no route hands a live call to a demo workspace.
  const calls = fromReadiness(channels?.calls, T.detail.callsNever)
  const meta = channels?.meta
  const metaRow = meta?.state === "ready" ? row("meta", "real", T.detail.metaReal) : (({ label, detail }) => row("meta", label, detail))(fromReadiness(meta, T.detail.waiting))

  const rows = [website, texts, row("calls", calls.label, calls.detail), metaRow]
  if (facts.footprint.sampleMessages > 0) rows.push(row("sample", "simulated", T.detail.sample(facts.footprint.sampleMessages)))
  return rows
}
