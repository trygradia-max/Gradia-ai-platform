"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { previewUrableCustomers } from "@/app/actions/preview-urable"
import { Button } from "@/components/ui/button"

export function UrableImport({ shopId, onPreview }: {
  shopId: string
  onPreview: (file: File, message: string) => void
}) {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState("")
  const key = React.useRef<HTMLInputElement>(null)
  const running = React.useRef(false)
  async function preview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (running.current || !key.current) return
    const secret = key.current.value.trim()
    key.current.value = ""
    if (!secret) return setError("Enter a read-only Urable key.")
    running.current = true
    setBusy(true)
    setError("")
    try {
      const result = await previewUrableCustomers(shopId, secret)
      if (!result.ok) return setError(result.error)
      onPreview(
        new File([result.csv], "urable-customers.csv", { type: "text/csv" }),
        result.limited
          ? `Showing ${result.count} contacts from the latest 500 records. For a larger list, use a CSV instead.`
          : `${result.count} Urable contact${result.count === 1 ? "" : "s"} ready for review.`
      )
    } catch {
      setError("Couldn't reach Urable. Try again or choose a CSV.")
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return (
    <form onSubmit={preview} className="space-y-3 rounded-xl border border-border bg-card p-5" aria-busy={busy}>
      <h2 className="font-medium">Preview your Urable customers</h2>
      <p className="text-sm text-muted-foreground" id="urable-access">
        In Urable, open Settings → Developer → API Keys. Create a key with only <code>customers:read</code>.
        Gradia uses it once to read names, phones and emails from up to 500 recent customer records.
        We don’t save your key. Revoke it in Urable after the preview.
      </p>
      <label className="block text-sm font-medium" htmlFor="urable-key">Read-only API key</label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input id="urable-key" ref={key} type="password" autoComplete="off" spellCheck={false}
          aria-describedby="urable-access" disabled={busy} required maxLength={512}
          className="h-11 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-base focus-visible:outline-primary" />
        <Button type="submit" className="h-11" disabled={busy}>
          {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
          {busy ? "Reading customers…" : "Preview customers"}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  )
}
