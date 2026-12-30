"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Loader2, Phone } from "lucide-react"
import { toast } from "sonner"

import { completeOnboarding } from "@/app/actions/onboarding"
import type { ChannelReadinessResult } from "@/app/actions/channel-readiness"
import { ChannelReadinessPanel } from "@/components/gradia/channel-readiness-panel"
import { readAutonomy } from "@/lib/autonomy"
import {
  carrierApprovalCopy,
  messageApprovalCopy,
} from "@/lib/onboarding"
import { A2pWizard } from "@/components/gradia/a2p-wizard"
import { TwilioNumberPicker } from "@/components/gradia/twilio-number-picker"
import { VoiceBuilderCard } from "@/components/gradia/voice-builder-card"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { A2pState } from "@/app/actions/a2p"
import { isOffered } from "@/lib/packages"
import { STRINGS } from "@/lib/strings"
import { WELCOME_DASHBOARD_HREF } from "@/lib/welcome"
import type { ShopRow } from "@/lib/types/database"
import { cn } from "@/lib/utils"
import {
  WEEKDAY_LABELS,
  WEEKDAYS,
  type WorkingHours,
} from "@/lib/working-hours"

/**
 * Working-hours fields for the business step, plus the number and phone-help
 * steps that open from a direct link once the setup is behind the
 * owner. Each embeds the existing owner card for that job.
 */

function StepShell({
  title,
  blurb,
  children,
  footer,
}: {
  title: string
  blurb: string
  children: React.ReactNode
  footer: React.ReactNode
}) {
  return (
    <div className="grid gap-5">
      <div className="space-y-1">
        <h2 className="font-display text-2xl tracking-tight text-foreground">
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">{blurb}</p>
      </div>
      {children}
      <div className="flex min-h-11 items-center justify-between gap-3 border-t border-border pt-4">
        {footer}
      </div>
    </div>
  )
}

// ---------- Working hours (part of the business step) ----------

