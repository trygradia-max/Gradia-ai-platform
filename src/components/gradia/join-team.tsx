"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { runTeamCommand } from "@/app/actions/team"
import { Button, buttonVariants } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/client"
import { cn } from "@/lib/utils"

const T = STRINGS.pages.join
const KEY = "gradia:invite"
const TOKEN = /^[a-f0-9]{64}$/

/** Kept in this browser only while the person signs in, then removed. It works only for the invited email. */
function takeInvite(): string | null {
  const fromLink = window.location.hash.slice(1)
  try {
    if (TOKEN.test(fromLink)) window.localStorage.setItem(KEY, fromLink)
    const kept = window.localStorage.getItem(KEY)
    if (fromLink) window.history.replaceState(null, "", window.location.pathname)
    return kept && TOKEN.test(kept) ? kept : null
  } catch {
    // Storage is off in this browser. The link still works for someone already signed in.
    return TOKEN.test(fromLink) ? fromLink : null
  }
}
function forgetInvite() {
  try { window.localStorage.removeItem(KEY) } catch { /* nothing was kept */ }
}

type State = { step: "checking" | "missing" | "sign-in" | "joining" } | { step: "ready" | "failed"; email: string }

export function JoinTeam() {
  const router = useRouter()
  const token = React.useRef<string | null>(null)
  const [state, setState] = React.useState<State>({ step: "checking" })

  React.useEffect(() => {
    let cancelled = false
    void (async () => {
      token.current = takeInvite()
      const next: State = token.current
        ? await createClient().auth.getUser()
            .then(({ data }): State => (data.user?.email ? { step: "ready", email: data.user.email } : { step: "sign-in" }))
            .catch((): State => ({ step: "sign-in" }))
        : { step: "missing" }
      if (!cancelled) setState(next)
    })()
    return () => { cancelled = true }
  }, [])

  async function join(email: string) {
    setState({ step: "joining" })
    const result = await runTeamCommand({ operation: "accept", token: token.current }).catch(() => ({ ok: false }))
    if (!result.ok) return setState({ step: "failed", email })
    forgetInvite()
    router.replace("/team")
  }

  async function switchAccount() {
    await createClient().auth.signOut({ scope: "local" }).catch(() => {})
    router.push("/login?next=/join")
  }

  return (
    <div className="space-y-4" aria-live="polite">
      <h1 className="text-xl font-semibold">{T.title}</h1>
      {state.step === "checking" ? <p className="text-base text-muted-foreground">{T.checking}</p> : null}
      {state.step === "missing" ? <p className="text-base text-muted-foreground">{T.missing}</p> : null}
      {state.step === "sign-in" ? (
        <>
          <p className="text-base text-muted-foreground">{T.signInHelp}</p>
          <Link href="/login?next=/join" className={cn(buttonVariants(), "min-h-11 w-full")}>{T.signIn}</Link>
        </>
      ) : null}
      {state.step === "ready" || state.step === "failed" ? <p className="text-base text-muted-foreground">{T.ready(state.email)}</p> : null}
      {state.step === "failed" ? <p role="alert" className="text-sm text-status-danger-fg">{T.failed}</p> : null}
      {state.step === "ready" || state.step === "joining" ? (
        <Button type="button" className="min-h-11 w-full" disabled={state.step === "joining"} onClick={() => state.step === "ready" && void join(state.email)}>
          {state.step === "joining" ? T.joining : T.join}
        </Button>
      ) : null}
      {state.step === "ready" || state.step === "failed" ? (
        <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => void switchAccount()}>{T.other}</Button>
      ) : null}
    </div>
  )
}
