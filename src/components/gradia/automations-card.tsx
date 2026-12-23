"use client"

import * as React from "react"

import { HelpTip } from "@/components/gradia/help-tip"
import { STRINGS } from "@/lib/strings"
import { Loader2, Zap } from "lucide-react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import {
  saveAutomation,
  saveMailingAddress,
  turnOnAllFollowUps,
  type AutomationSettingsEntry,
  type FollowUpReach,
} from "@/app/actions/automations"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import type { AutomationMode } from "@/lib/types/database"
import { cn } from "@/lib/utils"

const T = STRINGS.pages.followUps

/**
 * Automation catalog (CRM C5) — toggles, not a builder. Each entry is a
 * plain-English sentence + on/off + approval|autopilot + editable template
 * + run history. Autopilot always rides the same send gates as everything
 * else; money/calendar entries can't offer it at all (hard floor).
 */
export function AutomationsCard({ initial, reach = null }: { initial: AutomationSettingsEntry[]; reach?: FollowUpReach | null }) {
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const carriedBy = !reach ? null : T.carriedBy[reach.text ? (reach.email ? "both" : "text") : reach.email ? "email" : "none"]

  async function allOn() {
    setBusy(true)
    const result = await turnOnAllFollowUps().catch(() => ({ ok: false as const, error: T.failed }))
    setBusy(false)
    if (!result.ok) return void toast.error(result.error)
    toast.success(T.allOnDone)
    router.refresh()
  }

  return (
    <Card className="border-border/60">
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5 font-display text-lg tracking-tight">
            {T.title}
            <HelpTip label={T.title} text={STRINGS.help.settings.automations} />
          </CardTitle>
        <p className="text-sm text-muted-foreground">{T.intro(initial.length)}</p>
        {carriedBy ? <p className="text-sm text-muted-foreground">{carriedBy}</p> : null}
        {initial.some((e) => !e.enabled) ? (
          <Button type="button" disabled={busy} onClick={allOn} className="min-h-11 gap-1.5 self-start justify-self-start">
            {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {T.allOn}
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        {reach ? <MailingAddress initial={reach.address} needed={reach.email} /> : null}
        <ul className="divide-y divide-border/60">
          {initial.map((entry) => (
            // Remounts when the saved state changes, so "Turn them all on" shows at once.
            <AutomationRow key={`${entry.key}:${entry.enabled}:${entry.mode}`} entry={entry} />
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function MailingAddress({ initial, needed }: { initial: string | null; needed: boolean }) {
  const A = T.address
  const [value, setValue] = React.useState(initial ?? "")
  const [saved, setSaved] = React.useState(initial ?? "")
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const result = await saveMailingAddress(value).catch(() => ({ ok: false as const, error: T.failed }))
    setBusy(false)
    if (!result.ok) return setError(result.error)
    setValue(result.address ?? "")
    setSaved(result.address ?? "")
    toast.success(result.address ? A.saved : A.cleared)
  }

  return (
    <form onSubmit={save} className="mb-4 space-y-2 border-b border-border/60 pb-4">
      <Label htmlFor="mailing-address">{A.label}</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input id="mailing-address" autoComplete="street-address" maxLength={200} value={value} placeholder={A.placeholder} onChange={(e) => setValue(e.target.value)} aria-describedby="mailing-address-help" aria-invalid={error ? true : undefined} className="flex-1" />
        <Button type="submit" variant="outline" disabled={busy || value.trim() === saved} className="min-h-11 sm:min-h-0">{A.save}</Button>
      </div>
      <p id="mailing-address-help" className="text-xs text-muted-foreground">{A.help}</p>
      {error ? <p role="alert" className="text-xs text-status-danger-fg">{error}</p> : needed && !saved ? <p className="text-xs text-status-warning-fg">{A.missing}</p> : null}
      <p className="text-xs text-muted-foreground">{T.consent}</p>
    </form>
  )
}

function AutomationRow({ entry }: { entry: AutomationSettingsEntry }) {
  const [enabled, setEnabled] = React.useState(entry.enabled)
  const [mode, setMode] = React.useState<AutomationMode>(entry.mode)
  const [template, setTemplate] = React.useState(entry.template)
  const [open, setOpen] = React.useState(false)
  const [saving, setSaving] = React.useState(false)

  const dirty =
    enabled !== entry.enabled || mode !== entry.mode || template !== entry.template

  async function save(next?: { enabled?: boolean; mode?: AutomationMode }) {
    setSaving(true)
    const result = await saveAutomation(entry.key, {
      enabled: next?.enabled ?? enabled,
      mode: next?.mode ?? mode,
      template,
    })
    setSaving(false)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.success("Saved.")
  }

  const history = [
    entry.stats.sent > 0 ? `${entry.stats.sent} sent` : null,
    entry.stats.staged > 0 ? `${entry.stats.staged} waiting` : null,
    entry.stats.recoveredBookings > 0
      ? `recovered ${entry.stats.recoveredBookings} booking${entry.stats.recoveredBookings === 1 ? "" : "s"}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ")

  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="min-w-0 text-left"
        >
          <p className="text-sm font-medium text-foreground">{entry.sentence}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {entry.detail}
            {history ? (
              <span className="font-data"> · {history}</span>
            ) : null}
          </p>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {enabled && mode === "autopilot" ? (
            <Zap className="size-3.5 text-primary" aria-label="Runs on Autopilot" />
          ) : null}
          <label className="inline-flex cursor-pointer items-center">
            <input
              type="checkbox"
              checked={enabled}
              disabled={saving}
              onChange={(e) => {
                setEnabled(e.target.checked)
                void save({ enabled: e.target.checked })
              }}
              className="size-4 accent-primary"
              aria-label={`Toggle: ${entry.sentence}`}
            />
          </label>
        </div>
      </div>

      {open ? (
        <div className="mt-3 space-y-3 border-t border-border/40 pt-3">
          <div className="flex items-center gap-3">
            <Select
              value={mode}
              onValueChange={(v) => {
                if (!v) return
                setMode(v as AutomationMode)
                void save({ mode: v as AutomationMode })
              }}
            >
              <SelectTrigger className="h-8 w-56 text-xs" disabled={!entry.autopilotAllowed}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="approval">Ask me first (Approvals)</SelectItem>
                {entry.autopilotAllowed ? (
                  <SelectItem value="autopilot">Send on its own (Autopilot)</SelectItem>
                ) : null}
              </SelectContent>
            </Select>
            {!entry.autopilotAllowed ? (
              <p className="text-xs text-muted-foreground">
                Always needs your approval — it touches money or the calendar.
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <p className="text-xs text-muted-foreground">
              Message — {"{customer_name}"}, {"{shop_name}"}, {"{quote_link}"},{" "}
              {"{review_link}"}, {"{services}"} fill in automatically.
              {entry.defaultTemplate === "" ? " Leave blank to keep the built-in copy." : ""}
            </p>
            <Textarea
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              placeholder={entry.defaultTemplate || "Built-in copy (drafted per customer)"}
              rows={3}
              className={cn("text-sm", saving && "opacity-60")}
            />
          </div>

          {dirty ? (
            <Button type="button" size="sm" disabled={saving} onClick={() => save()} className="gap-1.5">
              {saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              Save changes
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}
