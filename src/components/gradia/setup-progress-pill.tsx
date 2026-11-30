import Link from "next/link"
import { Check, CircleDashed } from "lucide-react"

import { getChannelProgressForCurrentShop } from "@/lib/data/channels"

/**
 * Header pill: how many channel credentials are on file, linking to Setup.
 * "Connected" is never "live", so there is no success state here; readiness,
 * tests and live switches are spelled out on /setup. Hides entirely when
 * there's no shop yet (pre-onboarding).
 */
export async function SetupProgressPill() {
  const progress = await getChannelProgressForCurrentShop()
  if (!progress) return null

  const done = progress.connected === progress.total
  const Icon = done ? Check : CircleDashed
  return (
    <Link
      href="/setup"
      aria-label={`Channels ${progress.connected}/${progress.total} connected. Open Setup`}
      className="flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <Icon className="size-3" aria-hidden />
      <span className="hidden sm:inline md:max-lg:hidden">Channels</span>
      <span className="font-data">
        {progress.connected}/{progress.total}
      </span>
      {progress.nextLabel ? (
        <span className="hidden 2xl:inline">· Next: {progress.nextLabel}</span>
      ) : null}
    </Link>
  )
}
