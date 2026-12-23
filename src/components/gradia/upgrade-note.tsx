import Link from "next/link"
import { Lock } from "lucide-react"

import { buttonVariants } from "@/components/ui/button"
import { cheapestWith, PACKAGES, type Feature } from "@/lib/packages"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.packages

/** Where a feature belongs to a bigger package: what it does, and one way to see it. Never hides what's already there. */
export function UpgradeNote({ feature }: { feature: Feature }) {
  const { name, tier } = PACKAGES[cheapestWith(feature)]
  return (
    <section aria-label={T.upgradeTitle(name, T.features[feature].name)} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card p-4 shadow-sm">
      <div className="flex min-w-0 items-start gap-3">
        <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{T.upgradeTitle(name, T.features[feature].name)}</p>
          <p className="text-sm text-muted-foreground">{T.features[feature].does}</p>
        </div>
      </div>
      <Link href={`/billing#${tier}`} className={buttonVariants({ variant: "outline" })}>{T.upgradeAction(name)}</Link>
    </section>
  )
}
