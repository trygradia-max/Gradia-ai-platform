import Link from "next/link"
import { unstable_rethrow } from "next/navigation"

import { getUsageState, type UsageState } from "@/app/actions/billing"
import { getCommercialBillingState } from "@/app/actions/commercial-billing"
import { VoiceAddonToggle } from "@/components/gradia/billing-subscribe"
import { CommercialBillingPanel } from "@/components/gradia/commercial-billing-panel"
import { FounderPilotTermsCard } from "@/components/gradia/founder-pilot-terms"
import { SectionHeader } from "@/components/gradia/section-header"
import { UsageMeters } from "@/components/gradia/usage-meters"
import { blockedDto, type CommercialBillingDto } from "@/lib/commercial-billing"
import { readBillingReturn } from "@/lib/commercial-billing-view"
import { STRINGS } from "@/lib/strings"

export const dynamic = "force-dynamic"

const s = STRINGS.pages.billing

/**
 * The owner's commercial billing page. Commercial state comes ONLY from the
 * server-side `getCommercialBillingState()` (which creates nothing); a thrown
 * read is shown as "couldn't be read", never as no subscription, active or a zero amount.
 * Framework redirects (signed out, no workspace) still propagate.
 */
async function loadBilling(): Promise<CommercialBillingDto> {
  try {
    return await getCommercialBillingState()
  } catch (error) {
    unstable_rethrow(error)
    return blockedDto("unknown", "billing_state_unavailable")
  }
}

/** Legacy in-product limits (credits/minutes). Not commercial settlement. */
async function loadUsage(): Promise<UsageState | null> {
  try {
    return await getUsageState()
  } catch (error) {
    unstable_rethrow(error)
    return null
  }
}

/** Meters are shown only for a readable, active allowance; anything else would read as zero. */
function usageIsShowable(usage: UsageState | null): usage is UsageState {
  return usage !== null && usage.plan === "active" && usage.credits.allowance > 0
}

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const returnNotice = readBillingReturn(params.billing_return)
  const [billing, usage] = await Promise.all([loadBilling(), loadUsage()])

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
      {/* Always-visible way back: this page sits outside the dashboard shell. If
          onboarding isn't finished, the dashboard gate resumes the wizard. */}
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium tracking-tight text-muted-foreground">Gradia</span>
        <Link
          href="/dashboard"
          className="inline-flex min-h-11 items-center rounded-sm px-1 text-sm text-accent-text underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {s.backToDashboard}
        </Link>
      </div>

      <SectionHeader level={1} eyebrow={s.eyebrow} title={s.title} subhead={s.subtitle} />

      <CommercialBillingPanel initial={billing} returnNotice={returnNotice} />

      <FounderPilotTermsCard />

      <section
        aria-labelledby="billing-usage-heading"
        data-testid="billing-usage"
        className="grid gap-4 rounded-md border border-border bg-card p-4 shadow-sm sm:p-5"
      >
        <header className="grid gap-1">
          <h2 id="billing-usage-heading" className="text-base font-semibold text-foreground">
            {s.usage.heading}
          </h2>
          <p className="text-sm text-muted-foreground">{s.usage.subhead}</p>
        </header>
        {usageIsShowable(usage) ? (
          <>
            <UsageMeters usage={usage} />
            {usage.voiceAddon ? (
              <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
                <VoiceAddonToggle active={usage.voiceAddon} />
              </div>
            ) : null}
          </>
        ) : (
          <p role="note" data-testid="billing-usage-unavailable" className="text-sm text-muted-foreground">
            {s.usage.unavailable}
          </p>
        )}
      </section>
    </main>
  )
}
