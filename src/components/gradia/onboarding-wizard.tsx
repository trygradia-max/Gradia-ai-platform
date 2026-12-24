"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import {
  AnimatePresence,
  motion,
  useReducedMotion,
} from "framer-motion"
import { ArrowRight, Check, Loader2, Sparkles } from "lucide-react"

import { saveOnboardingProgress } from "@/app/actions/onboarding"
import { saveShop } from "@/app/actions/shop"
import type { ChannelReadinessResult } from "@/app/actions/channel-readiness"
import type { A2pState } from "@/app/actions/a2p"
import type { PublicFormEvidenceResult } from "@/app/actions/public-intake-tests"
import { CalendarStep, CustomersStep, HoursStep, LeadsStep, PricesStep } from "@/components/gradia/onboarding-connect-steps"
import {
  ChooseHelpStep,
  NumberStep,
} from "@/components/gradia/onboarding-launch-steps"
import type { ShopHours } from "@/components/gradia/playbook/hours-form"
import { FormField } from "@/components/gradia/form-field"
import type { MarketingOptIn } from "@/lib/marketing-opt-in"
import { TimeZoneField } from "@/components/gradia/time-zone-field"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { EASE_OUT_EXPO } from "@/components/gradia/motion/page-stagger"
import { StartingPointExperience } from "@/components/gradia/starting-point/starting-point-experience"
import type { WebsiteIntakeInitial } from "@/components/gradia/website-intake-card"
import { readBusinessKind, WIZARD_STEP_ORDER, wizardSteps, type WizardStep as Step } from "@/lib/onboarding"
import { readShopTimeZone } from "@/lib/shop-time-zone"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"
import type { ShopRow } from "@/lib/types/database"
import { DEFAULT_WORKING_HOURS } from "@/lib/working-hours"

/** What the calendar, customer and lead steps need. Read on the server. */
export type SetupConnections = {
  calendarConnected: boolean
  calendarAvailable: boolean
  calendarProblem: string | null
  canImport: boolean
  hasServices: boolean
  menuReader: boolean
  onlyGradia: boolean
  calendarChoose: boolean
  calendarNames: string[]
  lastRead: string | null
  /** What the calendar suggests, or what is saved, ready to check. */
  hours: ShopHours
  hoursLearned: number
  today: string
  website: WebsiteIntakeInitial
  websiteEvidence: PublicFormEvidenceResult
  appOrigin: string
  optIn?: MarketingOptIn | null
}

const NOTHING_CONNECTED: SetupConnections = {
  calendarConnected: false,
  calendarAvailable: false,
  calendarProblem: null,
  canImport: false,
  hasServices: false,
  menuReader: false,
  onlyGradia: false,
  calendarChoose: false,
  calendarNames: [],
  lastRead: null,
  hours: { hours: DEFAULT_WORKING_HOURS, openHolidays: false, bays: 1, daysOff: [] },
  hoursLearned: 0,
  today: "",
  website: { ok: false },
  websiteEvidence: { ok: false },
  appOrigin: "",
}

// Ids are persisted values (stable); the order owners see is WIZARD_STEP_ORDER.
const STEP_LABELS: Record<Step, string> = {
  1: STRINGS.pages.onboarding.steps.business,
  2: STRINGS.pages.onboarding.steps.number,
  3: STRINGS.pages.onboarding.steps.help,
  4: STRINGS.pages.onboarding.steps.startingPoint,
  5: STRINGS.pages.onboarding.steps.calendar,
  6: STRINGS.pages.onboarding.steps.customers,
  7: STRINGS.pages.onboarding.steps.leads,
  8: STRINGS.pages.onboarding.steps.prices,
  9: STRINGS.pages.onboarding.steps.hours,
}