export function HoursFields({ hours, onChange }: { hours: WorkingHours; onChange: (hours: WorkingHours) => void }) {
  function setDay(
    day: (typeof WEEKDAYS)[number],
    patch: Partial<{ open: string; close: string; closed: boolean }>
  ) {
    if (patch.closed !== undefined) {
      onChange({ ...hours, [day]: patch.closed ? null : { open: "09:00", close: "17:00" } })
      return
    }
    const current = hours[day]
    if (current) onChange({ ...hours, [day]: { ...current, ...patch } })
  }

  return (
    <div className="space-y-2">
      {WEEKDAYS.map((day) => {
        const h = hours[day]
        return (
          <div key={day} className="flex min-h-11 flex-wrap items-center gap-x-3">
            <span className="w-20 flex-1 sm:w-24 sm:flex-none shrink-0 text-sm text-muted-foreground">
              {WEEKDAY_LABELS[day]}
            </span>
            <label className="flex min-h-11 items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={h === null}
                onChange={(e) => setDay(day, { closed: e.target.checked })}
                className="size-4 accent-primary"
              />
              Closed
            </label>
            {h ? (
              <div className="flex w-full items-center gap-2 pb-2 sm:w-auto sm:pb-0">
                <Input
                  type="time"
                  value={h.open}
                  onChange={(e) => setDay(day, { open: e.target.value })}
                  className="h-11 min-w-0 flex-1 sm:h-8 sm:w-32 sm:flex-none"
                  aria-label={`${WEEKDAY_LABELS[day]} opening time`}
                />
                <span className="text-xs text-muted-foreground">to</span>
                <Input
                  type="time"
                  value={h.close}
                  onChange={(e) => setDay(day, { close: e.target.value })}
                  className="h-11 min-w-0 flex-1 sm:h-8 sm:w-32 sm:flex-none"
                  aria-label={`${WEEKDAY_LABELS[day]} closing time`}
                />
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

// ---------- Your number (linked, after setup) ----------

export function NumberStep({
  shop,
  a2pState,
  readiness,
  onBack,
  onContinue,
  onSkip,
}: {
  shop: ShopRow
  readiness?: ChannelReadinessResult
  a2pState: A2pState
  onBack: () => void
  onContinue: () => void
  onSkip: () => void
}) {
  const hasNumber = Boolean(shop.twilio_phone_number)
  const isGradiaNumber =
    Boolean(shop.gradia_number_e164) &&
    shop.twilio_phone_number === shop.gradia_number_e164
  const [picking, setPicking] = React.useState(!hasNumber)

  return (
    <StepShell
      title={STRINGS.pages.onboarding.steps.number}
      blurb={STRINGS.pages.onboarding.numberBlurb}
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-11" onClick={onBack}>
            Back
          </Button>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!hasNumber ? (
              <Button type="button" variant="outline" className="min-h-11" onClick={onSkip}>
                {STRINGS.pages.onboarding.skipNumber}
              </Button>
            ) : null}
            <Button type="button" className="min-h-11" onClick={onContinue} disabled={!hasNumber}>
              {STRINGS.pages.onboarding.continueToHelp}
            </Button>
          </div>
        </>
      }
    >
      {readiness ? <ChannelReadinessPanel result={readiness} channels={["calls", "texting"]} /> : null}
      {isGradiaNumber ? <ApprovalStatus
        label="Carrier approval"
        status={carrierApprovalCopy(a2pState.status)}
      /> : null}

      {hasNumber ? (
        <div className="flex items-center gap-3 rounded-md border border-border/50 bg-muted/15 px-3.5 py-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-status-success-bg text-status-success-fg ring-1 ring-status-success/25">
            <Phone className="size-4" aria-hidden />
          </div>
          <div className="min-w-0">
            <p className="label-eyebrow text-muted-foreground">Your business number</p>
            <p className="text-sm tabular-nums text-foreground">
              {shop.twilio_phone_number}
            </p>
          </div>
        </div>
      ) : picking ? (
        <TwilioNumberPicker onCancel={() => setPicking(false)} />
      ) : (
        <div className="flex items-center justify-center rounded-md border border-dashed border-border/60 bg-muted/10 px-6 py-10">
          <Button type="button" size="lg" className="min-h-11 gap-2" onClick={() => setPicking(true)}>
            <Phone className="size-4" aria-hidden />
            Pick a number
          </Button>
        </div>
      )}

      {/* In-flow carrier verification, the moment a Gradia number exists. */}
      {isGradiaNumber && a2pState.status !== "approved" ? (
        <A2pWizard initial={a2pState} />
      ) : null}
    </StepShell>
  )
}

// ---------- Your help (linked, after setup) ----------

export function ChooseHelpStep({
  shop,
  readiness,
  voiceOptions,
  vapiConfigured,
  onBack,
}: {
  readiness?: ChannelReadinessResult
  shop: ShopRow
  voiceOptions: { id: string; label: string; description: string }[]
  vapiConfigured: boolean
  onBack: () => void
}) {
  const router = useRouter()
  const [finishing, setFinishing] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  async function finish() {
    if (finishing) return
    setFinishing(true)
    setError(null)
    const result = await completeOnboarding()
    setFinishing(false)
    if (!result.ok) {
      setError(result.error)
      toast.error(result.error)
      return
    }
    router.push(WELCOME_DASHBOARD_HREF)
  }

  const callsOffered = isOffered("receptionist")
  return (
    <StepShell
      title={STRINGS.pages.onboarding.helpTitle}
      blurb={STRINGS.pages.onboarding.helpBlurb}
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-11" onClick={onBack}>
            Back
          </Button>
          <Button type="button" onClick={finish} disabled={finishing} className="min-h-11 gap-2">
            {finishing ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {STRINGS.pages.onboarding.finish}
          </Button>
        </>
      }
    >
      {readiness ? <ChannelReadinessPanel result={readiness} /> : null}
      <ApprovalStatus
        label="Message approval"
        status={messageApprovalCopy(readAutonomy(shop).default)}
      />
      <p className="text-sm text-muted-foreground">{STRINGS.pages.onboarding.quoteNote}</p>
      <div className="flex flex-wrap gap-3 text-sm">
        <Link className="inline-flex min-h-11 items-center underline" href="/settings#services">Set up services and hours</Link>
        <Link className="inline-flex min-h-11 items-center underline" href="/settings#email">Connect email</Link>
      </div>
      {shop.voice_addon || callsOffered ? (
        <ol className="list-decimal space-y-2 pl-5 text-sm text-foreground">
          <li>Save what the phone should say.</li>
          <li>Place a test call to your own phone and listen.</li>
          <li>Turn it on only after that call sounds right.</li>
        </ol>
      ) : null}
      {shop.voice_addon ? (
        <VoiceBuilderCard
          shop={shop}
          voiceOptions={voiceOptions}
          vapiConfigured={vapiConfigured}
        />
      ) : (
        <div className="space-y-3 rounded-md border border-dashed border-border/60 bg-muted/10 px-5 py-8 text-center">
          <p className="font-display text-lg text-foreground">
            {callsOffered ? STRINGS.pages.onboarding.phoneOptionalTitle : STRINGS.pages.onboarding.phoneLaterTitle}
          </p>
          <p className="mx-auto max-w-sm text-sm text-muted-foreground">
            {callsOffered ? STRINGS.pages.onboarding.phoneOptionalBody : STRINGS.pages.onboarding.phoneLaterBody}
          </p>
          {callsOffered ? (
            <Link href="/billing" className={cn(buttonVariants(), "mt-1 min-h-11")}>
              See phone help
            </Link>
          ) : null}
        </div>
      )}
      {error ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          {error}
        </p>
      ) : null}
    </StepShell>
  )
}

function ApprovalStatus({
  label,
  status,
}: {
  label: string
  status: { label: string; detail: string }
}) {
  return (
    <div className="rounded-md border border-border/60 bg-muted/15 px-3.5 py-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <p className="mt-1 text-sm font-medium text-foreground">{status.label}</p>
      <p className="mt-1 text-sm text-muted-foreground">{status.detail}</p>
    </div>
  )
}
