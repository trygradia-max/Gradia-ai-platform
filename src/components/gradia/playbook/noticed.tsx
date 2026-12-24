"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { decideSuggestion } from "@/app/actions/playbook"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { SuggestionKind } from "@/lib/calendar-learning"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.playbook
export type NoticedItem = { id: string; kind: SuggestionKind; question: string; from: string; minutes: number | null }

/** One question at a time is enough to keep the Playbook right. A price is always the owner's to type. */
export function Noticed({ items }: { items: NoticedItem[] }) {
  if (items.length === 0) return null
  return (
    <section aria-labelledby="noticed-heading" className="rounded-md border border-border-control bg-card p-4 shadow-sm sm:p-5">
      <h2 id="noticed-heading" className="text-base font-semibold text-foreground">{T.noticed.title}</h2>
      <p className="text-sm text-muted-foreground">{T.noticed.body}</p>
      <ul className="mt-3 divide-y divide-border">{items.map((item) => <Row key={item.id} item={item} />)}</ul>
    </section>
  )
}

function Row({ item }: { item: NoticedItem }) {
  const router = useRouter()
  const ids = React.useId()
  const [busy, setBusy] = React.useState(false)
  const [price, setPrice] = React.useState("")
  const [hours, setHours] = React.useState(item.minutes === null ? "" : String(Math.round((item.minutes / 60) * 100) / 100))
  const asksPrice = item.kind === "service_price" || item.kind === "new_service"

  async function decide(accept: boolean) {
    if (busy) return
    const priceDollars = Number(price.replace(/[$,\s]/g, ""))
    const minutes = Math.round(Number(hours) * 60)
    if (accept && ((asksPrice && !(priceDollars > 0)) || (item.kind === "new_service" && !(minutes >= 10)))) return void toast.error(T.menu.incomplete)
    setBusy(true)
    const result = await decideSuggestion({ id: item.id, accept, ...(accept && asksPrice ? { priceDollars } : {}), ...(accept && item.kind === "new_service" ? { minutes } : {}) }).catch(() => ({ ok: false as const, error: T.failed }))
    setBusy(false)
    if (!result.ok) toast.error(result.error)
    else if (accept) toast.success(T.saved)
    router.refresh()
  }
  return (
    <li className="grid gap-3 py-3">
      <div>
        <p className="text-sm font-medium text-foreground">{item.question}</p>
        <p className="text-xs text-muted-foreground">{item.from}</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        {asksPrice ? <div><Label htmlFor={`${ids}-p`} className="mb-1 block text-xs text-muted-foreground">{T.menu.price}</Label><Input id={`${ids}-p`} inputMode="decimal" placeholder="$" value={price} onChange={(e) => setPrice(e.target.value)} className="font-data h-11 w-28" /></div> : null}
        {item.kind === "new_service" ? <div><Label htmlFor={`${ids}-h`} className="mb-1 block text-xs text-muted-foreground">{T.menu.hours}</Label><Input id={`${ids}-h`} inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} className="font-data h-11 w-24" /></div> : null}
        <Button type="button" className="min-h-11 gap-2" disabled={busy} onClick={() => void decide(true)}>{busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}{item.kind === "new_service" ? T.noticed.add : asksPrice ? T.save : T.noticed.yes}</Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void decide(false)}>{T.noticed.no}</Button>
      </div>
    </li>
  )
}
