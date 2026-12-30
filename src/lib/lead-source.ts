import { STRINGS } from "@/lib/strings"

const NAMES: Readonly<Record<string, string>> = STRINGS.pages.customers.leadSource.names

/**
 * Where a lead came from, in plain words. A code this file does not know is shown as
 * words, never as a code; an imported lead keeps whatever the owner's own file said.
 * Null when nothing was recorded: no screen may guess a channel.
 */
export function leadSourceLabel(source: string | null | undefined): string | null {
  const value = source?.trim()
  if (!value) return null
  if (Object.hasOwn(NAMES, value)) return NAMES[value]
  if (!/^[a-z]+(_[a-z]+)+$/.test(value)) return value
  const words = value.replace(/_/g, " ")
  return words[0].toUpperCase() + words.slice(1)
}

/** The request already says which software sent it ("Came from OrbisX"), so naming the form it arrived through would contradict it. */
export function namesItsSource(request: string | null | undefined): boolean {
  return /^Came from \S.*$/.test((request ?? "").trimEnd().split("\n").at(-1) ?? "")
}

const CAPTURED = new Set(["sms", "voice", "email", "owner_agent", "whisper", "mcp"])

/** What an approved proposal may record on the lead it creates. Anything else says nothing about the person. */
export function capturedLeadSource(payload: Record<string, unknown>): string | null {
  return typeof payload.source === "string" && CAPTURED.has(payload.source) ? payload.source : null
}
