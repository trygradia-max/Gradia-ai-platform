"use client"

import * as React from "react"
import { Loader2, Plus, X } from "lucide-react"
import { toast } from "sonner"

import { saveShopHours } from "@/app/actions/playbook"
import { HoursFields } from "@/components/gradia/onboarding-launch-steps"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { DayOff } from "@/lib/playbook"
import { dayOffLabel } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import type { WorkingHours } from "@/lib/working-hours"

const T = STRINGS.playbook.hours
export type ShopHours = { hours: WorkingHours; openHolidays: boolean; bays: number; daysOff: DayOff[] }

/** One form for when the shop works. Saving is the owner's yes, even when nothing was changed. */
export function HoursForm({ initial, today, onSaved }: { initial: ShopHours; today: string; onSaved?: () => void }) {
  const ids = React.useId()
  const [value, setValue] = React.useState(initial)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [off, setOff] = React.useState<DayOff | null>(null)
  const set = (patch: Partial<ShopHours>) => setValue((v) => ({ ...v, ...patch }))

  async function save() {
    if (busy) return
    setBusy(true)
    setError(null)
    // A day off that was typed but not added is still meant.
    const daysOff = off?.from ? [...value.daysOff, { ...off, to: off.to || off.from }] : value.daysOff
    const result = await saveShopHours({ ...value, daysOff: daysOff.filter((d) => d.to >= today) }).catch(() => ({ ok: false as const, error: STRINGS.playbook.failed }))
    setBusy(false)
    if (!result.ok) return setError(result.error)
    set({ daysOff })
    setOff(null)
    toast.success(STRINGS.playbook.saved)
    onSaved?.()
  }

  return (
    <div className="grid gap-5">
      <HoursFields hours={value.hours} onChange={(hours) => set({ hours })} />
      <label className="flex min-h-11 cursor-pointer items-start gap-3">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={value.openHolidays} onChange={(e) => set({ openHolidays: e.target.checked })} />
        <span><span className="block text-sm font-medium text-foreground">{T.holidays}</span><span className="block text-sm text-muted-foreground">{T.holidaysHelp}</span></span>
      </label>
      <div className="grid gap-1.5">
        <Label htmlFor={`${ids}-b`}>{T.bays}</Label>
        <Input id={`${ids}-b`} type="number" min={1} max={20} value={value.bays} onChange={(e) => set({ bays: Math.max(1, Math.min(20, Math.trunc(Number(e.target.value)) || 1)) })} className="font-data h-11 w-24" aria-describedby={`${ids}-bh`} />
        <p id={`${ids}-bh`} className="text-sm text-muted-foreground">{T.baysHelp}</p>
      </div>
      <div className="grid gap-2">
        <p className="text-sm font-medium text-foreground">{T.daysOff}</p>
        {value.daysOff.length === 0 && !off ? <p className="text-sm text-muted-foreground">{T.noDaysOff}</p> : null}
        <ul className="flex flex-wrap gap-2 empty:hidden">
          {value.daysOff.map((d) => (
            <li key={`${d.from}${d.to}${d.label}`} className="flex items-center gap-1 rounded-full border border-border pl-3 text-sm text-foreground">
              {dayOffLabel(d)}{d.label ? <span className="text-muted-foreground">· {d.label}</span> : null}
              <button type="button" className="flex size-9 items-center justify-center rounded-full text-muted-foreground hover:text-foreground" aria-label={T.remove(dayOffLabel(d))} onClick={() => set({ daysOff: value.daysOff.filter((x) => x !== d) })}><X className="size-3.5" aria-hidden /></button>
            </li>
          ))}
        </ul>
        {off ? (
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="grid gap-1"><Label htmlFor={`${ids}-f`}>{T.from}</Label><Input id={`${ids}-f`} type="date" min={today} value={off.from} onChange={(e) => setOff({ ...off, from: e.target.value, to: off.to < e.target.value ? e.target.value : off.to })} className="h-11" /></div>
            <div className="grid gap-1"><Label htmlFor={`${ids}-t`}>{T.to}</Label><Input id={`${ids}-t`} type="date" min={off.from || today} value={off.to} onChange={(e) => setOff({ ...off, to: e.target.value })} className="h-11" /></div>
            <div className="grid gap-1"><Label htmlFor={`${ids}-w`}>{T.why}</Label><Input id={`${ids}-w`} maxLength={60} value={off.label} onChange={(e) => setOff({ ...off, label: e.target.value })} className="h-11" /></div>
          </div>
        ) : (
          <Button type="button" variant="outline" className="min-h-11 gap-2 justify-self-start" onClick={() => setOff({ from: "", to: "", label: "" })}><Plus className="size-4" aria-hidden />{T.addDayOff}</Button>
        )}
      </div>
      {error ? <p role="alert" className="text-sm text-status-danger-fg">{error}</p> : null}
      <Button type="button" className="min-h-11 gap-2 justify-self-start" disabled={busy} onClick={() => void save()}>
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}{STRINGS.playbook.looksRight}
      </Button>
    </div>
  )
}