export function OnboardingWizard({
  initialShop,
  initialStep,
  forceCreate = false,
  a2pState,
  readiness,
  voiceOptions,
  vapiConfigured,
  connections = NOTHING_CONNECTED,
}: {
  initialShop: ShopRow | null
  initialStep: Step
  /** "Add another shop" path — insert a new shop row even if the user
   *  already owns one. */
  forceCreate?: boolean
  readiness?: ChannelReadinessResult
  a2pState: A2pState
  voiceOptions: { id: string; label: string; description: string }[]
  vapiConfigured: boolean
  connections?: SetupConnections
}) {
  const router = useRouter()
  const [step, setStep] = React.useState<Step>(initialStep)
  const [shop, setShop] = React.useState<ShopRow | null>(initialShop)
  const [progressError, setProgressError] = React.useState<string | null>(null)

  const progressBusy = React.useRef(false)
  const reduce = useReducedMotion()

  // Steps 3–5 embed live cards (OAuth, purchase, voice) that refresh the
  // server tree — initialShop arrives fresh on each refresh, so prefer it
  // there over the step-1 client copy.
  const liveShop = initialShop ?? shop
  const order = wizardSteps(connections.canImport)
  // Counted on the full order, so a step that isn't shown still has a next and a previous.
  const beside = (by: 1 | -1) => {
    const at = WIZARD_STEP_ORDER.indexOf(step)
    return (by === 1 ? WIZARD_STEP_ORDER.slice(at + 1) : WIZARD_STEP_ORDER.slice(0, Math.max(at, 0)).reverse()).find((s) => order.includes(s)) ?? step
  }

  async function remember(next: Step, numberSkipped?: boolean) {
    if (progressBusy.current) return false
    progressBusy.current = true
    setProgressError(null)
    try {
      const result = await saveOnboardingProgress({ step: next, numberSkipped })
      if (!result.ok) { setProgressError(result.error); return false }
      setStep(next)
      router.refresh()
      return true
    } catch {
      setProgressError("Could not confirm your saved place. Refresh before continuing.")
      return false
    } finally { progressBusy.current = false }
  }

  return (
    <Card className="w-full max-w-2xl overflow-hidden rounded-2xl border-border/60 bg-card/95 shadow-2xl shadow-black/40 ring-1 ring-foreground/5">
      <CardHeader className="space-y-5 border-b border-border/40 pb-5">
        <div className="flex items-center gap-2.5">
          <div className="flex size-9 items-center justify-center rounded-lg bg-primary/12 text-primary ring-1 ring-primary/25">
            <Sparkles className="size-4" aria-hidden />
          </div>
          <span className="font-display text-base tracking-tight text-foreground">
            Gradia
          </span>
        </div>
        <StepIndicator steps={order} current={step} reduce={reduce ?? false} />
      </CardHeader>
      <CardContent className="space-y-6 pt-6">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={step}
            initial={reduce ? { opacity: 0 } : { opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, x: -16 }}
            transition={{ duration: 0.35, ease: EASE_OUT_EXPO }}
          >
            {progressError ? (
              <p className="mb-4 text-sm text-status-danger-fg" role="alert">
                {progressError}
              </p>
            ) : null}
            {step === 1 ? (
              <ShopStep
                shop={shop}
                forceCreate={forceCreate && !shop}
                onCreated={setShop}
                onSaved={() => {
                  // saveShop already persisted the place (the calendar), so a refresh returns here.
                  setStep(5)
                  router.refresh()
                }}
              />
            ) : null}
            {step === 5 && liveShop ? (
              <CalendarStep
                connected={connections.calendarConnected}
                available={connections.calendarAvailable}
                problem={connections.calendarProblem}
                zone={readShopTimeZone(liveShop).zone}
                facts={{ connected: connections.calendarConnected, available: connections.calendarAvailable, onlyGradia: connections.onlyGradia, demo: false, choose: connections.calendarChoose, names: connections.calendarNames, lastRead: connections.lastRead }}
                onBack={() => void remember(beside(-1))}
                onContinue={() => void remember(beside(1))}
              />
            ) : null}
            {step === 8 && liveShop ? (
              <PricesStep hasServices={connections.hasServices} readerOn={connections.menuReader} onBack={() => void remember(beside(-1))} onContinue={() => void remember(beside(1))} />
            ) : null}
            {step === 9 && liveShop ? (
              <HoursStep initial={connections.hours} learned={connections.hoursLearned} today={connections.today} onBack={() => void remember(beside(-1))} onContinue={() => void remember(beside(1))} />
            ) : null}
            {step === 6 && liveShop ? (
              <CustomersStep
                canImport={connections.canImport}
                onBack={() => void remember(beside(-1))}
                onContinue={() => void remember(beside(1))}
              />
            ) : null}
            {step === 7 && liveShop ? (
              <LeadsStep
                shopId={liveShop.id}
                shopName={liveShop.name}
                website={connections.website}
                evidence={connections.websiteEvidence}
                appOrigin={connections.appOrigin}
                optIn={connections.optIn}
                onBack={() => void remember(beside(-1))}
              />
            ) : null}
            {/* Direct links only: these wait on the Setup page. */}
            {step === 4 && liveShop ? (
              <StartingPointExperience
                mode="wizard"
                onBackStep={() => void remember(1)}
                onDone={() => void remember(2)}
                onSkip={() => void remember(2)}
              />
            ) : null}
            {step === 2 && liveShop ? (
              <NumberStep
                shop={liveShop}
                a2pState={a2pState}
                readiness={readiness}
                onBack={() => void remember(4)}
                onSkip={() => void remember(3, true)}
                onContinue={() => void remember(3, false)}
              />
            ) : null}
            {step === 3 && liveShop ? (
              <ChooseHelpStep
                shop={liveShop}
                readiness={readiness}
                voiceOptions={voiceOptions}
                vapiConfigured={vapiConfigured}
                onBack={() => void remember(2)}
              />
            ) : null}
          </motion.div>
        </AnimatePresence>
      </CardContent>
    </Card>
  )
}

