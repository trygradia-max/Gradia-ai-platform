"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import {
  removePublicIntakeTest,
  runPublicIntakeTest,
  type PublicFormEvidenceResult,
} from "@/app/actions/public-intake-tests"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import type { MarketingOptIn } from "@/lib/marketing-opt-in"
import { publicFormInstallSnippet } from "@/lib/public-form-install"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.connections.websiteProof
const when = (iso: string) =>
  `${new Date(iso).toLocaleString("en-US", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" })} UTC`

/**
 * What has been shown to work for one website form: the install code, a
 * removable synthetic test of Gradia's side, and the last real inquiry. The
 * three are separate claims and none of them says the site itself is verified.
 */
export function WebsiteFormProof({
  shopId,
  formId,
  enabled,
  appOrigin,
  evidence,
  optIn = null,
}: {
  shopId: string
  formId: string
  enabled: boolean
  appOrigin: string
  evidence: PublicFormEvidenceResult
  /** Approved marketing wording for the form, or null while there is none. */
  optIn?: MarketingOptIn | null
}) {
  const router = useRouter()
  const [busy, start] = React.useTransition()
  const [problem, setProblem] = React.useState<string | null>(null)
  const row = evidence.ok ? evidence.evidence.find((e) => e.form_id === formId) : undefined
  const openTest = row?.open_test_id ?? null
  const snippet = enabled ? publicFormInstallSnippet({ appOrigin, formId, optIn }) : null

  function act(work: () => Promise<{ ok: boolean; message: string }>) {
    if (busy) return
    setProblem(null)
    start(async () => {
      let result: { ok: boolean; message: string }
      try {
        result = await work()
      } catch {
        result = { ok: false, message: "The result is uncertain. Refresh before trying again." }
      }
      if (result.ok) toast.success(result.message)
      else setProblem(result.message)
      router.refresh()
    })
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(snippet ?? "")
      toast.success(T.copied)
    } catch {
      setProblem(T.copyFailed)
    }
  }

  return (
    <div className="space-y-2 border-t border-border pt-3">
      {evidence.ok ? (
        <p className="text-xs text-muted-foreground">
          {row?.last_inquiry_at ? T.lastInquiry(when(row.last_inquiry_at)) : T.noInquiry}{" "}
          {row?.last_test_passed_at ? T.tested(when(row.last_test_passed_at)) : T.neverTested}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{T.unread}</p>
      )}
      {openTest ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-foreground">{T.open}</p>
          <Button
            type="button"
            variant="outline"
            className="h-10"
            disabled={busy}
            onClick={() => act(() => removePublicIntakeTest({ shopId, testId: openTest }))}
          >
            {busy ? T.removing : T.remove}
          </Button>
        </div>
      ) : enabled && evidence.ok ? (
        <Button
          type="button"
          variant="outline"
          className="h-10"
          disabled={busy}
          onClick={() => act(() => runPublicIntakeTest({ shopId, formId }))}
        >
          {busy ? T.running : T.run}
        </Button>
      ) : null}
      {problem ? (
        <p role="alert" className="text-sm text-status-danger-fg">
          {problem}
        </p>
      ) : null}
      {enabled ? (
        <>
          <p className="text-xs text-muted-foreground">{T.scope}</p>
          {snippet ? (
            <details>
              <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-accent-text underline-offset-4 hover:underline">
                {T.install}
              </summary>
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">{T.installHelp}</p>
                <Label htmlFor={`website-snippet-${formId}`}>{T.snippetLabel}</Label>
                <textarea
                  id={`website-snippet-${formId}`}
                  readOnly
                  rows={8}
                  value={snippet}
                  className="w-full rounded-sm border border-border bg-background p-3 font-data text-xs text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                />
                <Button type="button" variant="outline" className="h-10" onClick={() => void copy()}>
                  {T.copy}
                </Button>
              </div>
            </details>
          ) : (
            <p className="text-xs text-muted-foreground">{T.noSnippet}</p>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">{T.disabled}</p>
      )}
    </div>
  )
}
