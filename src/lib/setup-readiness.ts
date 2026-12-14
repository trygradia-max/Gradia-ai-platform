import { callSwitch, type CallSwitchView } from "@/lib/operating-home"
import type { ChannelKey, ChannelReadiness } from "@/lib/channel-readiness"
import { connectionStatus, type IntegrationAvailability } from "@/lib/data/connections"
import { hasPackage2 } from "@/lib/entitlements"
import { buildIntakeSources, type IntakeSource, type IntakeSourceEvidence } from "@/lib/intake-sources"
import type { StartingPointDto } from "@/lib/onboarding-baseline/dto"
import { formatShortDate, resolveTimeZone } from "@/lib/shop-day"
import { readShopTimeZone } from "@/lib/shop-time-zone"
import { STRINGS } from "@/lib/strings"
import type { ShopRow } from "@/lib/types/database"
import { hasCustomWorkingHours } from "@/lib/working-hours"

/**
 * Setup readiness, derived from rows the backend already holds. Three claims are
 * kept apart and never promoted into one another:
 *
 *   configured  the owner's details or credentials are on file
 *   test-ready  a test could be placed, or one was placed (its outcome is not stored)
 *   live        a switch the backend owns is on, and its own gate still passes
 *
 * None of these is proof that a provider is active or that anything was delivered.
 * A source that could not be read is `unknown`: not done, not missing.
 */

const T = STRINGS.pages.setup

export type SetupState =
  | "complete"
  | "in_review"
  | "test_ready"
  | "needs_you"
  | "attention"
  | "not_started"
  | "locked"
  | "unavailable"
  | "unknown"

export type SetupStepId =
  | "profile" | "hours_services" | "greeting" | "starting_point"
  | "phone_number" | "calendar" | "texting"
  | "test_call" | "go_live"

export type SetupStep = {
  id: SetupStepId
  title: string
  detail: string
  state: SetupState
  badge: string
  /** What is in the way and the one place to act. Null once complete. */
  hold: { body: string; action: string; href: string } | null
}

export type SetupGroup = { id: "basics" | "connections" | "proof"; title: string; steps: SetupStep[]; complete: number }

export type TestReadiness = {
  state: "ready" | "not_ready" | "unknown"
  missing: string[]
  lastRun: string
}

export type SetupReadiness = {
  groups: SetupGroup[]
  complete: number
  total: number
  unknown: number
  /** First step the owner can act on; carrier review alone is not actionable work. */
  next: SetupStep | null
  /** The step drawn open: what is holding setup up right now. */
  current: SetupStepId | null
  /** Where inquiries come from. Not steps: one source is enough to start. */
  sources: IntakeSource[]
  optional: { key: "email"; title: string; label: string; detail: string; href: string }[]
  test: TestReadiness
  live: { calls: CallSwitchView; callsDetail: string; messagesDetail: string }
}

export type SetupShop = Pick<
  ShopRow,
  | "name" | "location" | "timezone" | "settings" | "voice_config" | "plan" | "voice_addon" | "voice_live" | "vapi_stale"
  | "voice_test_called_at" | "vapi_assistant_id" | "vapi_phone_number_id" | "twilio_phone_number" | "gradia_number_e164"
  | "aurinko_access_token_enc" | "aurinko_account_id"
>

export type SetupFacts = {
  shop: SetupShop
  /** Active services on the menu; null when the read failed. */
  activeServices: number | null
  startingPoint: StartingPointDto
  /** null when readiness could not be read. */
  channels: Record<ChannelKey, ChannelReadiness> | null
  available: IntegrationAvailability
  /** What has arrived from each source; null when it could not be read. */
  intake: IntakeSourceEvidence | null
  /** Supabase-confirmed phone on the signed-in owner. The only test-call destination. */
  ownerPhoneConfirmed: boolean
}

const filled = (v: unknown): boolean => typeof v === "string" && v.trim().length > 0

function step(
  id: SetupStepId,
  state: SetupState,
  detail: string,
  hold: SetupStep["hold"] = null,
  badge: string = T.badge[state]
): SetupStep {
  return { id, title: T.steps[id], detail, state, badge, hold: state === "complete" ? null : hold }
}

function profileStep({ shop }: SetupFacts): SetupStep {
  // The column default is not the owner's choice: only a confirmed zone counts.
  const zoneConfirmed = readShopTimeZone(shop).confirmed
  const missing = ([
    filled(shop.name) ? null : T.profile.name,
    filled(shop.location) ? null : T.profile.location,
    zoneConfirmed ? null : T.profile.timeZone,
  ] as (string | null)[]).filter((m): m is string => m !== null)
  if (missing.length === 0) return step("profile", "complete", T.profile.done)
  const zoneOnly = missing.length === 1 && !zoneConfirmed
  return step("profile", "needs_you", T.profile.missing(missing.join(", ")), {
    body: T.profile.hold,
    action: zoneOnly ? T.profile.timeZoneAction : T.profile.action,
    href: zoneOnly ? "/settings#time-zone" : "/onboarding?step=1",
  })
}

