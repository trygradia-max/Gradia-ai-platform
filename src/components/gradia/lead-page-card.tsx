"use client"

import * as React from "react"
import { Copy, ExternalLink, Link2, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { configurePublicIntakeForm, listPublicIntakeForms } from "@/app/actions/public-intake-forms"
import type { WebsiteIntakeInitial } from "@/components/gradia/website-intake-card"
import { Button, buttonVariants } from "@/components/ui/button"
import { leadPageAvailable, leadPageForm, leadPageUrl } from "@/lib/lead-page"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

const T = STRINGS.pages.leadPage

/** One tap gives a shop a working inquiry page. It is an ordinary intake form whose address is Gradia's. */
export function LeadPageCard({ shopId, appOrigin, initial, onChange }: {
  shopId: string
  appOrigin: string
  initial: WebsiteIntakeInitial
  onChange?: (forms: WebsiteIntakeInitial) => void
}) {
  const [forms, setForms] = React.useState(initial)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  // A retry after a lost answer reuses the same page instead of making a second one.
  const newId = React.useRef<string | null>(null)
  const page = forms.ok ? leadPageForm(forms.forms, appOrigin) : undefined
  const available = leadPageAvailable(appOrigin)

  async function set(enabled: boolean) {
    if (busy) return
    setBusy(true)
    setError(null)
    const formId = page?.id ?? (newId.current ??= crypto.randomUUID())
    try {
      await configurePublicIntakeForm({ shopId, formId, origin: appOrigin, enabled, revision: page?.revision ?? 0 })
      // The list is the proof, including when the save's own answer was lost.
      const fresh = await listPublicIntakeForms(shopId)
      if (fresh.ok) {
        setForms(fresh)
        onChange?.(fresh)
      }
      if (!fresh.ok || leadPageForm(fresh.forms, appOrigin)?.enabled !== enabled) setError(T.failed)
    } catch {
      setError(T.failed)
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(leadPageUrl(appOrigin, page!.id))
      toast.success(T.copied)
    } catch {
      toast.error(STRINGS.pages.team.copyFailed)
    }
  }

  return (
    <section aria-labelledby="lead-page-title" className="space-y-4 rounded-md border border-border bg-card p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <Link2 className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 space-y-1">
          <h3 id="lead-page-title" className="text-sm font-medium text-foreground">{page?.enabled ? T.on : T.title}</h3>
          <p className="text-sm text-muted-foreground">{page && !page.enabled ? T.offNote : T.body}</p>
        </div>
      </div>
      {!forms.ok || !available ? (
        <p className="text-sm text-muted-foreground">{forms.ok ? T.unavailable : T.failed}</p>
      ) : page?.enabled ? (
        <>
          <p className="font-data break-all rounded-sm bg-muted/50 px-3 py-2 text-xs text-foreground">{leadPageUrl(appOrigin, page.id)}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="min-h-11 gap-2" onClick={() => void copy()}><Copy className="size-4" aria-hidden />{T.copy}</Button>
            <a href={leadPageUrl(appOrigin, page.id)} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: "outline" }), "min-h-11 gap-2")}>
              <ExternalLink className="size-4" aria-hidden />{T.open}
            </a>
            <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => void set(false)}>{T.off}</Button>
          </div>
        </>
      ) : (
        <Button type="button" className="min-h-11 gap-2" disabled={busy} onClick={() => void set(true)}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {busy ? T.working : page ? T.turnOn : T.create}
        </Button>
      )}
      {error ? <p role="alert" className="text-sm text-status-danger-fg">{error}</p> : null}
    </section>
  )
}
