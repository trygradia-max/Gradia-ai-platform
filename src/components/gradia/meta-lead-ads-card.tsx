"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Megaphone } from "lucide-react"
import { toast } from "sonner"

import {
  cancelMetaLeadPick,
  connectMetaLeadPage,
  disconnectMetaLeadPage,
  type MetaLeadAdsState,
  type MetaLeadPage,
} from "@/app/actions/meta-lead-ads"
import { HelpTip } from "@/components/gradia/help-tip"
import { MotionCard } from "@/components/gradia/motion/motion-card"
import { Button, buttonVariants } from "@/components/ui/button"
import { StatusPill } from "@/components/ui/status-pill"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

const T = STRINGS.connections.metaLeads
const when = (iso: string) =>
  `${new Date(iso).toLocaleString("en-US", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" })} UTC`

function pageStatus(page: MetaLeadPage): { tone: "good" | "warn" | "muted"; label: string } {
  if (page.failing) return { tone: "warn", label: T.status.failing }
  if (!page.verified) return { tone: "warn", label: T.status.unverified }
  return page.lastLeadAt ? { tone: "good", label: T.status.ready } : { tone: "muted", label: T.status.test }
}

/** Owner connection for lead ads. Signing in never binds a page: choosing one is a separate confirmed step. */
export function MetaLeadAdsCard({ state, callbackStatus }: { state: MetaLeadAdsState; callbackStatus: string | null }) {
  const router = useRouter()
  const [busy, start] = React.useTransition()
  const [problem, setProblem] = React.useState<string | null>(
    callbackStatus && Object.hasOwn(T.callback, callbackStatus)
      ? T.callback[callbackStatus as keyof typeof T.callback]
      : null,
  )
  const [chosen, setChosen] = React.useState<string | null>(null)
  const [confirmed, setConfirmed] = React.useState(false)

  function act(work: () => Promise<{ ok: boolean; message: string }>) {
    if (busy) return
    setProblem(null)
    start(async () => {
      try {
        const result = await work()
        if (result.ok) toast.success(result.message)
        else setProblem(result.message)
      } catch {
        setProblem(T.uncertain)
      }
      setConfirmed(false)
      router.refresh()
    })
  }

  const pages = state.pages
  return (
    <MotionCard interactive={false} className="space-y-4 p-6">
      <div className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
          <Megaphone className="size-4" aria-hidden />
        </div>
        <div className="space-y-1">
          <p className="flex items-center gap-1.5 font-medium text-foreground">
            {T.title}
            <HelpTip label={T.title} text={T.help} />
          </p>
          <p className="max-w-prose text-sm text-muted-foreground">{T.intro}</p>
        </div>
      </div>

      {problem ? (
        <p role="alert" className="max-w-prose rounded-md bg-status-danger-bg px-4 py-3 text-sm text-status-danger-fg">
          {problem}
        </p>
      ) : null}

      {pages === null ? (
        <p className="text-sm text-muted-foreground">{T.unread}</p>
      ) : pages.length === 0 ? (
        <p className="text-sm text-muted-foreground">{T.none}</p>
      ) : (
        <ul className="space-y-3">
          {pages.map((page) => {
            const status = pageStatus(page)
            return (
              <li key={page.pageId} className="space-y-2 rounded-md bg-raised px-4 py-3 ring-1 ring-border">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="break-words text-sm font-medium text-foreground">{page.name}</p>
                  <StatusPill tone={status.tone}>{status.label}</StatusPill>
                </div>
                <p className="text-xs text-muted-foreground">{page.lastLeadAt ? T.lastLead(when(page.lastLeadAt)) : T.noLead}</p>
                <Button
                  type="button"
                  variant="outline"
                  className="h-10"
                  disabled={busy}
                  onClick={() => act(() => disconnectMetaLeadPage({ pageId: page.pageId }))}
                >
                  {busy ? T.disconnecting : T.disconnect}
                </Button>
              </li>
            )
          })}
        </ul>
      )}

      {state.choicesFailed ? <p role="alert" className="text-sm text-status-danger-fg">{T.pagesFailed}</p> : null}

      {state.choices ? (
        <form
          className="space-y-3 border-t border-border pt-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (chosen && confirmed) act(() => connectMetaLeadPage({ pageId: chosen, confirmed: true }))
          }}
        >
          {state.choices.length === 0 ? (
            <p className="text-sm text-muted-foreground">{T.pickNone}</p>
          ) : (
            <>
              <fieldset className="space-y-1" disabled={busy}>
                <legend className="text-sm font-medium text-foreground">{T.pickTitle}</legend>
                {state.choices.map((choice) => (
                  <label key={choice.pageId} className="flex min-h-11 items-center gap-2 text-sm text-foreground">
                    <input
                      type="radio"
                      name="meta-page"
                      className="size-4 accent-primary"
                      disabled={!choice.canConnect}
                      checked={chosen === choice.pageId}
                      onChange={() => {
                        setChosen(choice.pageId)
                        setConfirmed(false)
                      }}
                    />
                    <span className="min-w-0 break-words">
                      {choice.name} <span className="font-data text-xs text-muted-foreground">{choice.pageId}</span>
                      {choice.canConnect ? null : <span className="block text-xs text-muted-foreground">{T.noPermission}</span>}
                    </span>
                  </label>
                ))}
              </fieldset>
              <label className="flex min-h-11 items-start gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  className="mt-1 size-4 accent-primary"
                  disabled={busy || !chosen}
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                {T.confirm}
              </label>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            {state.choices.length > 0 ? (
              <Button type="submit" className="h-10" disabled={busy || !chosen || !confirmed}>
                {busy ? T.connecting : T.connectPage}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" className="h-10" disabled={busy} onClick={() => act(cancelMetaLeadPick)}>
              {T.cancel}
            </Button>
          </div>
        </form>
      ) : state.configured ? (
        // A full page load: the route answers with a redirect to Facebook.
        <a href="/api/meta-lead-ads/auth/start" className={cn(buttonVariants({ variant: pages?.length ? "outline" : "default" }), "h-10")}>
          {pages?.length ? T.reconnect : T.connect}
        </a>
      ) : (
        <p className="text-sm text-muted-foreground">{T.unavailable}</p>
      )}

      <Link href="/privacy#facebook-leads" className="flex min-h-11 w-fit items-center text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
        {STRINGS.privacy.leadsLink}
      </Link>
    </MotionCard>
  )
}
