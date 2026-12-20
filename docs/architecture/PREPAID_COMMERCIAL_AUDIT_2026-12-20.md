# Prepaid commercial catalog audit

_Founder direction: 2026-12-20. Audit only. This document does not change the
approved executable catalog, create a Stripe object, run a provider call, apply a
migration, deploy code or authorize collection._

## Founder direction under review

- $2,000 one-time done-for-you implementation fee.
- $250 per workspace per month.
- A shared included resource-credit allowance, plus paid top-ups.
- Resource credits cover agent/model work, SMS segments, voice minutes and phone
  number rental. Leads, bookings and outcomes never consume credits.
- Remove qualified-lead and confirmed-appointment charges and remove the postpaid
  monthly overage cap.

The provisional sizing requested for implementation review is 10,000 recurring
credits plus a one-time 5,000-credit launch grant, with one credit equal to one
cent of customer-facing resource value. Exact allowance, top-up sizes and human
seat/active-agent limits remain commercial inputs; they must stay configuration,
not migration literals.

## Finding: no production-safe prepaid balance exists

`origin/main` contains two different generations of billing code:

1. The current commercial stack is postpaid. It has an immutable recognition
   ledger, exact subscription periods, settlement lines, signed Stripe evidence,
   Checkout, reconciliation, dunning/execution gates, reviewed adjustments and
   TEST-mode acceptance. Its six settlement components and exact Stripe item set
   implement catalog `2026-11-03.v1`, including outcome meters, seat proration and
   a combined postpaid cap.
2. The older product has `usage_events`, `credit_grants`, `precheckCredits` and
   legacy pack/renewal webhook handlers. Those rows are useful historical cost
   evidence, but this is not a safe wallet to reactivate:
   - balance reads and provider prechecks are not one atomic reservation;
   - concurrent actions can all observe the same remaining balance;
   - most usage writes are best-effort and deliberately do not stop the effect;
   - a failed ledger write can therefore leave paid provider work undebited;
   - renewal advances the period and writes rollover in separate operations;
   - the legacy webhook does not verify the new commercial catalog/item contract;
   - its checkout actions are intentionally disabled and its constants describe
     the retired $20 plan and separate minute packs.

Therefore Gradia does **not** currently have the prepaid system required by the
founder direction. Enabling the legacy pack buttons would create concurrency,
reconciliation and catalog-integrity risks.

## What can be reused

Preserve and reuse:

- platform Stripe customer and subscription binding;
- verified Checkout-session ownership and idempotency;
- signed webhook receipt claims and tenant resolution;
- subscription status, exact Stripe period and dunning/execution gates;
- owner Customer Portal authorization;
- provider polling and sticky reconciliation holds;
- append-only `usage_events` wholesale/retail evidence;
- admin-editable `pricing_config` resource rates;
- commercial adjustment review/application evidence where applicable;
- owner billing page structure and TEST-mode provider seams.

Keep the postpaid settlement tables as immutable historical infrastructure. Do not
delete or reinterpret old recognition, settlement or Stripe evidence.

## What the new catalog invalidates

Catalog `2026-11-03.v1` cannot be provisioned for the new offer. The following
behaviour must be replaced or left dormant for new subscriptions:

- $199 licensed base Price;
- extra-seat Price and daily seat proration;
- standard-outcome, qualified-lead and confirmed-appointment meters;
- voice/SMS postpaid meter delivery;
- six-item exact subscription-set verification;
- combined $100/$500 postpaid cap and invoice preview;
- late-evidence adjustments that add postpaid usage to the next invoice.

Subscription identity, payment-state reconciliation and execution gating remain
valid. The commercial Stripe item contract becomes one $250 recurring workspace
Price plus one $2,000 initial implementation Price. Credit top-ups are separate
one-time, owner-initiated Checkout sessions.

## Recommended implementation

Implement prepaid, because it matches the approved offer, but do not reuse the
legacy balance as the authority. Build it as bounded PRs:

1. **Catalog and wallet contract**
   - catalog `2026-12-20.v1`, inactive until sandbox acceptance;
   - explicit workspace, implementation and top-up products/prices;
   - append-only wallet entries and atomic reserve/settle/release RPCs;
   - stable command/provider identity, tenant scope and replay equality;
   - concurrent reservations can never exceed available credits;
   - unknown provider outcomes keep their reservation held for reconciliation.
2. **Resource producers**
   - route agent/model work, SMS, inbound voice and number rental through the
     reservation boundary before provider cost;
   - persist actual wholesale and retail on `usage_events`;
   - inbound leads are always captured. At zero balance, only cost-incurring
     follow-up pauses and the owner receives a visible funding hold.
3. **Stripe sandbox collection**
   - first Checkout contains the $2,000 one-time implementation item and $250
     recurring workspace item;
   - signed invoice/subscription evidence grants the recurring allowance once per
     exact verified period;
   - first successful activation grants the launch allowance once;
   - signed one-time top-up payment grants credits once, with refund/dispute
     corrections represented by compensating entries;
   - no metadata-only tenant authority and no connected-account context.
4. **Owner experience and acceptance**
   - show human resource estimates, balance, held work and top-up/resume state;
   - low-balance warnings at configured thresholds;
   - deterministic sandbox tests for concurrent spend, replay, failed payment,
     refund, dispute, renewal, dunning, zero-balance capture and tenant isolation;
   - live mode remains disabled until an explicit founder release.

## Cost and schedule impact

This is not a rewrite of Stripe. Reusing the merged subscription/evidence stack
removes most payment-platform work. It is a focused replacement of the usage plane:

- catalog/manifest and wallet authority: medium;
- four producer integrations and usage telemetry: medium-high;
- top-up/refund/reconciliation and sandbox acceptance: medium;
- live activation and provider operations: separate controlled release.

The safe engineering sequence is approximately three reviewable PRs plus a sandbox
acceptance pass. Attempting to reuse the legacy non-atomic precheck would be faster
to type but unsafe to sell.

## Connection and workflow implications

Billing must not become a prerequisite for capturing a lead. The first sellable
workflow remains website inquiry → review → customer/lead → qualification → quote
or approved booking → explicit outcome. Calendar connectivity changes the booking
mode, not whether Gradia can capture and advance the opportunity:

- connected calendar: availability and governed booking;
- external booking link: qualify, send/track the link, await confirmation;
- staff confirmation: collect preferred windows and create a visible handoff.

Only the first mode may claim a confirmed booking. The latter two are the next
connection-usability slice after the wallet contract.
