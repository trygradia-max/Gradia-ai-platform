"use client"

import * as React from "react"

import { HelpTip } from "@/components/gradia/help-tip"
import { STRINGS } from "@/lib/strings"
import { useRouter } from "next/navigation"
import { Check, Loader2, Mail, Plug } from "lucide-react"
import { toast } from "sonner"

import { checkCalendarRead } from "@/app/actions/check-calendar"
import { disconnectEmail } from "@/app/actions/shop"
import type {
  CalendarReadCheckResult,
  CalendarReadState,
} from "@/lib/calendar-read-check"
import { Button, buttonVariants } from "@/components/ui/button"
import { StatusPill } from "@/components/ui/status-pill"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

type CallbackStatus =
  | "ok"
  | "calendar_ok"
  | "calendar_denied"
  | "calendar_unreadable"
  | "denied"
  | "missing_params"
  | "state_mismatch"
  | "token_exchange_failed"
  | "account_fetch_failed"
  | "subscription_failed"
  | "save_failed"

const CALLBACK_MESSAGES: Record<CallbackStatus, { kind: "success" | "error"; text: string }> = {
  ok: { kind: "success", text: "Email connected. New inquiries will land in approvals." },
  calendar_ok: { kind: "success", text: "Google Calendar connected. Your events now show on the Calendar page." },
  calendar_denied: { kind: "error", text: "Google didn't share the calendar. Connect again and leave the calendar box ticked." },
  calendar_unreadable: { kind: "error", text: "Google Calendar didn't answer, so nothing was saved. Try again in a minute." },
  denied: { kind: "error", text: "We didn't get permission — try again when you're ready." },
  missing_params: { kind: "error", text: "OAuth response was incomplete — please try again." },
  state_mismatch: { kind: "error", text: "Security check failed — please try again." },
  token_exchange_failed: { kind: "error", text: "Couldn't finish connecting Google — try again in a minute." },
  account_fetch_failed: { kind: "error", text: "Connected but couldn't read your account. Try disconnecting and again." },
  subscription_failed: { kind: "error", text: "Connected but couldn't subscribe to new mail. Try disconnecting and again." },
  save_failed: { kind: "error", text: "Couldn't save the connection. Check the server logs." },
}

/** Read access only — never phrased as booking, write or availability proof. */
const CALENDAR_READ_MESSAGES: Record<CalendarReadState, { ok: boolean; text: string }> = {
  readable: {
    ok: true,
    text: "Read access confirmed. Creating events and checking availability still need separate verification.",
  },
  no_shop: { ok: false, text: "Finish onboarding first." },
  shop_changed: {
    ok: false,
    text: "The active shop changed. Review the shop name and run the check again.",
  },
  not_connected: {
    ok: false,
    text: "No usable calendar connection was found. Reconnect Google below.",
  },
  token_expired: {
    ok: false,
    text: "The saved access has expired. This check doesn't renew it — try again after Gradia next syncs, or reconnect Google.",
  },
  permission_denied: {
    ok: false,
    text: "Calendar access was refused. Disconnect and reconnect, and allow calendar access when Google asks.",
  },
  calendar_not_found: {
    ok: false,
    text: "Couldn't find a primary calendar on the connected account.",
  },
  provider_unavailable: {
    ok: false,
    text: "The calendar service didn't answer normally. Try again in a few minutes.",
  },
  timeout: { ok: false, text: "The calendar took too long to answer. Try again in a few minutes." },
  invalid_response: {
    ok: false,
    text: "The calendar answered, but not in a form Gradia could read. Treat it as not readable.",
  },
  check_failed: { ok: false, text: "Couldn't run the check. Try again in a moment." },
}

/** Result line for the calendar read check (presentational, exported for tests). */
export function CalendarReadResult({ result }: { result: CalendarReadCheckResult }) {
  const msg = CALENDAR_READ_MESSAGES[result.state] ?? CALENDAR_READ_MESSAGES.check_failed
  const time = new Date(result.checkedAt)
  const when = Number.isNaN(time.getTime())
    ? null
    : time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return (
    <p
      data-calendar-read-state={result.state}
      className={msg.ok ? "text-xs text-foreground" : "text-xs text-destructive"}
    >
      <span className="font-medium">
        {msg.ok ? "Calendar readable" : "Calendar access unverified"}
        {result.shopName && result.state !== "shop_changed" ? ` for ${result.shopName}` : ""}
        {when ? ` (${when})` : ""}.
      </span>{" "}
      {msg.text}
    </p>
  )
}

