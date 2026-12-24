import Link from "next/link"
import { CircleDashed } from "lucide-react"

import { loadMissingBasics } from "@/lib/data/playbook"
import { getOptionalShop } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.playbook

/**
 * Header pill: what Gradia still needs from the owner, linking to the Playbook. It goes away once there is nothing to
 * do, and shows nothing when that can't be read. Channels and their tests are spelled out on /setup.
 */
export async function SetupProgressPill() {
  const shop = await getOptionalShop()
  const missing = shop ? await loadMissingBasics(shop.id) : null
  if (!missing || missing.length === 0) return null
  return (
    <Link
      href="/playbook"
      aria-label={`${T.title}: ${T.pill(missing.length)}`}
      className="flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <CircleDashed className="size-3 text-status-warning-fg" aria-hidden />
      <span className="hidden 2xl:inline">{T.title}</span>
      <span className="font-data">{T.pill(missing.length)}</span>
    </Link>
  )
}
