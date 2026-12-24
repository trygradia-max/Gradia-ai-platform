"use client"

import * as React from "react"
import { Loader2, Plus, Trash2 } from "lucide-react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { addOffer, removeOffer } from "@/app/actions/playbook"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.playbook.offers
const SELECT = "h-11 rounded-sm border border-border-control bg-background px-3 text-sm text-foreground"
export type OfferLine = { id: string; title: string; detail: string }

export function OffersPanel({ offers, services, today }: { offers: OfferLine[]; services: { id: string; name: string }[]; today: string }) {
  const router = useRouter()
  const ids = React.useId()
  const [adding, setAdding] = React.useState(false)
  const [busy, setBusy] = React.useState(false)

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const f = new FormData(e.currentTarget)
    const amount = Number(f.get("amount"))
    setBusy(true)
    const result = await addOffer({
      title: String(f.get("title")), serviceId: String(f.get("service")) || null, startsOn: String(f.get("starts")), endsOn: String(f.get("ends")),
      off: f.get("unit") === "percent" ? { percent: Math.trunc(amount) } : { dollars: amount },
    }).catch(() => ({ ok: false as const, error: STRINGS.playbook.failed }))
    setBusy(false)
    if (!result.ok) return void toast.error(result.error)
    setAdding(false)
    toast.success(STRINGS.playbook.saved)
    router.refresh()
  }
  async function remove(id: string) {
    const result = await removeOffer(id).catch(() => ({ ok: false as const, error: STRINGS.playbook.failed }))
    if (!result.ok) return void toast.error(result.error)
    router.refresh()
  }

  return (
    <div className="grid gap-3">
      {offers.length === 0 && !adding ? <p className="text-sm text-muted-foreground">{T.none}</p> : null}
      <ul className="divide-y divide-border empty:hidden">
        {offers.map((o) => (
          <li key={o.id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0"><p className="text-sm font-medium text-foreground">{o.title}</p><p className="text-sm text-muted-foreground">{o.detail}</p></div>
            <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label={T.end(o.title)} onClick={() => void remove(o.id)}><Trash2 className="size-4" aria-hidden /></Button>
          </li>
        ))}
      </ul>
      {adding ? (
        <form className="grid gap-3" onSubmit={(e) => void submit(e)}>
          <div className="grid gap-1"><Label htmlFor={`${ids}-n`}>{T.name}</Label><Input id={`${ids}-n`} name="title" required minLength={2} maxLength={80} placeholder={T.nameExample} className="h-11" /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1"><Label htmlFor={`${ids}-a`}>{T.off}</Label><div className="flex gap-2"><Input id={`${ids}-a`} name="amount" type="number" min={1} required className="font-data h-11 w-28" /><select name="unit" aria-label={T.off} className={SELECT}><option value="dollars">{T.dollars}</option><option value="percent">{T.percent}</option></select></div></div>
            <div className="grid gap-1"><Label htmlFor={`${ids}-s`}>{T.service}</Label><select id={`${ids}-s`} name="service" className={SELECT}><option value="">{T.everything}</option>{services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
            <div className="grid gap-1"><Label htmlFor={`${ids}-f`}>{T.starts}</Label><Input id={`${ids}-f`} name="starts" type="date" required defaultValue={today} className="h-11" /></div>
            <div className="grid gap-1"><Label htmlFor={`${ids}-e`}>{T.ends}</Label><Input id={`${ids}-e`} name="ends" type="date" required min={today} className="h-11" /></div>
          </div>
          <Button type="submit" className="min-h-11 gap-2 justify-self-start" disabled={busy}>{busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}{STRINGS.playbook.save}</Button>
        </form>
      ) : <Button type="button" variant="outline" className="min-h-11 gap-2 justify-self-start" onClick={() => setAdding(true)}><Plus className="size-4" aria-hidden />{T.add}</Button>}
    </div>
  )
}
