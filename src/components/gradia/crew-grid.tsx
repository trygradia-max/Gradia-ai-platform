import Link from "next/link"
import { CalendarClock, Gauge, Inbox, Lock, PhoneCall, UserRoundCheck, type LucideIcon } from "lucide-react"

import { AskGradiaButton } from "@/components/gradia/ask-gradia-button"
import { buttonVariants } from "@/components/ui/button"
import { cheapestWith, isOffered, PACKAGES, packageHas, type Feature } from "@/lib/packages"
import { CREW, STRINGS } from "@/lib/strings"
import type { ShopRow } from "@/lib/types/database"

const T = STRINGS.crew
type Member = { key: Exclude<keyof typeof T.open, "working">; feature: Feature; icon: LucideIcon | null; href: string | null }

const MEMBERS: Member[] = [
  { key: "manager", feature: "agent", icon: null, href: null },
  { key: "leads", feature: "leads", icon: Inbox, href: "/customers" },
  { key: "followUp", feature: "follow_ups", icon: CalendarClock, href: "/settings#automations" },
  { key: "frontDesk", feature: "receptionist", icon: PhoneCall, href: "/settings#voice" },
  { key: "comeback", feature: "campaigns", icon: UserRoundCheck, href: "/customers/win-back" },
  { key: "autopilot", feature: "autopilot", icon: Gauge, href: "/receptionist" },
]

/** Gradia as a crew: each member's one job, and one way in. A job from a bigger package on sale says which one. One nobody can buy yet shows only to a shop that has it. */
export function CrewGrid({ shop }: { shop: Pick<ShopRow, "plan" | "tier" | "run_mode"> | null }) {
  return (
    <ul aria-label={T.nav} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {MEMBERS.filter(({ feature }) => isOffered(feature) || (shop !== null && packageHas(shop, feature))).map(({ key, feature, icon: Icon, href: usual }) => {
        // Where Gradia has its one switch there is nothing to choose, only results to look at.
        const chooser = key === "followUp" || key === "autopilot"
        const href = shop?.run_mode && chooser ? (key === "autopilot" ? "/dashboard#gradia" : "/activity") : usual
        // An unreadable plan never claims something is locked.
        const locked = shop !== null && !packageHas(shop, feature)
        const pack = PACKAGES[cheapestWith(feature)]
        return (
          <li key={key} className="flex flex-col gap-4 rounded-md border border-border bg-card p-5 shadow-sm">
            <div className="grid flex-1 content-start gap-2">
              {Icon ? <Icon className="size-5 text-muted-foreground" aria-hidden /> : <span aria-hidden className="text-xl leading-5 font-semibold text-foreground">G</span>}
              <h2 className="text-base font-semibold text-foreground">{CREW[key].name}</h2>
              <p className="text-sm text-muted-foreground">{CREW[key].does}</p>
              {key === "autopilot" && shop && !shop.run_mode ? <p className="text-sm text-muted-foreground">{STRINGS.runs.notReleased}</p> : null}
            </div>
            {locked ? (
              <Link href={`/billing#${pack.tier}`} className={buttonVariants({ variant: "outline", className: "min-h-11 gap-2" })}>
                <Lock className="size-4" aria-hidden />
                {T.partOf(pack.name)}
              </Link>
            ) : href ? (
              <Link href={href} className={buttonVariants({ variant: "outline", className: "min-h-11" })}>{shop?.run_mode && chooser ? T.open.working : T.open[key]}</Link>
            ) : (
              <AskGradiaButton wide />
            )}
          </li>
        )
      })}
    </ul>
  )
}