const DOT_SPRING = { type: "spring" as const, stiffness: 400, damping: 32 }

function StepIndicator({
  steps,
  current,
  reduce,
}: {
  steps: readonly Step[]
  current: Step
  reduce: boolean
}) {
  const position = steps.indexOf(current) + 1
  if (position === 0) {
    return (
      <div className="flex items-center justify-between gap-3">
        <p className="label-eyebrow text-muted-foreground">{STRINGS.pages.onboarding.extraStep}</p>
        <p className="text-xs font-medium tracking-tight text-foreground">{STEP_LABELS[current]}</p>
      </div>
    )
  }
  return (
    <nav
      className="space-y-3.5"
      aria-label={`Onboarding progress, step ${position} of ${steps.length}: ${STEP_LABELS[current]}`}
    >
      <div className="flex items-center justify-between gap-3">
        <p className="label-eyebrow text-muted-foreground">
          {STRINGS.pages.onboarding.stepStatus(position, steps.length)}
        </p>
        <p className="text-xs font-medium tracking-tight text-foreground">
          {STEP_LABELS[current]}
        </p>
      </div>
      <ol className="flex list-none items-center gap-2 p-0">
        {steps.map((id, i) => {
          const isActive = id === current
          const isComplete = i < position - 1
          return (
            <li
              key={id}
              className={cn(
                "flex items-center gap-2",
                i < steps.length - 1 ? "min-w-0 flex-1" : "shrink-0"
              )}
            >
              <StepDot
                id={i + 1}
                label={STEP_LABELS[id]}
                isActive={isActive}
                isComplete={isComplete}
                reduce={reduce}
              />
              {i < steps.length - 1 ? (
                <StepConnector
                  filled={isComplete}
                  reduce={reduce}
                />
              ) : null}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

function StepDot({
  id,
  label,
  isActive,
  isComplete,
  reduce,
}: {
  id: number
  label: string
  isActive: boolean
  isComplete: boolean
  reduce: boolean
}) {
  return (
    <motion.div
      layout={!reduce}
      transition={reduce ? { duration: 0 } : DOT_SPRING}
      className={cn(
        "relative flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold transition-colors duration-(--duration-fast)",
        isComplete
          ? "bg-primary text-primary-foreground"
          : isActive
            ? "bg-primary/12 text-primary ring-1 ring-primary/35"
            : "bg-muted/60 text-muted-foreground"
      )}
      aria-current={isActive ? "step" : undefined}
      aria-label={`${label}${isComplete ? ", complete" : isActive ? ", current" : ""}`}
    >
      {/* Active halo — pulses softly while the operator's on this step. */}
      {isActive && !reduce ? (
        <motion.span
          aria-hidden
          className="absolute inset-0 rounded-full bg-primary/20"
          animate={{ scale: [1, 1.25, 1], opacity: [0.5, 0, 0.5] }}
          transition={{ duration: 2.2, repeat: Infinity, ease: "easeInOut" }}
        />
      ) : null}
      <AnimatePresence mode="wait" initial={false}>
        {isComplete ? (
          <motion.span
            key="check"
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25, ease: EASE_OUT_EXPO }}
            className="relative"
          >
            <Check className="size-3.5" aria-hidden />
          </motion.span>
        ) : (
          <motion.span
            key="number"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25, ease: EASE_OUT_EXPO }}
            className="relative"
          >
            {id}
          </motion.span>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

function StepConnector({
  filled,
  reduce,
}: {
  filled: boolean
  reduce: boolean
}) {
  return (
    <div
      aria-hidden
      className="relative h-px flex-1 overflow-hidden rounded-full bg-border"
    >
      <motion.span
        initial={false}
        animate={{ scaleX: filled ? 1 : 0 }}
        transition={
          reduce
            ? { duration: 0 }
            : { duration: 0.5, ease: EASE_OUT_EXPO }
        }
        style={{ originX: 0 }}
        className="absolute inset-0 bg-primary/70"
      />
    </div>
  )
}

// --- Step 1: Shop ---------------------------------------------------------

function ShopStep({
  shop,
  forceCreate,
  onCreated,
  onSaved,
}: {
  shop: ShopRow | null
  forceCreate: boolean
  /** The shop row exists. Later parts of this save can still fail and be retried. */
  onCreated: (shop: ShopRow) => void
  onSaved: () => void
}) {
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string[]>>({})
  // A confirmed zone is shown as saved; otherwise the device zone is suggested
  // and saving this step is the owner's confirmation (validated on the server).
  const savedZone = shop ? readShopTimeZone(shop) : null
  const [timezone, setTimezone] = React.useState<string | null>(null)
  const [kind, setKind] = React.useState(() => readBusinessKind(shop?.settings))
  const submitting = React.useRef(false)

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (submitting.current) return
    setError(null)
    setFieldErrors({})
    if (!timezone) {
      setFieldErrors({ timezone: [STRINGS.timeZone.errors.invalid] })
      return
    }
    const fd = new FormData(e.currentTarget)
    const name = String(fd.get("name") ?? "").trim()
    const location = String(fd.get("location") ?? "").trim() || null
    const phone = String(fd.get("phone") ?? "").trim() || null

    submitting.current = true
    setPending(true)
    try {
      const result = await saveShop({
        name,
        location,
        phone,
        businessKind: kind,
        timezone,
        createNew: forceCreate,
      })
      if (!result.ok) {
        setError(result.error)
        setFieldErrors(result.fieldErrors ?? {})
        return
      }
      // From here a retry updates this shop instead of creating another.
      onCreated(result.shop)

      onSaved()
    } catch {
      setError("Could not confirm that everything saved. Try again.")
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  return (
    <form className="grid gap-5" onSubmit={handleSubmit}>
      <div className="space-y-1">
        <h2 className="font-display text-2xl tracking-tight text-foreground">
          {STRINGS.pages.onboarding.steps.business}
        </h2>
        <p className="text-sm text-muted-foreground">
          {STRINGS.pages.onboarding.businessBlurb}
        </p>
      </div>
      <FormField
        id="shop-name"
        label="Business name"
        hint="Shown on quotes and the phone greeting."
        error={fieldErrors.name?.[0]}
      >
        <Input
          name="name"
          required
          maxLength={120}
          defaultValue={shop?.name ?? ""}
          placeholder="North Shore Auto Studio"
          autoComplete="organization"
          className="h-11"
        />
      </FormField>
      <FormField
        id="shop-location"
        label="Where you work"
        hint="A city, or say that you travel to customers."
        error={fieldErrors.location?.[0]}
      >
        <Input
          name="location"
          maxLength={200}
          defaultValue={shop?.location ?? ""}
          placeholder="Boston, MA — or 'Mobile across Greater Boston'"
          className="h-11"
        />
      </FormField>
      <div className="grid gap-1.5">
        <TimeZoneField
          id="shop-timezone"
          initialZone={savedZone?.confirmed ? savedZone.stored : null}
          preferDevice={!savedZone?.confirmed}
          disabled={pending}
          onZoneChange={setTimezone}
        />
        {fieldErrors.timezone?.[0] ? (
          <p className="text-xs text-status-danger-fg" role="alert">
            {fieldErrors.timezone[0]}
          </p>
        ) : null}
      </div>
      <FormField
        id="shop-phone"
        label="Phone"
        error={fieldErrors.phone?.[0]}
      >
        <Input
          name="phone"
          type="tel"
          maxLength={40}
          defaultValue={shop?.phone ?? ""}
          placeholder="+1 (555) 010-2030"
          autoComplete="tel"
          className="h-11"
        />
      </FormField>
      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium text-foreground">
          What kind of business is this?
        </legend>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="radio"
            name="businessKind"
            value="detailing"
            checked={kind === "detailing"}
            onChange={() => setKind("detailing")}
            className="size-4 accent-primary"
          />
          {STRINGS.pages.onboarding.kindAuto}
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="radio"
            name="businessKind"
            value="general"
            checked={kind === "general"}
            onChange={() => setKind("general")}
            className="size-4 accent-primary"
          />
          Something else
        </label>
      </fieldset>
      {error ? (
        <p className="text-sm text-status-danger-fg" role="alert">
          {error}
        </p>
      ) : null}
      <Button
        type="submit"
        disabled={pending}
        className="min-h-11 gap-2 transition-transform duration-(--duration-fast) active:scale-[0.99]"
      >
        {pending ? (
          <Loader2 className="size-4 animate-spin" aria-hidden />
        ) : null}
        {STRINGS.pages.onboarding.saveAndContinue}
        <ArrowRight className="size-4" aria-hidden />
      </Button>
    </form>
  )
}
