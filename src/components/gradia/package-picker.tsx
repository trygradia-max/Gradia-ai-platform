"use client"

import * as React from "react"
import { Check, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { buyPack, choosePackage, openBillingPortal, type BillingLink } from "@/app/actions/packages"
import { Button } from "@/components/ui/button"
import { isSold, nextTier, PACKAGES, PACKS, SOLD_TIERS, TIERS, type PackKind, type Tier } from "@/lib/packages"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

const T = STRINGS.packages
const usd = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100)

/** The packages on sale, side by side, each building on the last. A retired one shows only to a shop that has it. Every button leads to Stripe's own page. */
export function PackagePicker({ current, open, canManage }: { current: Tier | null; open: boolean; canManage: boolean }) {
  const [busy, setBusy] = React.useState<string | null>(null)
  async function go(key: string, make: () => Promise<BillingLink>) {
    if (busy) return
    setBusy(key)
    const result = await make().catch(() => ({ ok: false as const, error: T.failed }))
    if (result.ok) window.location.assign(result.url)
    else {
      toast.error(result.error)
      setBusy(null)
    }
  }
  const label = (key: string, text: string) => (busy === key ? <Loader2 className="size-4 animate-spin" aria-label={text} /> : text)
  const upgrade = current ? nextTier(current) : SOLD_TIERS[SOLD_TIERS.length - 1]
  const shown = TIERS.filter((t) => isSold(t) || t === current)
  const packs = current ? (Object.keys(PACKS) as PackKind[]).filter((k) => k === "credit" || PACKAGES[current].voiceMinutes > 0) : []

  return (
    <section aria-labelledby="packages-heading" className="grid gap-4">
      <header className="grid gap-1">
        <h2 id="packages-heading" className="text-base font-semibold text-foreground">{T.heading}</h2>
        <p className="text-sm text-muted-foreground">{open ? T.subhead : `${T.subhead} ${T.notOpen}`}</p>
      </header>
      <ul className={cn("grid gap-4", shown.length > 2 ? "lg:grid-cols-3" : shown.length > 1 ? "md:grid-cols-2" : "max-w-md")}>
        {shown.map((tier, i) => {
          const p = PACKAGES[tier]
          const mine = tier === current
          // Whatever a hidden package in between adds is still part of this one.
          const adds = TIERS.slice(i > 0 ? TIERS.indexOf(shown[i - 1]) + 1 : 0, TIERS.indexOf(tier) + 1).flatMap((t) => PACKAGES[t].adds)
          return (
            <li key={tier} id={tier} className={cn("flex scroll-mt-6 flex-col gap-4 rounded-md border bg-card p-4 shadow-sm sm:p-5", mine || tier === upgrade ? "border-border-control" : "border-border")}>
              <div className="grid gap-1">
                <p className="flex min-h-6 items-center justify-between gap-2 text-sm font-semibold text-foreground">
                  {p.name}
                  {mine || (tier === upgrade && shown.length > 1) ? <span className="rounded-full border border-border px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{mine ? T.current : T.bestNext}</span> : null}
                </p>
                <p className="text-foreground"><span className="font-data text-2xl font-semibold">{usd(p.priceCents)}</span> <span className="text-sm text-muted-foreground">{T.perMonth}</span></p>
                <p className="text-sm text-muted-foreground">{T.fit[tier]}</p>
                <p className="text-base font-medium text-foreground">{T.pitch[tier]}</p>
              </div>
              <div className="grid flex-1 content-start gap-2 text-sm">
                {i > 0 ? <p className="font-medium text-foreground">{T.everythingIn(PACKAGES[shown[i - 1]].name)}</p> : null}
                <ul className="grid gap-2">
                  {adds.map((f) => (
                    <li key={f} className="grid gap-0.5 pb-1"><span className="font-medium text-foreground">{T.features[f].name}</span><span className="text-muted-foreground">{T.features[f].does}</span></li>
                  ))}
                  {T.included(p.credits, p.voiceMinutes, p.seats).map((line) => (
                    <li key={line} className="flex gap-2 text-muted-foreground"><Check className="mt-0.5 size-4 shrink-0" aria-hidden />{line}</li>
                  ))}
                </ul>
              </div>
              {mine ? null : (
                <Button type="button" variant={tier === upgrade ? "default" : "outline"} className="min-h-11 w-full" disabled={!open || busy !== null} onClick={() => void go(tier, () => choosePackage(tier))}>
                  {label(tier, current ? T.moveTo(p.name) : T.choose(p.name))}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {packs.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card p-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{T.packs}</p>
            <p className="text-sm text-muted-foreground">{T.packsNote}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {packs.map((k) => (
              <Button key={k} type="button" variant="outline" className="min-h-11" disabled={!open || busy !== null} onClick={() => void go(k, () => buyPack(k))}>
                {label(k, `${k === "credit" ? T.creditPack(PACKS.credit.credits) : T.minutePack(PACKS.minute.minutes)} · ${usd(PACKS[k].priceCents)}`)}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {canManage ? (
        <div><Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} onClick={() => void go("portal", openBillingPortal)}>{label("portal", T.manage)}</Button></div>
      ) : null}
    </section>
  )
}
