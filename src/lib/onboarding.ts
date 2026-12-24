/**
 * First-run setup, with an explicit saved place (founder, 2026-12-24: fill it in for them, they check it).
 * Your business → Your calendar → Your prices → Your hours → Your customers → Your leads.
 *
 * Step ids are stable persisted values, NOT positions. 1 business, 5 calendar, 8 prices, 9 hours,
 * 6 customers and 7 leads are the setup. 2 number, 3 help and 4 Starting point
 * were part of an earlier order: they still open from a direct link and otherwise
 * wait on the Setup page. Display order is `WIZARD_STEP_ORDER`.
 */

import { describeA2pRegistration, type A2pNextAction, type A2pRegistrationState } from "@/lib/a2p-state"
import type { A2pRegistrationStatus } from "@/lib/types/database"
import type { ShopRow } from "@/lib/types/database"
import type { AutonomyMode } from "@/lib/autonomy"

export type WizardStep = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9

/** The order owners see. The calendar comes first because Gradia learns the hours and job lengths from it. */
export const WIZARD_STEP_ORDER: readonly WizardStep[] = [1, 5, 8, 9, 6, 7]
/** Importing customers needs an active package. Without one that step would be a dead end, so it isn't shown. */
export const wizardSteps = (canImport: boolean): readonly WizardStep[] => (canImport ? WIZARD_STEP_ORDER : WIZARD_STEP_ORDER.filter((s) => s !== 6))

/** Link names for the newer steps. The numbers 5 and 6 already mean something in older links. */
const NAMED_STEPS: Record<string, WizardStep> = { calendar: 5, prices: 8, hours: 9, customers: 6, leads: 7 }
export type BusinessKind = "detailing" | "general"

type WizardShopFields = Partial<Pick<ShopRow, "settings">>

export function readBusinessKind(
  settings: Record<string, unknown> | null | undefined
): BusinessKind {
  return settings?.business_kind === "general" ? "general" : "detailing"
}

/** Vehicle size and condition pricing exist on the service row as optional
 *  maps. They show only when the saved business kind is detailing. */
export function showsDetailingFields(
  settings: Record<string, unknown> | null | undefined
): boolean {
  return readBusinessKind(settings) === "detailing"
}

export function readSavedWizardStep(
  settings: Record<string, unknown> | null | undefined
): WizardStep | null {
  const step = settings?.onboarding_step
  return typeof step === "number" && Number.isInteger(step) && step >= 1 && step <= 9 ? (step as WizardStep) : null
}

/**
 * Resume at the saved step when it is part of setup. A place saved under the
 * earlier order means the business is already saved, so it resumes at the calendar.
 */
export function deriveWizardStep(shop: WizardShopFields | null): WizardStep {
  if (!shop) return 1
  const saved = readSavedWizardStep(shop.settings)
  return saved && WIZARD_STEP_ORDER.includes(saved) ? saved : 5
}

/**
 * Where `/onboarding` opens. `calendar`, `prices`, `hours`, `customers` and `leads` open by name, and 1–4 by id. The six-step wizard's
 * links keep working (`?step=5` was the number, `?step=6` phone help). A link never jumps past shop creation: with no shop, or
 * when adding another shop (`?new=1`), the wizard opens at the business profile. Anything else, including
 * junk, resumes the saved place. Legacy `?step=4` (once the inbox step) now opens the Starting point, which
 * follows the business profile; no in-app link uses it.
 */
export function resolveInitialWizardStep(input: {
  /** Next delivers a repeated `?step=` as an array; only a single string value is honoured. */
  stepParam: string | string[] | undefined
  shop: WizardShopFields | null
  startFresh: boolean
}): WizardStep {
  if (input.startFresh || !input.shop) return 1
  const raw = typeof input.stepParam === "string" ? input.stepParam.trim() : ""
  if (Object.hasOwn(NAMED_STEPS, raw)) return NAMED_STEPS[raw]
  const requested = /^\d+$/.test(raw) ? Number(raw) : NaN
  if (requested === 1 || requested === 2 || requested === 3 || requested === 4) return requested
  if (requested === 5) return 2
  if (requested === 6) return 3
  return deriveWizardStep(input.shop)
}