function hoursServicesStep({ shop, activeServices }: SetupFacts): SetupStep {
  const hours = hasCustomWorkingHours(shop.settings)
  if (activeServices === null) {
    return step("hours_services", "unknown", T.hours.unknown, { body: T.unknownHold, action: T.hours.servicesAction, href: "/settings#services" })
  }
  if (hours && activeServices > 0) return step("hours_services", "complete", T.hours.done(activeServices))
  return step(
    "hours_services",
    hours || activeServices > 0 ? "needs_you" : "not_started",
    !hours && activeServices === 0 ? T.hours.none : hours ? T.hours.noServices : T.hours.noHours(activeServices),
    hours
      ? { body: T.hours.hold, action: T.hours.servicesAction, href: "/settings#services" }
      : { body: T.hours.hold, action: T.hours.hoursAction, href: "/settings#hours" }
  )
}

function greetingStep({ shop }: SetupFacts): SetupStep {
  const greeting = filled(shop.voice_config?.greeting)
  const tone = filled(shop.voice_config?.tone)
  if (greeting && tone) return step("greeting", "complete", T.greeting.done)
  return step(
    "greeting",
    greeting || tone ? "needs_you" : "not_started",
    greeting ? T.greeting.noTone : tone ? T.greeting.noGreeting : T.greeting.none,
    { body: T.greeting.hold, action: T.greeting.action, href: "/settings#voice" }
  )
}

function startingPointStep({ startingPoint: dto }: SetupFacts): SetupStep {
  const hold = { body: T.startingPoint.hold, action: T.startingPoint.action, href: "/starting-point" }
  switch (dto.status) {
    case "ready":
      return step("starting_point", "complete", T.startingPoint.done(dto.revision))
    case "not_started":
      return dto.draft
        ? step("starting_point", "needs_you", T.startingPoint.draft, hold)
        : step("starting_point", "not_started", T.startingPoint.none, hold)
    default:
      return step("starting_point", "unknown", T.startingPoint.unknown, { ...hold, body: T.unknownHold })
  }
}

function phoneStep({ shop, available }: SetupFacts): SetupStep {
  if (filled(shop.twilio_phone_number)) return step("phone_number", "complete", T.phone.done, null, T.badgeOnFile)
  if (!available.sms) return step("phone_number", "unavailable", T.phone.unavailable, { body: T.unavailableHold, action: T.openSettings, href: "/settings#sms" })
  return step("phone_number", "not_started", T.phone.none, { body: T.phone.hold, action: T.phone.action, href: "/settings#sms" })
}

function calendarStep({ shop, available }: SetupFacts): SetupStep {
  if (connectionStatus(shop).calendar.connected) return step("calendar", "complete", T.calendar.done, null, T.badgeOnFile)
  if (!available.calendar) return step("calendar", "unavailable", T.calendar.unavailable, { body: T.unavailableHold, action: T.openSettings, href: "/settings#email" })
  return step("calendar", "not_started", T.calendar.none, { body: T.calendar.hold, action: T.calendar.action, href: "/settings#email" })
}

function textingStep({ channels }: SetupFacts): SetupStep {
  const href = "/settings#sms"
  if (!channels) return step("texting", "unknown", T.texting.unknown, { body: T.unknownHold, action: T.texting.action, href })
  const { state, message, reasons } = channels.texting
  const hold = (body: string) => ({ body, action: T.texting.action, href })
  switch (state) {
    case "ready":
      return step("texting", "complete", T.texting.done, null, T.badgeApproved)
    case "in_progress":
      return step("texting", "in_review", reasons.includes("registration_check_overdue") ? T.texting.overdue : T.texting.review, hold(message))
    case "limited":
    case "ready_to_test":
      // The owner's word, not a check Gradia made: never complete.
      return step("texting", "test_ready", T.texting.ownerWord, hold(message))
    case "action_needed":
      return step(
        "texting",
        reasons.includes("registration_rejected") || reasons.includes("registration_suspended") ? "attention" : "needs_you",
        T.texting.needed,
        hold(message)
      )
    case "unavailable":
      return step("texting", "unavailable", T.texting.unavailable, hold(T.unavailableHold))
    case "not_set_up":
      return step("texting", "not_started", T.texting.none, hold(message))
  }
}

