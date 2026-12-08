"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  Loader2,
  MinusCircle,
  RefreshCw,
  XCircle,
} from "lucide-react"

import {
  openCommercialBillingPortalAction,
  requestFounderPilotCheckoutAction,
} from "@/app/actions/commercial-billing"
import { Button } from "@/components/ui/button"
import { StatusPill } from "@/components/ui/status-pill"
import { assignLocation } from "@/lib/browser-redirect"
import type { CommercialBillingDto } from "@/lib/commercial-billing"
import {
  checkoutRedirectUrl,
  describeCommercialBilling,
  isTrustedProviderUrl,
  portalFailureKey,
  type BillingReturnNotice,
  type BillingTone,
} from "@/lib/commercial-billing-view"
import { STRINGS } from "@/lib/strings"

const s = STRINGS.pages.billing

const TONE_ICON: Record<BillingTone, React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>> = {
  good: CheckCircle2,
  warn: AlertTriangle,
  bad: XCircle,
  accent: Clock,
  muted: MinusCircle,
}

type Busy = "checkout" | "portal" | null

/**
 * Owner billing controls. The server-read DTO is the only input; the browser
 * sends at most the allowlisted return-target key "billing" and follows a URL
 * only when the server action returned it as success AND it passes the provider
 * host check. Nothing here builds, stores or logs a provider URL.
 */
export function CommercialBillingPanel({
  initial,
  returnNotice,
}: {
  initial: CommercialBillingDto
  returnNotice: BillingReturnNotice | null
}) {
  const router = useRouter()
  const [dto, setDto] = React.useState<CommercialBillingDto>(initial)
  const [seenInitial, setSeenInitial] = React.useState(initial)
  const [busy, setBusy] = React.useState<Busy>(null)
  const [redirecting, setRedirecting] = React.useState(false)
  const [message, setMessage] = React.useState<string | null>(null)
  const [refreshing, startRefresh] = React.useTransition()
  // A ref, not state: two clicks in the same frame must not both get through.
  const lock = React.useRef(false)

  // A refreshed server render is newer than anything held locally.
  if (initial !== seenInitial) {
    setSeenInitial(initial)
    setDto(initial)
  }

  // Coming back from the provider with the Back button restores this page from
  // the browser cache with the controls still locked. Unlock them.
  React.useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      lock.current = false
      setBusy(null)
      setRedirecting(false)
    }
    window.addEventListener("pageshow", onShow)
    return () => window.removeEventListener("pageshow", onShow)
  }, [])

  const view = describeCommercialBilling(dto)
  const copy = s.states[view.kind]
  const Icon = TONE_ICON[view.tone]
  const disabled = busy !== null || redirecting || refreshing

  function release() {
    lock.current = false
    setBusy(null)
  }

  function leaveFor(url: string) {
    setRedirecting(true)
    assignLocation(url)
  }

  async function startCheckout() {
    if (lock.current) return
    lock.current = true
    setBusy("checkout")
    setMessage(null)
    let result: CommercialBillingDto
    try {
      result = await requestFounderPilotCheckoutAction("billing")
    } catch {
      setMessage(s.checkout.requestFailed)
      release()
      return
    }
    const url = checkoutRedirectUrl(result)
    if (url) {
      leaveFor(url) // stays locked: the page is navigating away
      return
    }
    if (result && typeof result === "object" && result.checkoutUrl) setMessage(s.checkout.invalidLink)
    setDto(result)
    release()
  }

  async function openPortal() {
    if (lock.current) return
    lock.current = true
    setBusy("portal")
    setMessage(null)
    let result: Awaited<ReturnType<typeof openCommercialBillingPortalAction>>
    try {
      result = await openCommercialBillingPortalAction("billing")
    } catch {
      setMessage(s.portal.requestFailed)
      release()
      return
    }
    if (result && result.ok === true) {
      if (isTrustedProviderUrl(result.url, "portal")) {
        leaveFor(result.url)
        return
      }
      setMessage(s.portal.invalidLink)
    } else {
      setMessage(s.portal[portalFailureKey(result?.reason)])
    }
    release()
  }

  function checkAgain() {
    if (lock.current) return
    setMessage(null)
    startRefresh(() => router.refresh())
  }

  const primary = view.primary
  // One handler that decides at click time, so render never reads the lock.
  function onPrimary() {
    if (primary === "portal") void openPortal()
    else if (primary === "check_again") checkAgain()
    else if (primary !== "none") void startCheckout()
  }
  const primaryLabel =
    primary === "portal"
      ? s.actions.portal
      : primary === "check_again"
        ? s.actions.checkAgain
        : primary === "continue_checkout"
          ? s.actions.continueCheckout
          : primary === "retry_checkout"
            ? s.actions.retryCheckout
            : s.actions.checkout
  const working = busy !== null || redirecting
  const PrimaryIcon = primary === "portal" ? ExternalLink : primary === "check_again" ? RefreshCw : CreditCard

  return (
    <div className="grid gap-4">
      {returnNotice ? (
        <p
          role="status"
          data-testid="billing-return-notice"
          className="rounded-md border border-border bg-muted/20 px-4 py-3 text-sm text-foreground"
        >
          {s.returnNotices[returnNotice]}
        </p>
      ) : null}

      <section
        aria-labelledby="billing-status-heading"
        data-testid="billing-status"
        data-billing-kind={view.kind}
        className="grid gap-4 rounded-md border border-border bg-card p-4 shadow-sm sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="billing-status-heading" className="label-eyebrow text-muted-foreground">
            {s.statusHeading}
          </h2>
          <StatusPill tone={view.tone} size="default" icon={<Icon className="size-3.5" aria-hidden />}>
            {copy.label}
          </StatusPill>
        </div>

        <div className="grid gap-1.5" aria-live="polite">
          <p className="text-base font-semibold text-foreground">{copy.title}</p>
          <p className="text-sm text-muted-foreground">{copy.body}</p>
        </div>

        <div className="grid gap-1">
          <p className="label-eyebrow text-muted-foreground">{s.nextStepLabel}</p>
          <p className="text-sm text-foreground">{copy.next}</p>
        </div>

        {primary !== "none" ? (
          <div>
            <Button
              type="button"
              onClick={onPrimary}
              disabled={disabled}
              aria-busy={working || refreshing}
              data-testid="billing-primary"
              data-step={primary}
              variant={primary === "check_again" ? "outline" : "default"}
              className="min-h-11 w-full gap-2 px-4 sm:w-auto"
            >
              {working || refreshing ? (
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              ) : (
                <PrimaryIcon className="size-4" aria-hidden />
              )}
              {working ? s.actions.opening : refreshing ? s.actions.checking : primaryLabel}
            </Button>
          </div>
        ) : null}

        {message ? (
          <p role="alert" data-testid="billing-action-message" className="text-sm text-status-warning-fg">
            {message}
          </p>
        ) : null}

        {dto && dto.providerMode === "test" ? (
          <p data-testid="billing-test-mode" className="border-t border-border pt-3 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{s.testModeLabel}.</span> {s.testModeBody}
          </p>
        ) : null}
      </section>
    </div>
  )
}
