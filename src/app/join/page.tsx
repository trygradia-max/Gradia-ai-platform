import type { Metadata } from "next"

import { JoinTeam } from "@/components/gradia/join-team"
import { STRINGS } from "@/lib/strings"

export const metadata: Metadata = { title: STRINGS.pages.join.title, robots: { index: false, follow: false }, referrer: "no-referrer" }

/** Where an invite link lands. The code is after the #, so it never reaches this server or its logs. */
export default function JoinPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-10 text-foreground">
      <div className="w-full max-w-md rounded-md border border-border bg-card p-6">
        <JoinTeam />
      </div>
    </main>
  )
}
