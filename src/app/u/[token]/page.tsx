import type { Metadata } from "next"

import { loadUnsubscribe } from "@/app/actions/unsubscribe"
import { UnsubscribePanel } from "@/components/gradia/unsubscribe-panel"
import { STRINGS } from "@/lib/strings"

export const dynamic = "force-dynamic"

const T = STRINGS.pages.unsubscribe

export const metadata: Metadata = { title: T.title, robots: { index: false, follow: false } }

/** Opening this changes nothing: mail scanners open links. The button does it, with no sign-in. */
export default async function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const found = await loadUnsubscribe(token)
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-10 text-foreground">
      <div className="w-full max-w-md rounded-md border border-border bg-card p-6">
        {found ? <UnsubscribePanel token={token} shopName={found.shopName} /> : <p className="text-base text-muted-foreground">{T.gone}</p>}
      </div>
    </main>
  )
}
