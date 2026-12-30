import Link from "next/link"
import { FileText, Users } from "lucide-react"

import { getCrmHealthForCurrentShop } from "@/app/actions/crm-cleanup"
import { AddLeadDialog } from "@/components/gradia/add-lead-dialog"
import { listQuotesForCurrentShop } from "@/app/actions/quotes"
import { CrmCleanupCard } from "@/components/gradia/crm-cleanup-card"
import { CustomersTable } from "@/components/gradia/customers-table"
import { PipelineBoard } from "@/components/gradia/pipeline-board"
import { QuotesList } from "@/components/gradia/quotes-list"
import { SectionHeader } from "@/components/gradia/section-header"
import { buttonVariants } from "@/components/ui/button"
import { listCustomersForCurrentShop } from "@/lib/data/customers"
import { listPipelineForCurrentShop, pipelineBoardRevision } from "@/lib/data/pipeline"
import { FEATURES } from "@/lib/features"
import { isOffered, packageHas } from "@/lib/packages"
import { requireShop } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import type { ShopRow } from "@/lib/types/database"
import { cn } from "@/lib/utils"

export const dynamic = "force-dynamic"

async function hasComeback(): Promise<boolean> {
  const db = await createClient()
  const { data } = await db.from("shops").select("plan, tier").eq("id", (await requireShop()).id).maybeSingle()
  return data !== null && packageHas(data as Pick<ShopRow, "plan" | "tier">, "campaigns")
}

type HubTab = "pipeline" | "customers" | "quotes"

const TABS: { key: HubTab; label: string }[] = [
  { key: "pipeline", label: "Pipeline" },
  { key: "customers", label: "Customers" },
  { key: "quotes", label: "Quotes" },
]

/**
 * Customers hub (CRM C2 + resolved 5-page IA): Pipeline (default) ·
 * Customers · Quotes — one page, one mental model: the people and the money.
 */
export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; tab?: string }>
}) {
  const params = await searchParams
  const tab: HubTab = TABS.some((t) => t.key === params.tab)
    ? (params.tab as HubTab)
    : "pipeline"
  const query = params.q?.trim() ?? ""
  // Comeback has a way in only where the shop has it, or could buy it.
  const showWinBack = tab === "customers" && (isOffered("campaigns") || (await hasComeback()))

  return (
    <div className="mx-auto w-full max-w-6xl space-y-8">
      <SectionHeader
        level={1}
        eyebrow="Customers"
        title="People, pipeline, and quotes."
        subhead="Every lead as a card, every person as a file, every quote in one list — from first call to booked job without leaving this page."
        action={
          tab === "quotes" ? (
            <Link
              href="/customers/quotes/new"
              className={cn(buttonVariants({ size: "lg" }), "min-h-11 gap-2")}
            >
              <FileText className="size-4" aria-hidden />
              New quote
            </Link>
          ) : tab === "customers" && FEATURES.customerRecovery ? (
            <div className="flex flex-wrap gap-2">
              {showWinBack ? (
                <Link href="/customers/win-back" className={cn(buttonVariants({ size: "lg", variant: "outline" }), "min-h-11")}>
                  {STRINGS.pages.winBack.link}
                </Link>
              ) : null}
              <Link
                href="/customers/recovery"
                className={cn(buttonVariants({ size: "lg" }), "min-h-11 gap-2")}
              >
                <Users className="size-4" aria-hidden />
                Import customers
              </Link>
            </div>
          ) : tab === "pipeline" ? (
            // The pipeline is where a first lead lands; it must be addable here, not only from Home.
            <AddLeadDialog />
          ) : undefined
        }
      />

      <nav className="flex gap-1 border-b border-border" aria-label="Customer views">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.key === "pipeline" ? "/customers" : `/customers?tab=${t.key}`}
            aria-current={tab === t.key ? "page" : undefined}
            className={cn(
              "-mb-px border-b-2 px-3.5 py-2 text-sm transition-colors",
              tab === t.key
                ? "border-ring font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      {tab === "pipeline" ? <PipelineTab /> : null}
      {tab === "customers" ? <CustomersTab query={query} /> : null}
      {tab === "quotes" ? <QuotesTab /> : null}
    </div>
  )
}

async function PipelineTab() {
  const pipeline = await listPipelineForCurrentShop()
  return <PipelineBoard key={pipelineBoardRevision(pipeline)} initial={pipeline} />
}

async function CustomersTab({ query }: { query: string }) {
  const customers = await listCustomersForCurrentShop(query || null)
  // Cleanup overview only on the unfiltered view (the "tidy up" first-win).
  const health = query ? null : await getCrmHealthForCurrentShop()
  return (
    <div className="space-y-8">
      {health && <CrmCleanupCard health={health} />}
      <CustomersTable initialQuery={query} customers={customers} />
    </div>
  )
}

async function QuotesTab() {
  const quotes = await listQuotesForCurrentShop()
  return <QuotesList quotes={quotes} />
}
