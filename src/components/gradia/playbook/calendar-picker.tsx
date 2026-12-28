"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"

import { loadMyCalendars, pickMyCalendars } from "@/app/actions/playbook"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import type { CalendarOption } from "@/lib/shop-calendars"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.playbook.calendar

/** A shop with several bays or technicians often keeps a calendar for each. The owner ticks them once. */
export function CalendarPicker({ onSaved, onCancel }: { onSaved: () => void; onCancel?: () => void }) {
  const id = React.useId()
  const [options, setOptions] = React.useState<CalendarOption[] | null>(null)
  const [picked, setPicked] = React.useState<ReadonlySet<string>>(new Set())
  const [bookIn, setBookIn] = React.useState("")
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    let current = true
    loadMyCalendars().catch(() => ({ ok: false as const, error: T.listUnreadable })).then((result) => {
      if (!current) return
      if (!result.ok) return setError(result.error)
      setOptions(result.options)
      setPicked(new Set(result.options.filter((o) => o.picked).map((o) => o.id)))
      setBookIn(result.bookIn)
    })
    return () => { current = false }
  }, [])

  const canBook = (options ?? []).filter((o) => o.writable && picked.has(o.id))
  // Unticking the one bookings go on moves them to the first that's left.
  const target = canBook.find((o) => o.id === bookIn)?.id ?? canBook[0]?.id ?? ""

  async function save() {
    if (busy) return
    if (!target) return setError(T.pickOne)
    setBusy(true)
    setError(null)
    const result = await pickMyCalendars({ ids: [...picked], bookIn: target }).catch(() => ({ ok: false as const, error: STRINGS.playbook.failed }))
    setBusy(false)
    if (!result.ok) return setError(result.error)
    onSaved()
  }

  if (!options) return error ? <p role="alert" className="text-sm text-status-danger-fg">{error}</p> : <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />{T.listing}</p>
  return (
    <div className="grid gap-4">
      <fieldset className="grid gap-1">
        <legend className="text-sm font-medium text-foreground">{T.pickTitle}</legend>
        <p className="mb-2 text-sm text-muted-foreground">{T.pickBody}</p>
        {options.map((o) => (
          <label key={o.id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-foreground">
            <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={picked.has(o.id)} disabled={busy}
              onChange={(e) => { const on = e.target.checked; setPicked((all) => { const next = new Set(all); if (on) next.add(o.id); else next.delete(o.id); return next }) }} />
            <span className="min-w-0">
              <span className="block break-words">{o.name}</span>
              {o.main || !o.writable ? <span className="block text-xs text-muted-foreground">{o.main ? T.mainOne : T.readOnly}</span> : null}
            </span>
          </label>
        ))}
      </fieldset>
      {canBook.length > 1 ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-b`}>{T.bookIn}</Label>
          <select id={`${id}-b`} value={target} disabled={busy} onChange={(e) => setBookIn(e.target.value)} className="h-11 w-full rounded-sm border border-input bg-background px-3 text-sm text-foreground sm:max-w-sm">
            {canBook.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-status-danger-fg">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="min-h-11 gap-2" disabled={busy} onClick={() => void save()}>{busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}{T.savePick}</Button>
        {onCancel ? <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={onCancel}>{T.cancel}</Button> : null}
      </div>
    </div>
  )
}