export function testReadiness({ shop, channels, ownerPhoneConfirmed }: SetupFacts): TestReadiness {
  const missing = ([
    filled(shop.gradia_number_e164) && filled(shop.vapi_phone_number_id) ? null : T.test.missing.number,
    filled(shop.vapi_assistant_id) && !shop.vapi_stale ? null : T.test.missing.assistant,
    hasPackage2(shop) ? null : T.test.missing.addon,
    ownerPhoneConfirmed ? null : T.test.missing.phone,
  ] as (string | null)[]).filter((m): m is string => m !== null)
  if (channels?.calls.state === "unavailable") missing.unshift(T.test.missing.deployment)
  return {
    state: missing.length > 0 ? "not_ready" : channels ? "ready" : "unknown",
    missing,
    lastRun: shop.voice_test_called_at
      ? T.test.placed(formatShortDate(shop.voice_test_called_at, resolveTimeZone(shop.timezone).zone))
      : T.test.never,
  }
}

function testCallStep(facts: SetupFacts, test: TestReadiness): SetupStep {
  // The stored stamp says a call was placed. Nobody recorded whether it was answered or went well.
  if (facts.shop.voice_test_called_at) return step("test_call", "complete", test.lastRun, null, T.badgePlaced)
  const hold = { action: T.test.action, href: "/settings#voice" }
  if (test.state === "ready") return step("test_call", "test_ready", T.test.readyDetail, { body: T.test.readyHold, ...hold }, T.badgeNotRun)
  if (test.state === "unknown") return step("test_call", "unknown", T.test.unknownDetail, { body: T.unknownHold, ...hold })
  return step("test_call", "locked", T.test.notReadyDetail, { body: T.test.needs(test.missing.join(", ")), ...hold }, T.badgeNotRun)
}

function goLiveStep(calls: CallSwitchView, channels: SetupFacts["channels"]): SetupStep {
  const hold = (body: string) => ({ body, action: T.live.action, href: "/settings#voice" })
  if (calls === "on") return step("go_live", "complete", T.live.onDetail, null, T.badgeSwitchedOn)
  if (calls === "on_incomplete") return step("go_live", "attention", T.live.incompleteDetail, hold(channels?.calls.message ?? T.unknownHold))
  if (!channels) return step("go_live", "unknown", T.live.unknownDetail, hold(T.unknownHold))
  if (channels.calls.state === "unavailable") return step("go_live", "unavailable", T.live.unavailableDetail, hold(T.unavailableHold))
  return channels.calls.state === "ready"
    ? step("go_live", "needs_you", T.live.readyDetail, hold(T.live.readyHold), T.badgeYourReview)
    : step("go_live", "locked", T.live.lockedDetail, hold(channels.calls.message))
}

const ACTIONABLE: ReadonlySet<SetupState> = new Set(["attention", "needs_you", "not_started", "test_ready"])

export function buildSetupReadiness(facts: SetupFacts): SetupReadiness {
  const { shop, channels } = facts
  const calls = callSwitch(shop, channels?.calls ?? null)
  const test = testReadiness(facts)
  const group = (id: SetupGroup["id"], steps: SetupStep[]): SetupGroup => ({
    id,
    title: T.groups[id],
    steps,
    complete: steps.filter((s) => s.state === "complete").length,
  })
  const groups = [
    group("basics", [profileStep(facts), hoursServicesStep(facts), greetingStep(facts), startingPointStep(facts)]),
    group("connections", [phoneStep(facts), calendarStep(facts), textingStep(facts)]),
    group("proof", [testCallStep(facts, test), goLiveStep(calls, channels)]),
  ]
  const steps = groups.flatMap((g) => g.steps)
  const next = steps.find((s) => ACTIONABLE.has(s.state)) ?? null
  const blocked = next ?? steps.find((s) => s.state !== "complete") ?? null

  return {
    groups,
    complete: steps.filter((s) => s.state === "complete").length,
    total: steps.length,
    unknown: steps.filter((s) => s.state === "unknown").length,
    next,
    current: blocked?.id ?? null,
    sources: buildIntakeSources({ evidence: facts.intake, channels, zone: resolveTimeZone(shop.timezone).zone }),
    optional: (["email"] as const).map((key) => ({
      key,
      title: T.optional[key],
      href: "/settings#email",
      label: channels ? T.channelState[channels[key].state] : T.badge.unknown,
      detail: channels ? channels[key].message : T.optionalUnknown,
    })),
    test,
    live: {
      calls,
      callsDetail:
        calls === "on" ? T.live.callsOn
        : calls === "on_incomplete" ? T.live.callsIncomplete
        : calls === "unknown" ? T.live.callsUnknown
        : shop.voice_test_called_at ? T.live.callsOff : T.live.callsWaiting,
      messagesDetail: !channels ? T.live.messagesUnknown : T.live.messages[channels.texting.state],
    },
  }
}
