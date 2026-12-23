import type { Metadata } from "next"
import { cache } from "react"

import { LeadPageForm } from "@/components/gradia/lead-page-form"
import { resolveAppOrigin } from "@/lib/app-origin"
import { loadLeadPage } from "@/lib/lead-page"
import { marketingOptInFor } from "@/lib/marketing-opt-in"
import { STRINGS } from "@/lib/strings"
import { createServiceClient } from "@/lib/supabase/service"

export const dynamic = "force-dynamic"
const T = STRINGS.pages.leadPage
type Props = { params: Promise<{ formId: string }> }

const load = cache(async (formId: string) => {
  try {
    return await loadLeadPage(createServiceClient(), formId, await resolveAppOrigin())
  } catch {
    return null
  }
})

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await load((await params).formId)
  return { title: page ? T.heading(page.shopName) : T.pageTitle, description: page ? T.intro : undefined }
}

/** A shop's own inquiry page, for shops with no website. Public: it shows the shop's name and menu names only. */
export default async function LeadPage({ params }: Props) {
  const { formId } = await params
  const page = await load(formId)
  return (
    <main className="flex min-h-screen justify-center bg-background px-4 py-10 text-foreground">
      <div className="h-fit w-full max-w-md rounded-md border border-border bg-card p-6">
        {page ? (
          <LeadPageForm formId={formId} shopName={page.shopName} services={page.services} optIn={marketingOptInFor(page.shopName)} />
        ) : (
          <p className="text-base text-muted-foreground">{T.gone}</p>
        )}
      </div>
    </main>
  )
}
