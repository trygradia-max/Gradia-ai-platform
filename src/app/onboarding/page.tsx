import { redirect } from "next/navigation"
import { listPublicIntakeForms } from "@/app/actions/public-intake-forms"
import { listPublicIntakeEvidence } from "@/app/actions/public-intake-tests"
import { getChannelReadiness } from "@/app/actions/channel-readiness"
import { getA2pState } from "@/app/actions/a2p"
import { GrainOverlay } from "@/components/gradia/grain-overlay"
import { MeshBackground } from "@/components/gradia/mesh-background"
import { OnboardingWizard, type SetupConnections } from "@/components/gradia/onboarding-wizard"
import { connectionStatus, integrationAvailability } from "@/lib/data/connections"
import { FEATURES } from "@/lib/features"
import { isPaid } from "@/lib/entitlements"
import { resolveAppOrigin } from "@/lib/app-origin"
import { marketingOptInFor } from "@/lib/marketing-opt-in"
import { resolveInitialWizardStep } from "@/lib/onboarding"
import { STRINGS } from "@/lib/strings"
import { getOptionalShop, requireUser } from "@/lib/shop"
import { loadLearnedHours } from "@/lib/data/playbook"
import { usesOnlyGradia } from "@/lib/playbook"
import { needsCalendarPick, pickedCalendars, readCalendars } from "@/lib/shop-calendars"
import { shopDate } from "@/lib/shop-day"
import { readShopTimeZone } from "@/lib/shop-time-zone"
import { createClient } from "@/lib/supabase/server"
import { listVoiceOptions } from "@/lib/voice-provider"
import type { ShopRow } from "@/lib/types/database"

export const dynamic = "force-dynamic"

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ new?: string | string[]; step?: string | string[]; calendar?: string | string[] }>
}) {
  await requireUser()
  const supabase = await createClient()
  const { new: isNew, step: stepParam, calendar: calendarProblem } = await searchParams
  const startFresh = isNew === "1"

  // For "add another shop" we deliberately ignore any existing shop
  // and start the wizard from step 1 with a blank canvas. RLS is
  // fine with the user having multiple rows in shops; the active
  // cookie + the switcher pick which one is "selected" later.
  const activeShop = startFresh ? null : await getOptionalShop()
  const { data: shopRow } = !activeShop
    ? { data: null }
    : await supabase
        .from("shops")
        .select("*")
        .eq("id", activeShop.id)
        .maybeSingle()

  const shop = (shopRow as ShopRow | null) ?? null

  // Existing owners retain onboarding. Invited teammates land in their scoped workspace.
  if (!shop && !startFresh) {
    const { data: memberships, error } = await supabase.rpc("team_workspaces")
    if (!error && memberships?.length) redirect("/team")
  }

  // Old links used step 5 for the number and step 6 for phone help; see resolveInitialWizardStep.
  const resumed = resolveInitialWizardStep({ stepParam, shop, startFresh })
  // Importing customers needs a package, so a place saved there opens the step after it.
  const initialStep = resumed === 6 && shop && !isPaid(shop) ? 7 : resumed

  const isResuming = Boolean(shop) && !startFresh
  const a2pState = shop ? await getA2pState() : { status: "none" as const, failureReason: null, business: null }
  const readiness = shop ? await getChannelReadiness() : undefined
  const connections = shop ? await loadConnections(supabase, shop, calendarProblem) : undefined
  const voiceOptions = listVoiceOptions()
  const vapiConfigured = integrationAvailability().voice

  return (
    <div className="relative isolate flex min-h-svh flex-col items-center justify-center gap-8 overflow-hidden bg-background px-4 py-12 sm:px-6">
      <GrainOverlay />
      <MeshBackground />

      <header className="relative max-w-xl space-y-2.5 text-center">
        <p className="label-eyebrow text-muted-foreground/70">
          {startFresh
            ? STRINGS.pages.onboarding.eyebrowFresh
            : isResuming
              ? STRINGS.pages.onboarding.eyebrowResume
              : STRINGS.pages.onboarding.eyebrowStart}
        </p>
        <h1 className="font-display text-[clamp(1.875rem,5vw,2.75rem)] leading-[1.05] tracking-[-0.025em] text-foreground">
          {startFresh
            ? STRINGS.pages.onboarding.headlineFresh
            : STRINGS.pages.onboarding.headlineStart}
        </h1>
        <p className="mx-auto max-w-md text-sm text-muted-foreground">
          {STRINGS.pages.onboarding.body}
        </p>
      </header>

      <OnboardingWizard
        initialShop={shop}
        initialStep={initialStep}
        forceCreate={startFresh}
        a2pState={a2pState}
        readiness={readiness}
        voiceOptions={voiceOptions}
        vapiConfigured={vapiConfigured}
        connections={connections}
      />
    </div>
  )
}

async function loadConnections(
  supabase: Awaited<ReturnType<typeof createClient>>,
  shop: ShopRow,
  problem: string | string[] | undefined
): Promise<SetupConnections> {
  const zone = readShopTimeZone(shop).zone
  const today = shopDate(new Date(), zone)
  const [website, websiteEvidence, services, appOrigin, learned] = await Promise.all([
    listPublicIntakeForms(shop.id),
    listPublicIntakeEvidence(shop.id),
    supabase.from("services").select("id", { count: "exact", head: true }).eq("shop_id", shop.id),
    resolveAppOrigin(),
    loadLearnedHours(supabase, shop, zone),
  ])
  return {
    calendarConnected: connectionStatus(shop).calendar.connected,
    calendarAvailable: integrationAvailability().calendar,
    calendarProblem: typeof problem === "string" ? problem : null,
    canImport: isPaid(shop),
    // An unread count never offers a starter menu on top of an existing one.
    hasServices: Boolean(services.error) || (services.count ?? 0) > 0,
    website,
    websiteEvidence,
    appOrigin,
    optIn: marketingOptInFor(shop.name ?? ""),
    menuReader: FEATURES.menuReader,
    onlyGradia: usesOnlyGradia(shop.settings),
    calendarChoose: needsCalendarPick(shop.settings),
    calendarNames: pickedCalendars(shop.settings) ? readCalendars(shop.settings).read.map((c) => c.name) : [],
    today,
    ...learned,
  }
}
