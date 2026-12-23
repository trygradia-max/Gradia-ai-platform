import { redirect } from "next/navigation"

import { RecoveryFlow } from "@/components/gradia/recovery-flow"
import { FEATURES } from "@/lib/features"
import { loadJobCandidates } from "@/lib/recovery/review"
import { parseShopSoftware } from "@/lib/shop-software"
import { requireShop } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"

export const dynamic = "force-dynamic"

/**
 * Customer Recovery — the dropzone + review queue (NEXT-3). Gated behind
 * FEATURES.customerRecovery (redirects home while off). With ?job=<id> it
 * resumes a finished import straight at the review step.
 */
export default async function RecoveryPage({
  searchParams,
}: {
  searchParams: Promise<{ job?: string; from?: string }>
}) {
  if (!FEATURES.customerRecovery) redirect("/dashboard")
  const shop = await requireShop()
  const params = await searchParams
  const jobId = typeof params.job === "string" ? params.job.trim() || null : null
  const provider = jobId ? null : parseShopSoftware(params.from)

  let initialCandidates = undefined
  if (jobId) {
    const supabase = await createClient()
    const loaded = await loadJobCandidates(supabase, shop.id, jobId)
    if (loaded && loaded.status === "ready") {
      initialCandidates = loaded.candidates
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl">
      <RecoveryFlow
        key={JSON.stringify([shop.id, jobId, provider, params.from === "spreadsheet"])}
        shopId={shop.id}
        shopName={shop.name}
        provider={provider}
        spreadsheet={params.from === "spreadsheet"}
        urableEnabled={provider === "urable" && process.env.GRADIA_URABLE_IMPORT_ENABLED === "true"}
        initialJobId={jobId ?? undefined}
        initialCandidates={initialCandidates}
      />
    </div>
  )
}
