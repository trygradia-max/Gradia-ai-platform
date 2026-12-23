"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Briefcase, Check, Loader2, Plug } from "lucide-react"
import { toast } from "sonner"

import { checkJobberConnection } from "@/app/actions/check-jobber"
import { disconnectJobber } from "@/app/actions/shop"
import { HelpTip } from "@/components/gradia/help-tip"
import { Button, buttonVariants } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { StatusPill } from "@/components/ui/status-pill"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { JobberReadCheckResult, JobberReadState } from "@/lib/jobber-read-check"
import { STRINGS } from "@/lib/strings"

export type JobberCallbackStatus =
  | "ok"
  | "denied"
  | "missing_params"
  | "state_mismatch"
  | "token_exchange_failed"
  | "account_fetch_failed"
  | "save_failed"
  | null

/** Read access only — never phrased as proof that pushes to Jobber will work. */
const jobberCheckMessages: Record<JobberReadState, { ok: boolean; text: string }> = {
  connected: {
    ok: true,
    text: "Read access confirmed. Creating clients and requests still needs separate verification.",
  },
  no_shop: { ok: false, text: "Finish onboarding first." },
  shop_changed: {
    ok: false,
    text: "The active shop changed. Review the shop name and run the check again.",
  },
  not_connected: {
    ok: false,
    text: "No usable Jobber connection was found. Reconnect Jobber.",
  },
  token_expired: {
    ok: false,
    text: "The saved access has expired. This check doesn't renew it — try again after Gradia next syncs, or reconnect Jobber.",
  },
  account_mismatch: {
    ok: false,
    text: "The saved access reads a different Jobber account. Disconnect and reconnect Jobber.",
  },
  connection_changed: {
    ok: false,
    text: "The Jobber connection changed during the check. Refresh and run it again.",
  },
  permission_denied: {
    ok: false,
    text: "Jobber refused access. Disconnect and reconnect Jobber.",
  },
  provider_unavailable: {
    ok: false,
    text: "Jobber didn't answer normally. Try again in a few minutes.",
  },
  timeout: { ok: false, text: "Jobber took too long to answer. Try again in a few minutes." },
  graphql_error: {
    ok: false,
    text: "Jobber returned an error for the account read. Treat the connection as unverified.",
  },
  invalid_response: {
    ok: false,
    text: "Jobber answered, but not in a form Gradia could read. Treat the connection as unverified.",
  },
  check_failed: { ok: false, text: "Couldn't run the check. Try again in a moment." },
}

export function jobberCheckMessage(result: JobberReadCheckResult) {
  return jobberCheckMessages[result.state] ?? jobberCheckMessages.check_failed
}

/** Result line for the Jobber read check (presentational, exported for tests). */
export function JobberCheckResult({ result }: { result: JobberReadCheckResult }) {
  const msg = jobberCheckMessage(result)
  const time = new Date(result.checkedAt)
  const when = Number.isNaN(time.getTime())
    ? null
    : time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return (
    <p
      data-jobber-read-state={result.state}
      className={msg.ok ? "text-xs text-foreground" : "text-xs text-destructive"}
    >
      <span className="font-medium">
        {msg.ok ? "Jobber readable" : "Jobber access unverified"}
        {result.shopName && result.state !== "shop_changed" ? ` for ${result.shopName}` : ""}
        {when ? ` (${when})` : ""}.
      </span>{" "}
      {msg.text}
    </p>
  )
}

