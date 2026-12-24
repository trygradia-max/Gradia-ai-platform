"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ArrowRight, CalendarDays, Check, Copy, Globe, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { getGoogleUpcoming } from "@/app/actions/google-calendar"
import { setOnlyGradia } from "@/app/actions/playbook"
import { completeOnboarding } from "@/app/actions/onboarding"
import { configurePublicIntakeForm, listPublicIntakeForms } from "@/app/actions/public-intake-forms"
import type { PublicFormEvidenceResult } from "@/app/actions/public-intake-tests"
import { CalendarPanel, type CalendarFacts } from "@/components/gradia/playbook/calendar-panel"
import { HoursForm, type ShopHours } from "@/components/gradia/playbook/hours-form"
import { MenuFiller } from "@/components/gradia/playbook/menu-filler"
import { RecoveryFlow } from "@/components/gradia/recovery-flow"
import { WebsiteFormProof } from "@/components/gradia/website-form-proof"
import type { WebsiteIntakeInitial } from "@/components/gradia/website-intake-card"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { GoogleWeek } from "@/lib/google-week"
import type { MarketingOptIn } from "@/lib/marketing-opt-in"
import { LeadPageCard } from "@/components/gradia/lead-page-card"
import { leadPageAvailable, leadPageForm } from "@/lib/lead-page"
import { publicFormInstallSnippet } from "@/lib/public-form-install"
import { formatDateTime } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"
import { websiteOrigin, webPersonMessage } from "@/lib/website-origin"
import { WELCOME_DASHBOARD_HREF } from "@/lib/welcome"

/**
 * Setup steps 2–4: the shop's real calendar, customers and leads. Each reuses
 * the existing connection or importer, and each can be left for later.
 */

const T = STRINGS.pages.onboarding
const PREVIEW_EVENTS = 4

function Shell({ title, blurb, onBack, action, children }: {
  title: string
  blurb: string
  onBack: () => void
  action: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-5">
      <div className="space-y-1">
        <h2 className="font-display text-2xl tracking-tight text-foreground">{title}</h2>
        <p className="text-sm text-muted-foreground">{blurb}</p>
      </div>
      {children}
      <div className="flex min-h-11 items-center justify-between gap-3 border-t border-border pt-4">
        <Button type="button" variant="outline" className="min-h-11" onClick={onBack}>{T.back}</Button>
        {action}
      </div>
    </div>
  )
}

function ContinueButton({ done, onClick }: { done: boolean; onClick: () => void }) {
  return (
    <Button type="button" variant={done ? "default" : "outline"} className="min-h-11 gap-2" onClick={onClick}>
      {done ? T.continue : T.later}
      <ArrowRight className="size-4" aria-hidden />
    </Button>
  )
}

// ---------- Your calendar ----------

export function CalendarStep({ connected, available, problem, zone, facts, onBack, onContinue }: {
  connected: boolean
  available: boolean
  /** Why the last attempt didn't connect, from the return address. */
  problem: string | null
  zone: string
  facts?: CalendarFacts
  onBack: () => void
  onContinue: () => void
}) {
  const C = T.calendar
  const router = useRouter()
  async function onlyGradia() {
    const result = await setOnlyGradia(true).catch(() => ({ ok: false as const, error: STRINGS.playbook.failed }))
    if (!result.ok) return void toast.error(result.error)
    router.refresh()
    onContinue()
  }
  return (
    <Shell title={T.steps.calendar} blurb={C.blurb} onBack={onBack} action={<ContinueButton done={connected} onClick={onContinue} />}>
      {problem && !connected ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          {problem === "calendar_denied" ? C.denied : C.failed}
        </p>
      ) : null}
      {connected ? (
        <>
          <UpcomingEvents zone={zone} />
          {facts ? <CalendarPanel facts={facts} back="/onboarding?step=calendar" /> : null}
        </>
      ) : available ? (
        <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-border/60 bg-muted/10 px-6 py-10 text-center">
          <a
            href={`/api/aurinko/auth/start?access=calendar&next=${encodeURIComponent("/onboarding?step=calendar")}`}
            className={cn(buttonVariants({ size: "lg" }), "min-h-11 gap-2")}
          >
            <CalendarDays className="size-4" aria-hidden />
            {STRINGS.googleCalendar.connect}
          </a>
          <p className="max-w-sm text-xs text-muted-foreground">{C.scope}</p>
        </div>
      ) : (
        <p className="rounded-md border border-border/60 bg-muted/10 px-4 py-3 text-sm text-muted-foreground">
          {STRINGS.connections.notAvailableReason.calendar}
        </p>
      )}
      {connected || facts?.onlyGradia ? null : (
        <button type="button" onClick={() => void onlyGradia()} className="inline-flex min-h-11 items-center justify-self-start text-sm text-accent-text underline-offset-4 hover:underline">
          {STRINGS.playbook.calendar.noCalendar}
        </button>
      )}
    </Shell>
  )
}

