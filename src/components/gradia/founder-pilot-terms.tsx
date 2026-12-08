import type { ReactNode } from "react"

import {
  formatUsdCents,
  founderPilotTerms,
  type FounderPilotTerms,
} from "@/lib/commercial-billing-view"
import { STRINGS } from "@/lib/strings"

const t = STRINGS.pages.billing.terms

function roleList(keys: readonly string[]): string {
  return keys.map((key) => t.roles[key] ?? key.replace(/_/g, " ")).join(", ")
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">{children}</dd>
    </div>
  )
}

/**
 * The approved Founder Pilot terms, read from the commercial authority
 * (`approved-commercial-catalog.ts` + the sellable price manifest). Nothing is
 * typed here; if those sources disagree, no price is shown.
 */
export function FounderPilotTermsCard({ terms = founderPilotTerms() }: { terms?: FounderPilotTerms | null }) {
  return (
    <section
      aria-labelledby="billing-terms-heading"
      data-testid="billing-terms"
      className="grid gap-4 rounded-md border border-border bg-card p-4 shadow-sm sm:p-5"
    >
      <header className="grid gap-1">
        <h2 id="billing-terms-heading" className="text-base font-semibold text-foreground">
          {t.heading}
        </h2>
        <p className="text-sm text-muted-foreground">{t.subhead}</p>
      </header>

      {terms ? (
        <>
          <dl className="grid gap-3">
            <Row label={t.monthlyPrice}>
              <span className="font-data">
                {t.perInterval(formatUsdCents(terms.monthlyBaseCents), terms.interval)}
              </span>
            </Row>
            <Row label={t.seats}>
              <span className="font-data">{terms.includedSeats}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {t.seatRule(roleList(terms.billableRoles), roleList(terms.excludedSeatStates))}
              </span>
            </Row>
            <Row label={t.extraSeat}>
              <span className="font-data">
                {t.extraSeatValue(formatUsdCents(terms.extraSeatCents), terms.interval, terms.extraSeatProration)}
              </span>
            </Row>
            <Row label={t.agents}>
              <span className="font-data">{terms.includedActiveAgents}</span>
            </Row>
            <Row label={t.includedHeading}>
              <ul className="grid gap-0.5">
                {terms.included.map((item) => (
                  <li key={item.metric} className="font-data">
                    {t.includedItem(item.quantity, item.unitLabel)}
                  </li>
                ))}
              </ul>
              {!terms.rollover ? (
                <span className="mt-0.5 block text-xs text-muted-foreground">{t.noRollover}</span>
              ) : null}
            </Row>
            <Row label={t.ratesHeading}>
              <ul className="grid gap-0.5">
                {terms.rates.map((rate) => (
                  <li key={rate.metric} className="font-data">
                    {rate.kind === "fixed"
                      ? t.fixedRate(formatUsdCents(rate.unitCents), rate.unitLabel)
                      : t.markupRate(formatUsdCents(rate.minimumUnitCents), String(rate.multiplier), rate.unitLabel)}
                  </li>
                ))}
              </ul>
              {terms.highestValueOnly ? (
                <span className="mt-0.5 block text-xs text-muted-foreground">{t.highestValueOnly}</span>
              ) : null}
            </Row>
            <Row label={t.cap}>
              <span className="font-data">
                {t.capValue(formatUsdCents(terms.defaultCapCents), formatUsdCents(terms.maximumCapCents))}
              </span>
            </Row>
            <Row label={t.start}>{t.startValue(terms.buildAndTestDays)}</Row>
          </dl>
          <p className="font-data text-xs text-muted-foreground">{t.catalog(terms.catalogVersion)}</p>
        </>
      ) : (
        <p role="note" data-testid="billing-terms-unverified" className="text-sm text-status-warning-fg">
          {t.unverified}
        </p>
      )}
    </section>
  )
}