export function JobberSettingsCard({
  shopId,
  initialAccountName,
  jobberConfigured,
  callbackStatus,
}: {
  shopId: string
  initialAccountName: string | null
  jobberConfigured: boolean
  callbackStatus?: JobberCallbackStatus
}) {
  const router = useRouter()
  const { confirm, dialog: confirmDialog } = useConfirm()
  const [accountName, setAccountName] = React.useState(initialAccountName)
  const [pending, setPending] = React.useState<null | "disconnect" | "check">(null)
  // A result belongs to the shop id that requested it; it is hidden as soon
  // as the rendered shop id differs.
  const [checkState, setCheckState] = React.useState<{
    forShopId: string
    result: JobberReadCheckResult
  } | null>(null)
  const check = checkState?.forShopId === shopId ? checkState.result : null
  const checkSeqRef = React.useRef(0)
  const toastedRef = React.useRef(false)
  const isConnected = Boolean(accountName)

  async function handleCheck() {
    if (pending !== null) return
    const requestedFor = shopId
    const seq = ++checkSeqRef.current
    setCheckState(null)
    setPending("check")
    let result: JobberReadCheckResult
    try {
      result = await checkJobberConnection(requestedFor)
    } catch {
      result = { state: "check_failed", shopId: null, shopName: null, checkedAt: new Date().toISOString() }
    }
    setPending((p) => (p === "check" ? null : p))
    if (seq !== checkSeqRef.current) return // superseded (e.g. disconnected meanwhile)
    setCheckState({ forShopId: requestedFor, result })
    const msg = jobberCheckMessage(result)
    if (msg.ok) toast.success("Jobber connection checked.")
    else toast.error("Couldn't verify the Jobber connection.")
    if (result.state === "shop_changed" || result.state === "connection_changed") router.refresh()
  }

  // Surface OAuth callback outcomes as toasts. Ref-guarded so a
  // re-render doesn't fire it twice; URL stripped after so reload
  // doesn't either.
  React.useEffect(() => {
    if (toastedRef.current || !callbackStatus) return
    toastedRef.current = true
    switch (callbackStatus) {
      case "ok":
        toast.success("Jobber connected.")
        break
      case "denied":
        toast.error("Permission was denied on Jobber.")
        break
      case "missing_params":
      case "state_mismatch":
        toast.error("Connection token mismatch — try again.")
        break
      case "token_exchange_failed":
        toast.error("Jobber rejected the auth code — try again.")
        break
      case "account_fetch_failed":
        toast.error(
          "Connected, but couldn't read account info. Try reconnecting."
        )
        break
      case "save_failed":
        toast.error("Couldn't save the connection. Try again.")
        break
    }
    router.replace("/settings?manage=jobber#jobber", { scroll: false })
  }, [callbackStatus, router])

  async function handleDisconnect() {
    const ok = await confirm({
      title: "Disconnect Jobber?",
      description:
        "Approved bookings will stop pushing to Jobber until you reconnect.",
      confirmLabel: "Disconnect",
      tone: "destructive",
    })
    if (!ok) return
    setPending("disconnect")
    const result = await disconnectJobber(shopId)
    setPending(null)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    setAccountName(null)
    checkSeqRef.current += 1
    setCheckState(null)
    toast.success("Jobber disconnected.")
  }

  return (
    <Card id="jobber" className="scroll-mt-20 border-border/80">
      {confirmDialog}
      <CardHeader className="flex flex-row items-center gap-3 space-y-0">
        <div className="flex size-10 items-center justify-center rounded-lg bg-muted/60">
          <Briefcase className="size-5 text-primary" aria-hidden />
        </div>
        <div className="flex-1">
          <CardTitle className="flex items-center gap-1.5 text-base font-medium">
            Jobber
            <HelpTip label="Jobber" text={STRINGS.help.settings.crm} />
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Match approved leads to clients. Approved bookings go to Jobber as requests.
            Changes in Jobber do not flow back to Gradia.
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
            <p className="text-sm text-muted-foreground">
              Connected to <span className="font-medium text-foreground">{accountName}</span>.
              After approval, Gradia tries to match or create a client and send a request. Check Jobber before scheduling a job.
            </p>
            <div className="space-y-2 rounded-md border border-border/60 px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-foreground">Connection check</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCheck}
                  disabled={pending !== null}
                >
                  {pending === "check" ? (
                    <>
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                      Checking
                    </>
                  ) : (
                    "Check Jobber connection"
                  )}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Reads your Jobber account ID only. Nothing in Jobber or Gradia is changed.
              </p>
              <div role="status" aria-live="polite">
                {check ? <JobberCheckResult result={check} /> : null}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={handleDisconnect}
                disabled={pending !== null}
                className="h-11 sm:h-9"
              >
                {pending === "disconnect" ? (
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
              Sign in with Jobber and choose the business you want to link. Gradia stores the connection token encrypted and never sees your password.
            </p>
            <div className="flex items-center justify-end">
              {jobberConfigured ? (
                <a
                  href="/api/jobber/auth/start"
                  className={`${buttonVariants({ variant: "default" })} h-11 sm:h-9`}
                >
                  <Plug className="size-4" aria-hidden />
                  Connect Jobber
                </a>
              ) : (
                <Button type="button" disabled className="h-11 sm:h-9">
                  {STRINGS.connections.notAvailable}
                </Button>
              )}
            </div>
            {!jobberConfigured ? (
              // Honest NOT AVAILABLE (UX-001): owner terms, no env var names.
              <p className="text-xs text-muted-foreground">
                {STRINGS.connections.notAvailableReason.crm}
              </p>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  )
}