export function EmailSettingsCard({
  shopId,
  initialConnected,
  initialMailConnected = initialConnected,
  initialAccountEmail,
  available,
  callbackStatus,
}: {
  shopId: string
  /** Connection truth from `connectionStatus()` — never the display email
   *  (UX-001: a mailbox connected with no display email is still connected). */
  initialConnected: boolean
  /** False when only the calendar was connected. */
  initialMailConnected?: boolean
  /** Display identity; may be null while connected. */
  initialAccountEmail: string | null
  /** Server-side availability (`integrationAvailability().email`). */
  available: boolean
  callbackStatus: CallbackStatus | null
}) {
  const router = useRouter()
  const [connected, setConnected] = React.useState(initialConnected)
  const [accountEmail, setAccountEmail] = React.useState(initialAccountEmail)
  const [pending, setPending] = React.useState(false)
  const toastedRef = React.useRef(false)
  const [calendarCheck, setCalendarCheck] = React.useState<CalendarReadCheckResult | null>(null)
  const [checkingCalendar, setCheckingCalendar] = React.useState(false)
  const checkSeqRef = React.useRef(0)

  async function handleCheckCalendar() {
    if (checkingCalendar) return
    const seq = ++checkSeqRef.current
    setCalendarCheck(null)
    setCheckingCalendar(true)
    let result: CalendarReadCheckResult
    try {
      result = await checkCalendarRead(shopId)
    } catch {
      result = {
        state: "check_failed",
        shopId: null,
        shopName: null,
        checkedAt: new Date().toISOString(),
      }
    }
    if (seq !== checkSeqRef.current) return // superseded (e.g. disconnected meanwhile)
    setCheckingCalendar(false)
    setCalendarCheck(result)
    if (result.state === "shop_changed") router.refresh()
  }

  React.useEffect(() => {
    if (toastedRef.current || !callbackStatus) return
    toastedRef.current = true
    const msg = CALLBACK_MESSAGES[callbackStatus]
    if (msg) {
      if (msg.kind === "success") toast.success(msg.text)
      else toast.error(msg.text)
    }
    // Strip the ?email=... param so a reload doesn't re-fire the toast.
    router.replace("/settings?manage=email#email", { scroll: false })
  }, [callbackStatus, router])

  const isConnected = connected

  async function handleDisconnect() {
    setPending(true)
    const result = await disconnectEmail()
    setPending(false)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    setConnected(false)
    setAccountEmail(null)
    checkSeqRef.current += 1
    setCheckingCalendar(false)
    setCalendarCheck(null)
    toast.success("Google disconnected.")
  }

  return (
    <Card id="email" className="scroll-mt-20 border-border/80">
      <CardHeader className="flex flex-row items-center gap-3 space-y-0">
        <div className="flex size-10 items-center justify-center rounded-lg bg-muted/60">
          <Mail className="size-5 text-primary" aria-hidden />
        </div>
        <div className="flex-1">
          <CardTitle className="flex items-center gap-1.5 text-base font-medium">
            Google Calendar and Gmail
            <HelpTip label="Email receptionist" text={STRINGS.help.settings.email} />
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Connect the calendar for bookings. Add Gmail when you want
            Gradia to draft email replies.
          </p>
        </div>
        {isConnected ? (
          <StatusPill
            tone="good"
            size="default"
            icon={<Check className="size-3" aria-hidden />}
          >
            Connected
          </StatusPill>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {isConnected ? (
          <>
            <div className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-sm">
              <span className="text-muted-foreground">Connected as </span>
              <span className="font-medium text-foreground">
                {accountEmail ?? STRINGS.connections.identityFallback.email}
              </span>
            </div>
            <div className="space-y-2 rounded-md border border-border/60 px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-foreground">Google Calendar</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCheckCalendar}
                  disabled={checkingCalendar || pending}
                >
                  {checkingCalendar ? (
                    <>
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                      Checking
                    </>
                  ) : (
                    "Check calendar access"
                  )}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Checks the next 24 hours on your primary calendar. No events are added or changed.
              </p>
              <div role="status" aria-live="polite">
                {calendarCheck ? <CalendarReadResult result={calendarCheck} /> : null}
              </div>
            </div>
            {initialMailConnected ? null : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2">
                <div>
                  <p className="text-sm font-medium text-foreground">Gmail isn&apos;t connected</p>
                  <p className="text-xs text-muted-foreground">
                    Email replies and email reminders stay off until you add it. Your calendar stays connected.
                  </p>
                </div>
                <a href="/api/aurinko/auth/start" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  <Mail className="size-4" aria-hidden />
                  Add Gmail
                </a>
              </div>
            )}
            <div className="flex items-center justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={handleDisconnect}
                disabled={pending}
              >
                {pending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                    Disconnecting
                  </>
                ) : (
                  "Disconnect"
                )}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Google asks you to confirm. Nothing is added to your calendar or
              sent from your email without your approval.
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {available ? (
                <>
                  <a href="/api/aurinko/auth/start" className={buttonVariants({ variant: "outline" })}>
                    <Mail className="size-4" aria-hidden />
                    Connect Gmail and Calendar
                  </a>
                  <a
                    href="/api/aurinko/auth/start?access=calendar"
                    className={buttonVariants({ variant: "default" })}
                  >
                    <Plug className="size-4" aria-hidden />
                    Connect Google Calendar
                  </a>
                </>
              ) : (
                <Button type="button" disabled>
                  {STRINGS.connections.notAvailable}
                </Button>
              )}
            </div>
            {!available ? (
              // Honest NOT AVAILABLE (UX-001): a server setting, not a roadmap item.
              <p className="text-xs text-muted-foreground">
                {STRINGS.connections.notAvailableReason.email}
              </p>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  )
}