/**
 * Should the dashboard route this shop into the wizard? Only shops
 * explicitly marked onboarding_done:false (set at creation). Older
 * shops have no key and are never gated.
 */
export function needsOnboarding(
  settings: Record<string, unknown> | null | undefined
): boolean {
  return settings?.onboarding_done === false
}

export function carrierApprovalCopy(
  status: A2pRegistrationStatus | "none"
): { label: string; detail: string } {
  switch (status) {
    case "none":
      return {
        label: "Not started",
        detail: "Texting waits until carriers approve your business.",
      }
    case "draft":
      return {
        label: "Saved, not submitted",
        detail: "Finish the form to ask carriers for approval.",
      }
    case "brand_pending":
    case "campaign_pending":
      return {
        label: "Waiting for approval",
        detail: "Review time varies. Check status here; calls have their own setup checks.",
      }
    case "approved":
      return {
        label: "Approved",
        detail: "Carrier registration passed. Consent, message approval and channel controls still apply.",
      }
    case "rejected":
      return {
        label: "Needs a fix",
        detail: "Carriers rejected this registration. Update it and submit again.",
      }
    case "suspended":
      return {
        label: "Suspended",
        detail: "Carriers suspended texting on this number. Texts are paused; contact support.",
      }
  }
}

type A2pStateLike = {
  status: A2pRegistrationState["status"]
  failureReason: string | null
  registration?: A2pRegistrationState
}

/** Prefer the published nextAction. Fall back only when an older caller has a status. */
export function registrationFromA2pState(state: A2pStateLike): A2pRegistrationState {
  if (state.registration) return state.registration
  if (state.status === "none") return describeA2pRegistration(null)
  return describeA2pRegistration({
    status: state.status,
    failed_step: null,
    retryable: null,
    failure_reason: state.failureReason,
    attempts: 0,
  })
}

/**
 * Texting-only status and the one next button. Call setup is never described
 * here. Labels match the onboarding status vocabulary.
 */
export function textingActionCopy(action: A2pNextAction): {
  label: "Not set up" | "Needs your details" | "Submitted for review" | "Needs a correction" | "Ready"
  detail: string
  button: string | null
} {
  switch (action) {
    case "submit":
      return {
        label: "Not set up",
        detail: "Submit your business details for texting approval.",
        button: "Submit for texting approval",
      }
    case "resume":
      return {
        label: "Needs your details",
        detail: "A texting submission stopped. Continue with the same details.",
        button: "Continue texting approval",
      }
    case "fix_and_resubmit":
      return {
        label: "Needs a correction",
        detail: "Carriers refused these details. Correct them and submit again.",
        button: "Fix details and resubmit",
      }
    case "resubmit_campaign":
      return {
        label: "Needs a correction",
        detail: "The business was approved. Submit the texting campaign again.",
        button: "Resubmit texting campaign",
      }
    case "wait":
      return {
        label: "Submitted for review",
        detail: "Texting is with the carriers.",
        button: "Check texting status",
      }
    case "contact_support":
      return {
        label: "Needs a correction",
        detail: "Carriers suspended texting on this number. Texts are paused; contact support. Resubmitting won't lift a suspension.",
        button: "Check texting status",
      }
    case "none":
      return {
        label: "Ready",
        detail: "Carriers approved texting. Consent, approval rules and channel controls still apply.",
        button: null,
      }
  }
}

export function messageApprovalCopy(mode: AutonomyMode): {
  label: string
  detail: string
} {
  if (mode === "autonomous") {
    return {
      label: "Some texts can send",
      detail: "Bookings and quotes still wait for your approval.",
    }
  }
  return {
    label: "Waiting for you",
    detail: "Gradia can draft a text. It does not send until you approve.",
  }
}
