import Link from "next/link"
import { Lock } from "lucide-react"

import { buttonVariants } from "@/components/ui/button"
import { cheapestWith, isOffered, PACKAGES, type Feature } from "@/lib/packages"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.packages

/** Where a feature belongs to a bigger package: what it does, and one way to see it. With nothing to buy yet, it says so and links nowhere. */
export function UpgradeNote({ feature }: { feature: Feature }) {
  const { name, tier } = PACKAGES[cheapestWith(feature)]
  const offered = isOffered(feature)
  const title = offered ? T.upgradeTitle(name, T.features[feature].name) : T.notYet(T.features[feature].name)
  return (
    <section aria-label={title} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card p-4 shadow-sm">
      <div className="flex min-w-0 items-start gap-3">
        <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{title}</p>
          <p className="text-sm text-muted-foreground">{T.features[feature].does}</p>
        </div>
      </div>
      {offered ? <Link href={`/billing#${tier}`} className={buttonVariants({ variant: "outline" })}>{T.upgradeAction(name)}</Link> : null}
    </section>
  )
}