function UpcomingEvents({ zone }: { zone: string }) {
  const C = T.calendar
  const [week, setWeek] = React.useState<GoogleWeek | null>(null)
  React.useEffect(() => {
    let current = true
    getGoogleUpcoming().then(
      (value) => { if (current) setWeek(value) },
      () => { if (current) setWeek({ state: "unavailable" }) }
    )
    return () => { current = false }
  }, [])
  return (
    <div className="space-y-3 rounded-md border border-border/50 bg-muted/15 px-4 py-3">
      <p className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Check className="size-4 text-status-success-fg" aria-hidden />
        {C.connected}
      </p>
      <div role="status" className="text-sm text-muted-foreground">
        {week === null ? C.loading : week.state !== "ok" ? C.unreadable : week.events.length === 0 ? C.empty : (
          <>
            <p>{C.upcoming(week.events.length)}</p>
            <ul className="mt-2 space-y-1">
              {week.events.slice(0, PREVIEW_EVENTS).map((event) => (
                <li key={event.id} className="flex flex-wrap gap-x-2">
                  <span className="font-data text-foreground">{formatDateTime(event.startIso, zone)}</span>
                  <span className="min-w-0 truncate">{event.title ?? STRINGS.googleCalendar.untitled}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}

// ---------- Your prices ----------

/** Whatever the shop already has, turned into a menu they only have to check. */
export function PricesStep({ hasServices, readerOn, onBack, onContinue }: { hasServices: boolean; readerOn: boolean; onBack: () => void; onContinue: () => void }) {
  return (
    <Shell title={T.steps.prices} blurb={T.prices.blurb} onBack={onBack} action={<ContinueButton done={hasServices} onClick={onContinue} />}>
      {hasServices ? (
        <p className="flex items-center gap-2 text-sm font-medium text-foreground"><Check className="size-4 text-status-success-fg" aria-hidden />{T.prices.done}</p>
      ) : null}
      <MenuFiller readerOn={readerOn} onSaved={onContinue} />
    </Shell>
  )
}

// ---------- Your hours ----------

export function HoursStep({ initial, learned, today, onBack, onContinue }: { initial: ShopHours; /** Jobs on their calendar these came from. */ learned: number; today: string; onBack: () => void; onContinue: () => void }) {
  return (
    <Shell title={T.steps.hours} blurb={learned > 0 ? T.hours.learned(learned) : T.hours.blurb} onBack={onBack} action={<ContinueButton done={false} onClick={onContinue} />}>
      <HoursForm key={JSON.stringify(initial)} initial={initial} today={today} onSaved={onContinue} />
    </Shell>
  )
}

// ---------- Your customers ----------

export function CustomersStep({ canImport, onBack, onContinue }: {
  /** The importer runs only on an active plan. */
  canImport: boolean
  onBack: () => void
  onContinue: () => void
}) {
  const [added, setAdded] = React.useState(false)
  return (
    <Shell title={T.steps.customers} blurb={T.customers.blurb} onBack={onBack} action={<ContinueButton done={added} onClick={onContinue} />}>
      {canImport ? (
        <RecoveryFlow embedded onAdded={() => setAdded(true)} />
      ) : (
        <p className="rounded-md border border-border/60 bg-muted/10 px-4 py-3 text-sm text-muted-foreground">
          {T.customers.needsPlan}{" "}
          <Link href="/billing" className="text-accent-text underline underline-offset-4">{T.customers.seePlan}</Link>
        </p>
      )}
    </Shell>
  )
}

// ---------- Your leads ----------

export function LeadsStep({ shopId, shopName, website, evidence, appOrigin, optIn = null, onBack }: {
  shopId: string
  shopName: string
  website: WebsiteIntakeInitial
  evidence: PublicFormEvidenceResult
  appOrigin: string
  optIn?: MarketingOptIn | null
  onBack: () => void
}) {
  const L = T.leads
  const router = useRouter()
  const [forms, setForms] = React.useState(website)
  const [address, setAddress] = React.useState("")
  const [busy, setBusy] = React.useState<"site" | "finish" | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [followUps, setFollowUps] = React.useState(true)
  // The same form is retried when a save's answer is lost, so one site never gets two.
  const attempt = React.useRef<{ formId: string; origin: string } | null>(null)

  const form = forms.ok ? forms.forms.find((f) => f.enabled && f.allowed_origin !== appOrigin) : undefined
  const page = forms.ok ? leadPageForm(forms.forms, appOrigin) : undefined
  const snippet = form ? publicFormInstallSnippet({ appOrigin, formId: form.id, optIn }) : null

  async function turnOn(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    const origin = websiteOrigin(address)
    if (!origin) {
      setError(L.badAddress)
      return
    }
    setBusy("site")
    setError(null)
    if (attempt.current?.origin !== origin) attempt.current = { formId: crypto.randomUUID(), origin }
    try {
      const saved = await configurePublicIntakeForm({ shopId, ...attempt.current, enabled: true, revision: 0 })
      // The list is the proof, including when the save's own answer was lost.
      const fresh = await listPublicIntakeForms(shopId)
      if (fresh.ok) setForms(fresh)
      const id = attempt.current?.formId
      if (!fresh.ok || !fresh.forms.some((f) => f.id === id && f.enabled)) {
        setError(saved.ok ? L.unconfirmed : saved.message)
        return
      }
      router.refresh()
    } catch {
      setError(L.unconfirmed)
    } finally {
      setBusy(null)
    }
  }

  async function copyMessage() {
    if (!form || !snippet) return
    try {
      await navigator.clipboard.writeText(webPersonMessage({ shopName, origin: form.allowed_origin, snippet }))
      toast.success(L.messageCopied)
    } catch {
      setError(STRINGS.connections.websiteProof.copyFailed)
    }
  }

  async function finish() {
    if (busy) return
    setBusy("finish")
    setError(null)
    try {
      const result = await completeOnboarding({ followUps })
      if (!result.ok) {
        setError(result.error)
        return
      }
      router.push(WELCOME_DASHBOARD_HREF)
    } catch {
      setError(L.finishUnconfirmed)
    } finally {
      setBusy(null)
    }
  }

  return (
    <Shell
      title={T.steps.leads}
      blurb={L.blurb}
      onBack={onBack}
      action={
        <Button type="button" className="min-h-11 gap-2" onClick={() => void finish()} disabled={busy !== null} variant={form || page?.enabled ? "default" : "outline"}>
          {busy === "finish" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {T.finish}
        </Button>
      }
    >
      {forms.ok && leadPageAvailable(appOrigin) ? (
        <>
          <LeadPageCard shopId={shopId} appOrigin={appOrigin} initial={forms} onChange={setForms} />
          <p className="text-sm text-muted-foreground">{STRINGS.pages.leadPage.orWebsite}</p>
        </>
      ) : null}
      {!forms.ok ? (
        <p role="alert" className="text-sm text-status-danger-fg">{L.unreadable}</p>
      ) : form ? (
        <div className="space-y-3 rounded-md border border-border/50 bg-muted/15 px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-medium text-foreground">
            <Check className="size-4 text-status-success-fg" aria-hidden />
            {L.on(form.allowed_origin)}
          </p>
          <p className="text-sm text-muted-foreground">{L.next}</p>
          {snippet ? (
            <Button type="button" variant="outline" className="min-h-11 gap-2" onClick={() => void copyMessage()}>
              <Copy className="size-4" aria-hidden />
              {L.copyMessage}
            </Button>
          ) : null}
          <WebsiteFormProof shopId={shopId} formId={form.id} enabled appOrigin={appOrigin} evidence={evidence} optIn={optIn} />
        </div>
      ) : (
        <form onSubmit={(e) => void turnOn(e)} className="grid gap-2">
          <Label htmlFor="website-address">{L.addressLabel}</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="website-address"
              inputMode="url"
              autoComplete="url"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="https://www.yourshop.com"
              aria-describedby="website-address-hint"
              className="h-11 flex-1"
            />
            <Button type="submit" className="min-h-11 gap-2" disabled={busy !== null || !address.trim()}>
              {busy === "site" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Globe className="size-4" aria-hidden />}
              {L.turnOn}
            </Button>
          </div>
          <p id="website-address-hint" className="text-xs text-muted-foreground">{L.addressHint}</p>
        </form>
      )}
      {error ? <p role="alert" className="text-sm text-status-danger-fg">{error}</p> : null}
      <p className="text-xs text-muted-foreground">{L.after}{form ? "" : ` ${L.noWebsite}`}</p>
      <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border/50 bg-muted/15 px-4 py-3">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={followUps} onChange={(e) => setFollowUps(e.target.checked)} />
        <span className="space-y-0.5">
          <span className="block text-sm font-medium text-foreground">{STRINGS.pages.followUps.setup.label}</span>
          <span className="block text-sm text-muted-foreground">{STRINGS.pages.followUps.setup.help}</span>
        </span>
      </label>
    </Shell>
  )
}
