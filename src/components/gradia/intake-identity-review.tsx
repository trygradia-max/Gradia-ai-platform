import { randomUUID } from "node:crypto"
import Link from "next/link"

import { ErrorState } from "@/components/gradia/error-state"
import { FormField } from "@/components/gradia/form-field"
import { IntakeCreateLeadForm } from "@/components/gradia/intake-create-lead-form"
import { IntakeIdentityForm } from "@/components/gradia/intake-identity-form"
import { MetaLeadRetry } from "@/components/gradia/meta-lead-retry"
import { ReviewCard } from "@/components/gradia/review-card"
import { buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { IntakeCustomer } from "@/lib/intake-identity"
import type { IntakePipeline } from "@/lib/intake-pipeline"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

const I = STRINGS.pages.inquiry.identity

const SOURCE: Record<IntakePipeline["channel"], string> = {
  sms: "text",
  website_form: "website inquiry",
  meta: "Facebook lead",
  synthetic: "test",
}

/**
 * Who sent this inquiry, decided on its own page. Customers with the same phone or
 * email are listed first and never selected. `customers` is null when they could not
 * be read, which is not the same as having none.
 */
export function IntakeIdentityReview({
  data,
  shopId,
  customers,
  query,
}: {
  data: IntakePipeline
  shopId: string
  customers: IntakeCustomer[] | null
  query: string
}) {
  const matches = data.contact_matches
  const listed = new Set(matches.map((customer) => customer.id))
  const choices = [...matches, ...(customers ?? []).filter((customer) => !listed.has(customer.id))]
  const savedAs = [data.contact.phone, data.contact.email].filter(Boolean).join(" and ")
  const target = { shopId, workflowId: data.workflow_id, revision: data.revision }
  return (
    <section id="identity" aria-label={I.title} className="scroll-mt-6">
      <ReviewCard
        eyebrow={I.eyebrow}
        title={I.title}
        evidence={
          matches.length > 0 ? (
            <p>{I.onFile(matches.length)}</p>
          ) : data.new_person === "ready" ? (
            <p>{I.none}</p>
          ) : null
        }
      >
        <form method="get" action="#identity" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="shop" value={shopId} />
          <FormField id="intake-customer-search" label={I.search} className="min-w-0 flex-1 basis-48">
            <Input
              name="query"
              maxLength={100}
              defaultValue={query}
              placeholder={I.searchPlaceholder}
              className="h-11"
              autoComplete="off"
              spellCheck={false}
            />
          </FormField>
          <button type="submit" className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}>
            {I.searchAction}
          </button>
        </form>
        {customers === null ? <ErrorState compact title={I.unread} /> : null}
        {choices.length > 0 ? (
          <IntakeIdentityForm
            key={data.revision}
            {...target}
            commandId={randomUUID()}
            customers={choices}
            matched={matches.length}
            quiet={data.new_person === "ready"}
          />
        ) : null}
        {data.new_person === "ready" ? (
          <IntakeCreateLeadForm
            key={`new-${data.revision}`}
            {...target}
            commandId={randomUUID()}
            source={SOURCE[data.channel]}
            savedAs={savedAs ? I.savedAs(savedAs) : undefined}
          />
        ) : null}
        {data.new_person === "no_contact" ? (
          data.channel === "meta" ? (
            <MetaLeadRetry shopId={shopId} workflowId={data.workflow_id} />
          ) : (
            <div className="border-t border-border pt-4 text-sm text-muted-foreground">
              <p>{I.noContact}</p>
              <Link
                href="/customers"
                className="inline-flex min-h-11 items-center text-accent-text underline-offset-4 hover:underline"
              >
                {I.noContactAction}
              </Link>
            </div>
          )
        ) : null}
      </ReviewCard>
    </section>
  )
}
