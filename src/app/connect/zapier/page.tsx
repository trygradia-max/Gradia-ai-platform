import type { Metadata } from "next"
import { redirect } from "next/navigation"

import { AllowZapier } from "@/components/gradia/allow-zapier"
import { getOptionalShop, requireUser } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { readConnectRequest, returnUrl } from "@/lib/zapier/connect"

const T = STRINGS.zapier.allow
export const metadata: Metadata = { title: T.title, robots: { index: false, follow: false }, referrer: "no-referrer" }
export const dynamic = "force-dynamic"

/** Where Zapier sends an owner to say yes. One tap, nothing to copy. */
export default async function ConnectZapierPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireUser()
  const request = readConnectRequest(await searchParams)
  const shop = await getOptionalShop()
  if (request && !shop) redirect("/onboarding")
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-10 text-foreground">
      <div className="w-full max-w-md space-y-5 rounded-md border border-border bg-card p-6">
        {request && shop ? (
          <AllowZapier shop={shop} request={request} cancelUrl={returnUrl(request, { error: "access_denied" })} />
        ) : (
          <>
            <h1 className="text-xl font-semibold">{T.badTitle}</h1>
            <p className="text-sm text-muted-foreground">{T.badBody}</p>
          </>
        )}
      </div>
    </main>
  )
}
