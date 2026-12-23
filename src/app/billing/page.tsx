import Link from "next/link"
import { unstable_rethrow } from "next/navigation"

import { getUsageState, type UsageState } from "@/app/actions/billing"
import { PackagePicker } from "@/components/gradia/package-picker"
import { SectionHeader } from "@/components/gradia/section-header"
import { UsageMeters } from "@/components/gradia/usage-meters"
import { FEATURES } from "@/lib/features"
import { STRINGS } from "@/lib/strings"

export const dynamic = "force-dynamic"

const s = STRINGS.pages.billing
const T = STRINGS.packages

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
  return usage !== null && usage.plan === "active" && usage.credits.allowance > 0 && Number.isFinite(usage.credits.used)
}

/** The shop's package, what it has used, and the next step up. Payment itself always happens on Stripe's page. */
export default async function BillingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [params, usage] = await Promise.all([searchParams, loadUsage()])
  const notice = usage?.plan === "past_due" ? T.pastDue : params.checkout === "done" ? T.thanks : null

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10">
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
      {notice ? <p role="status" className="rounded-md border border-border bg-card p-4 text-sm text-foreground">{notice}</p> : null}

      <PackagePicker current={usage?.plan === "active" ? usage.tier : null} open={FEATURES.checkout} canManage={usage?.managed ?? false} />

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
          <UsageMeters usage={usage} />
        ) : (
          <p role="note" data-testid="billing-usage-unavailable" className="text-sm text-muted-foreground">
            {s.usage.unavailable}
          </p>
        )}
      </section>
    </main>
  )
}
