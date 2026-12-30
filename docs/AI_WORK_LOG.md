# AI work log

Every Claude Code, Cursor, and Codex session that changes Gradia appends one
entry here before it finishes. Read this file before starting so you do not
redo finished work or overwrite another tool’s uncommitted edit.

## Tag

Use this exact shape:

`[AI: cursor | claude-code | codex] [DATE: YYYY-MM-DD] [AREA: platform | marketing | docs | archive] [STATUS: done | in-progress | blocked]`

Then one short paragraph: what changed, the branch or PR, and what was
deliberately not done.

Do not tag a merge, deploy, or production change unless that session actually
merged, deployed, or changed production.

## Entries

[AI: claude-code] [DATE: 2026-12-30] [AREA: platform] [STATUS: in-progress]
Zapier is live and proven on the demo shop. Private Zapier app 254580, version 1.0.0, was built in Zapier's own editor with the founder's yes (he approved the Platform Agreement) and mirrors `zapier/index.js`; `ZAPIER_APP_ID` and `ZAPIER_APP_URL` are set for Production and the site was rebuilt. Tested against the live site: Allow and the connection's name, Create Lead (and the same lead twice stays one), Create or Update Customer, Create or Update Job (added, then canceled), New Lead and New Booking (neither returns what came from Zapier), and the Settings card says Receiving. Not tested: a real OrbisX or Urable account, a Zap left running, a real shop.
The test found a real problem for every lead channel, fixed on `claude/coating-options-20261230` (not merged or deployed): a lead asking for "Ceramic coating" at a shop that sells a 2 year and a 5 year got "What would you like done?", and the Playbook told the owner they don't sell it. Now the first reply lists up to four matching services with the menu's own prices and asks which one, the customer's "the 5 year one" is understood, "5 year ceramic coating" matches "Ceramic coating, 5 year", and the Playbook stays quiet. Rules only, no model. The lead card also no longer says "Website form" for a lead that says which software it came from. No database change.
Known: the board's small icon and the table still show such a lead as a website form.

[AI: claude-code] [DATE: 2026-12-30] [AREA: platform] [STATUS: done]
Released PR #212, the Zapier connection (`65261e3`), with the founder's yes. `20261230120000_app_connections.sql` was applied in production first and read back (2 columns, 2 locked tables, 5 functions). Built and promoted; live, `/api/zapier/me` refuses a call without a key and Settings shows nothing about Zapier. The founder signed up at Zapier. Gradia's app is NOT created there yet: the Zapier Platform Agreement is his to accept. Rollback is `dae688d`.

[AI: claude-code] [DATE: 2026-12-29] [AREA: platform] [STATUS: in-progress]
Zapier connection, founder's yes on 2026-12-29 (`claude/zapier-20261229`, not merged or deployed): a shop keeps OrbisX, Urable or anything else on Zapier, and its leads, customers and jobs come into Gradia; new Gradia leads and bookings can go back out. The owner taps Allow on `/connect/zapier` (OAuth with PKCE, no client secret), and Zapier gets one key for that shop, stored as a digest. `zapier/` is the Zapier app itself; `npm run check` there runs it against a local stand-in and Zapier's own rules. Decisions: a lead from Zapier uses the website-form intake, says "Came from OrbisX" in its note, is capped at 100 a day, and is never sent back out; a job from other software carries `external_id`, and Gradia sends no reminder, confirmation, thank-you or review request for it and doesn't count it as its own result; nothing from Zapier is consent to marketing. Hidden until `ZAPIER_APP_ID` and `ZAPIER_APP_URL` are set. Apply `20261230120000_app_connections.sql` BEFORE the code: the reminder jobs read `external_id`. NOT done: the app isn't registered at Zapier, and nothing has run against real Zapier, OrbisX or Urable.

[AI: claude-code] [DATE: 2026-12-29] [AREA: platform] [STATUS: done]
Released PR #210 (`89af4e7`) and PR #211 (`dae688d`) with the founder's yes. `20261229120000_team_included.sql` was applied in production first and read back. Both were built and promoted, and the Vercel ignored build step is back to "Don't build anything". Stripe live: Core's description now says the whole team is included. Checkout is still OFF, waiting on `STRIPE_WEBHOOK_SECRET`. Rollback is `89af4e7`.

[AI: claude-code] [DATE: 2026-12-29] [AREA: platform] [STATUS: in-progress]
The whole team is included in every package, with no charge per person, founder's decision on 2026-12-29 (`claude/team-included-20261229`, not merged or deployed). `TEAM_LIMIT` (100) only stops a team growing without end, and `20261229120000_team_included.sql` holds the same number in the database; apply it before the code. It also fixes a mismatch: the app said Growth held 25 people while the database stopped at 20.

[AI: claude-code] [DATE: 2026-12-29] [AREA: platform] [STATUS: in-progress]
Growth is hidden and Core is the only package on sale, founder's decision on 2026-12-29 (`claude/core-only-20261229`, not merged or deployed). `SOLD_TIERS` is the one switch: adding "growth" back returns its card, links and copy. While it's off, what only Growth has (Front Desk, Comeback, Keyholders) reads "isn't available yet" or isn't shown, a shop already on a hidden package keeps everything, and the server refuses to sell one. PR #209 is merged. Checkout is still OFF: `STRIPE_WEBHOOK_SECRET` still holds its September 1 value, and Production still points Stripe at a dead address (`STRIPE_API_BASE`). The Stripe endpoint for the live app exists and is enabled. No migration.

[AI: claude-code] [DATE: 2026-12-29] [AREA: platform] [STATUS: done]
Released PR #208 (`cb81351`) with the founder's yes: merged, built, promoted, Vercel ignored build step back to "Don't build anything". Checked live on the demo shop: "who asked about paint protection or rock chips" found the three film customers with their own words, where it found nobody the day before. No errors in the log. Rollback is `84045ec`.
Getting checkout ready (`claude/checkout-ready-20261229`, not merged): a renewal invoice in Stripe's current event format keeps the subscription under `parent`, so the webhook reads both places. Checkout is still OFF. To turn it on: a Stripe webhook endpoint for `/api/stripe/webhook` on the live address (only trygradia.com has one today), its signing secret in `STRIPE_WEBHOOK_SECRET`, `STRIPE_API_BASE` removed and `api.stripe.com` allowed in `NO_PROXY`, then `GRADIA_CHECKOUT=true` and one real purchase and refund.

[AI: claude-code] [DATE: 2026-12-28] [AREA: platform] [STATUS: in-progress]
Conversation search was empty in production: 65 of 65 saved conversations had no index, because the old OpenAI key was refused when each was saved and nothing retried (`claude/memory-index-20261228`, not merged or deployed). `src/lib/memory-index.ts` now indexes missed rows in the five-minute automations job, 100 at a time, newest first, never held messages, never a row already done. The search floor went from 0.5 to 0.3, because short questions score under 0.5 against real messages; not yet measured on live data. No migration. NOT covered: reviewed shop notes saved while the key was refused (1 row).

[AI: claude-code] [DATE: 2026-12-28] [AREA: platform] [STATUS: done]
Released PR #207 (`84045ec`) with the founder's yes: merged, built, promoted, Vercel ignored build step back to "Don't build anything". Stripe live: $99 is Core's default price and the only Core price in the billing portal; the $199 price is archived. Checked live: Billing shows $99 and $499; a conversation search ran on the new OpenAI key with no error. Checkout is still off. Rollback is `f4779ee` (it would show $199, whose price is archived).

[AI: claude-code] [DATE: 2026-12-28] [AREA: platform] [STATUS: done]
Core is $99 a month with 1,500 credits (was $199 with 4,000), founder's yes on 2026-12-28 (`claude/core-99-20261228`, not merged or deployed). It keeps 85.7% with the allowance used up; the margin test still guards it. Growth is unchanged. Stripe live has the new price `gradia_core_99_2026_12` on the Core product; nobody ever subscribed to the $199 price, so there is no old key to honor. Also fixed: conversation replies to customers were never recorded as usage. Each customer message the model reads for a reply now counts as one draft (3 credits), once per message id, in `conversation-agent/run.ts`. Tests that typed 4,000 now read the plan's own allowance. No migration. At release: in the Stripe billing portal, let shops switch to the new Core price (it still lists the $199 one), make $99 the product's default price and archive $199. NOT built: automatic top-ups when credits run out.
Also: the founder saved the working OpenAI key in Vercel as `OPENAIAPIKEY`, so `src/lib/openai-key.ts` reads that first and `OPENAI_API_KEY` second.

[AI: claude-code] [DATE: 2026-12-28] [AREA: platform] [STATUS: done]
Released PR #206 (`f4779ee`) with the founder's yes: merged, set `GRADIA_MENU_READER=true` for Production, built and promoted, then set the Vercel ignored build step back to "Don't build anything". Stripe live product Growth (`prod_VrfArIvOejgXVt`) now says 25 people. No migration. Checked live on the demo shop: Playbook, Home, Settings and one Ask Gradia question on the new model (6 jobs, $1,700, sums correctly). The past hour's only error log was an OpenAI 401 from before the release: `OPENAI_API_KEY` in Vercel is still the refused key. NOT checked live: reading prices from a website or photo, the demo quote page, a real connected Google Calendar. Rollback is `78f32c4`.

[AI: codex] [DATE: 2026-12-08] [AREA: platform] [STATUS: done]
Stabilized the pre-existing Call Copilot Prepare UI completion assertion after PR #175 CI exposed a render-boundary race: the server result and status were already present, but the test synchronously queried the restored button before React committed that final control state. The assertion now waits for the enabled `Prepare proposals` button without changing component behavior. Verified the focused file 11/11 and the full deterministic suite 243 files / 3,945 passed / 4 skipped. No provider call, migration, deployment, shared-data write or production activation occurred.

[AI: claude-code] [DATE: 2026-12-08] [AREA: platform] [STATUS: done]
Owner commercial billing page (`claude/owner-commercial-billing-ui`, base `3beab70` = `origin/main`; one local commit, not pushed, no PR, no deploy, no provider call, no browser session, no shared or live data). `/billing` no longer shows the legacy "Contact Gradia to activate" card. It reads `getCommercialBillingState()` on the server (creates nothing) and renders it through a new pure view model, `src/lib/commercial-billing-view.ts`, that re-validates the DTO and maps every state x reason to one of 17 owner states with exactly one allowed next step. Checkout is offered only where `commercial_checkout_begin` would accept it (`checkout_required` / `checkout_pending`) and goes through `requestFounderPilotCheckoutAction("billing")`; the Portal is offered only for `active`, `past_due`, `canceled`, `incomplete` and goes through `openCommercialBillingPortalAction("billing")`. The browser sends only the allowlisted key and follows a URL only when the action returned it as success (Checkout: an open session for this catalog) and it passes an https + exact-host check (`checkout.stripe.com` / `billing.stripe.com`, mirroring the server adapter); nothing builds, stores or logs a provider URL. Fails closed: a thrown read is "couldn't be read" (redirects still propagate via `unstable_rethrow`); malformed, unknown-state, unknown-reason, live-mode, other-catalog or self-contradictory DTOs are never active and offer no Checkout or Portal; stored ambiguous outcomes and `subscription_unknown` are "on hold"; misconfiguration (including live keys and a bad return origin) is "switched off". `?billing_return=` only picks a neutral notice. Founder Pilot terms are read from `approved-commercial-catalog.ts` + the sellable price (no price typed in source; if catalog, policy and price disagree, no price is shown). Legacy credit/minute meters are kept (credits still gate sends) under "Product usage this month", labelled a running count, not a bill, and shown only for a readable active allowance above zero, never as "0 of 0". Controls: 44px buttons, keyboard, ref lock against double clicks, stays locked while leaving, unlocks on back-forward-cache restore, skeleton `loading.tsx`, back-to-dashboard link, mobile-first layout. Copy in `strings.ts` (`pages.billing`), no vendor names or raw codes. Removed the dead `BillingSubscribe` export; `VoiceAddonToggle` kept.
Verified (Node 24.15.0): new `commercial-billing-view` 51, `commercial-billing-panel` 39, `billing-page` 9; updated `billing-claims` (+1: owner billing surfaces type no `$` amount), `design-tokens-2026-10-09` and `launch-acceptance-ui-locks` (they locked the legacy copy/CardTitle). Full unit 243 files / 3,945 passed / 4 skipped; `tsc --noEmit` clean; ESLint 0 errors (3 existing warnings); `git diff --check` clean; `node scripts/isolated-check.mjs build` (sandboxed, offline, `next build --webpack` 16.4.6) exit 0, `/billing` dynamic. Mutation checks, each caught then restored: no click lock, portal host check removed, checkout host check removed, redirect for any state, active without eligibility, live mode accepted, redirect swallowed, zero usage shown (8/8).
NOT run: integration suites (no schema, RPC, action or authority change; the local Docker stack was last reported out of disk), browser walk (not requested), real Stripe. `node_modules` is a symlink to `../claude-call-copilot-completion-orchestration/node_modules` (identical lockfile; the volume had 2.5 GB free so `npm ci` was not attempted); the build left a 1.5 GB `.next` that this session was not permitted to delete.
Residuals: the DTO carries no "has billing account" flag, so the Portal button can be shown and then answer "no billing account yet" (handled); polled (`provider_poll`) recovery still shows "on hold" (known limitation 7 in `COMMERCIAL_SANDBOX_ACCEPTANCE.md`, not changed); no usage producer, cap warning or owner cap raise exists, so the terms list approved rates and the cap without claiming the owner can change it; Checkout from the agent builder is unchanged.

[AI: codex] [DATE: 2026-12-07] [AREA: platform] [STATUS: done]
Independently reviewed the owner-confirmed shop time-zone slice on `claude/shop-timezone` at `4facb35`. Confirmed that the write accepts no shop identifier, resolves the active shop from the signed-in session, uses the existing owner/RLS boundary, validates a named IANA zone server-side, compare-and-sets both the prior zone and settings, and treats same-zone replays as no-ops. The canonical value remains `shops.timezone`; changing its display interpretation does not rewrite appointment instants. Focused review passed 90/90 tests across zone math, DST, Calendar placement, Settings save behavior, readiness, and Operating Home; TypeScript, touched-file ESLint, and `git diff --check` passed. Corrected the stale demo-readiness residual to describe the shipped behavior. No deploy, provider call, shared/live data change, or additional authority was performed during review.

[AI: claude-code] [DATE: 2026-12-02] [AREA: platform] [STATUS: done]
Shop time zone: one canonical, owner-confirmed zone (`claude/shop-timezone`, base `195ecd8`; one local commit, not pushed, no PR, no deploy, no provider call, no shared or live data). Defects found: Calendar built its week in the server's zone and drew jobs in the browser's, so a Pacific shop viewed from a Central laptop saw the wrong day near midnight. The reschedule timeline note and customer heads-up text used the server's (UTC) clock. `seed:smoke` placed "tomorrow 10:00" on the machine's clock, and `--timezone` overwrote `shops.timezone`, which `--clean-only` could not undo. Setup readiness counted the column default `America/New_York` as "time zone on file". Home was already correct but did not say which clock it used.
Change: `shops.timezone` stays the only zone; no migration and no parallel column. `settings.timezone_confirmed = {zone, at}` records only that the owner confirmed that exact value; it counts only while it equals `shops.timezone`. A blank or invalid stored value reads as UTC and every surface says so. Onboarding step 1 requires a zone from a short curated list (10 North American zones), with a device-zone suggestion the owner must confirm and a typed search for anything else. Settings has a Time zone card (`#time-zone`), owner-only through new `saveShopTimeZone` (`src/app/actions/shop-time-zone.ts`): strict input (no shop id accepted), shop from the session resolver, writes only `timezone` and the marker, compare-and-set on the current zone and settings, replay and double submit write nothing, a stale tab is told to refresh. `saveShop` validates the zone on the server. Pure shop-zone date math in `src/lib/shop-day.ts`: DST gaps move forward, repeated hours take the first occurrence, weeks are local Monday to Monday (167/169 h across DST). Calendar, the job card, drag to reschedule, Block time (labelled with the shop's zone), the reschedule note and text, Home, and readiness use it. A device in another zone gets "This device is on X. Times here are the shop's." Changing the zone moves no appointment instant. `seed:smoke` now refuses `--timezone` (exit 1, nothing written), places jobs on the shop's own clock, and never writes the shop row; the runbook says to set the zone in onboarding or Settings.
Verified (Node 24.15.0): unit 233 files / 3,737 passed / 4 skipped (new: `shop-time-zone` 17, `shop-time-zone-action` 16, `calendar-shop-zone` 10, `time-zone-card` 3; updated readiness, demo-kit, operating-home); `tsc` clean; ESLint 0 errors (3 existing warnings); `git diff --check` clean; `node scripts/isolated-check.mjs build` (next build --webpack 16.4.6) compiled. Mutation checks: old Calendar fails 6/10, dropping `.strict()` fails 1, dropping the stale check and zone filter fails 2, the pre-fix card fails 1; all restored. Acceptance stack (134 migrations, missing main's `20261202120000_agent_quote_lead_link.sql`; the reset was refused by the session's permission classifier and not retried): `shop-time-zone.int` 12/12 (owner change keeps appointments and quiet hours, replay, four concurrent submits, two-tab race has one winner, invalid zones, another owner pinning shop A in the cookie changes only their shop, manager refused, RLS refuses another owner, a manager and anon; seed refuses the flag, places 10:00 Honolulu, leaves the shop row identical, `--clean-only` reverses it). `owner-journey-acceptance` all steps but `[draft-quote]` and `demo-lead-quote-cleanup` fail only on the missing `create_agent_lead_quote`. `shops-protected-columns` 73/73 once; later runs failed with Postgres "could not write to log file … Input/output error" because the Docker VM disk is full: environmental, not this change.
Browser: production build under loopback-only sandbox against the acceptance stack, playwright-core + Chrome, two synthetic owners, then removed. Desktop 1280 on a Central device: onboarding suggests Central, owner picks Pacific, stored and confirmed; seeded job shows 10:00 AM on Calendar and the job card with the device-differs note; Home and Calendar agree; Settings change to Eastern moves no appointment instant and the job reads 1:00 PM; unconfirmed legacy default shows on Home, Setup and Settings; double-clicking Confirm leaves one confirmed zone. Mobile 390 on a Berlin device: Berlin offered under "From this device", invalid typed zone refused with no shop created, Phoenix typed and saved, owner A untouched, no overflow on onboarding, Home, Calendar, Settings. 34/51 checks passed; the other 17 are not this slice: 15 are the existing Stripe embedded-onboarding script that Settings loads from connect-js.stripe.com (a script fetch by the browser, no API call), 2 are React #418 hydration errors that occur only with reduced motion and also on untouched `/login`. Screenshots in the session scratchpad only.
Residuals: dead `booked-today.tsx`/`listTodaysAppointments` and `today-money.ts` still use the server day (not rendered); manager-notification preferences keep their own pre-existing zone; no database-level zone check (readers and send policy fail closed); a device zone alias (e.g. `US/Pacific`) may show the device-differs note; the reduced-motion hydration error on public pages; the acceptance stack needs a reset from main and more Docker disk before integration evidence is trusted again. The work log was read from the top and searched, not read in full.

[AI: claude-code] [DATE: 2026-12-02] [AREA: platform] [STATUS: done]
Lead-to-draft-quote continuity (`claude/quote-lead-continuity`, base `f0bc492`; one local commit, not pushed, no PR, no deploy). Defect: approving a `create_quote` made a draft with no `lead_id`, the lead's `quote_id` stayed empty, and the pipeline still offered "Quote this".
Change: a quote proposal may name its lead one way only: `lead_id` (an existing lead in this shop) or `lead_action_id` (the `create_lead` proposal that saved it). Nothing is matched by name, phone or the customer's other leads. The executor reads the reference before any write (`src/lib/quote-lead-link.ts`). When the lead belongs to the same customer, new migration `20261202120000_agent_quote_lead_link.sql` (`create_agent_lead_quote`: SECURITY DEFINER, empty search_path, owner or service role only, EXECUTE revoked from PUBLIC and anon) runs. It checks the approval, the lead (same shop), the customer and the lead's quote again under row locks (shops KEY SHARE → customers SHARE → leads UPDATE → pending_actions UPDATE; no existing function locks a lead and then stages an action, and staging locks shops first). It then writes the draft with `lead_id`, plus `leads.quote_id` and the action's `result_id`, in one transaction. A replay reports the existing draft and writes nothing, including no second timeline note.
Refused, with nothing created and the approval back to waiting: the named lead proposal is still waiting, the lead already has a quote, the lead can't be read, or `lead_id` is not a lead in this shop. Created unlinked as before, with the reason recorded on the action and shown in the decision record (never guessed): no reference, both references, a lead proposal not found or in another shop, a dropped or unconfirmed lead, a lead that's gone, or a different customer. The draft stays a draft: no stage moves, nothing is sent or booked.
Surfaces: the decision record says "Linked to the lead for …" and adds Open pipeline. Pipeline cards and the table show "Draft" before the amount. The lead panel shows "Draft quote, not sent" with "Review it, then send it from Quotes." and Open Quotes in place of "Quote this". Pipeline quote reads are now shop-bound. `seed:smoke`'s quote names the seeded lead proposal. Also fixed: dropping a quote proposal answered "Unsupported action_type: create_quote" after the drop had already been saved.
Verified (Node 24.15.0): unit 229 files / 3,690 passed / 4 skipped (new: `quote-lead-link` 18, `pipeline-lead-quote` 3); types; ESLint 0 errors (3 existing warnings); `next build --webpack` (16.4.6) exit 0. On the acceptance stack (135/135, this branch):
- `quote-lead-link.int` 10/10: replay, three concurrent approvals, two proposals for one lead, four parallel calls to the function, wrong shop, stale, ambiguous, customer mismatch, dropped/failed/unconfirmed, ACL.
- `demo-lead-quote-cleanup.int` 2/2: Clear demo data and `--clean-only` both remove the linked demo pair and keep a real linked pair.
- 13 more quote, approval, booking, send and tenant suites, 211/211.
- From zero equals upgraded (function body and ACL identical). Upgrade probe `scripts/verify-agent-quote-lead-link-migration.py` PASS on both stacks, 11/11 mutations caught.
- `release:acceptance -- --local`: owner journey 13/13 with the linked-draft step, holds intact.
Browser: production build under egress denial, a new synthetic owner through onboarding, 1280 and 390, every check passed, then removed. Evidence: `docs/demo/DEMO_READINESS_2026-12-01.md`.
NOT done: voice and Call Copilot proposals don't name a lead yet, so their drafts stay unlinked; no sending, booking, stage change or autonomous quoting; no push, PR, deploy, provider call, or shared or live data. After the post-commit run the acceptance stack goes back to main's ledger: reset it from this branch (`node scripts/test-stack.mjs reset --acceptance`) before testing this branch again.

[AI: claude-code] [DATE: 2026-12-01] [AREA: platform] [STATUS: done]
Investor-demo readiness, one coherent synthetic story (`claude/investor-demo-readiness`, base `479daa7`; one local commit, not pushed, no PR, no deploy). The story: new lead → context → what Gradia proposes → approval → draft quote → result.
Method: the exact base commit, run as a production build (`next start`) under OS-level egress denial against the idle, empty `gradia-release-acceptance` stack (134/134, same ledger). Owner created through the real onboarding UI; Chrome at 1280 and 390. Every fix below was a blocker seen in that walk first. Evidence and before/after: `docs/demo/DEMO_READINESS_2026-12-01.md`.
Fixed:
(1) Every approval toasted "Sent — it's on its way.", including a lead and a draft quote. Now a per-type result; only a text or email says sent.
(2) The draft-quote button said "Send it" (also reschedule and cancel), and the card showed no service or price. Now "Create draft quote", plus a menu-price preview built from the executor's own matching (`matchMenuServices` and `matchCustomerVehicle`, extracted and shared; behaviour unchanged).
(3) Review on a quote, reschedule or cancellation opened a note editor that could never save. Now reviewed as shown, Approve or Drop.
(4) "2 replies need your review" for a lead and a quote.
(5) Home and Activity said "Handled…" or "Logged…" for undecided work and "Texted…" for dropped work.
(6) The decided record said "nothing more for us to do"; it now shows the result and links it, and an approval without a result is "unconfirmed".
(7) The customer record had no vehicle or quotes; added both and "Waiting on you".
(8) With reduced motion, the Approvals queue, timelines, Ask Gradia chips and `/how-it-works` stayed at opacity 0.
(9) Widths: `mx-auto` pages without `w-full` shrank (Calendar 560 of 984 px), and auto grids clipped the 390 record and Activity.
(10) Raw stage, status and UUID values in selects.
(11) Demo data split the story across two people, contradicted itself, and showed SMOKE/[smoke-seed] text. Reseeded as one labelled story (Ada, `source: demo`, seeded decision-log reasons, `--timezone`). The seed and Settings → Clear demo data also remove what approving created.
(12) "from a call" printed for non-call drafts.
Home now shows why (decision log, else the stored note), what Gradia proposes, and the result.
Unchanged: authority, approval and pre-effect gates, executors (apart from the shared matching and that note), tenancy, consent, billing, providers, schema.
Verified (Node 24.15.0, sandboxed runner): unit 227 files / 3,667 passed / 4 intentional skips (+3 files, 36 new tests); types clean; lint 0 errors (3 existing warnings); `next build --webpack` exit 0. Restoring each fixed file to `479daa7` makes its new test fail (8 of 8 groups).
Integration on the acceptance stack: create-quote, approvals, quote-acceptance, agent-records, call-copilot-proposals: 112/112 on rerun. The first run had 3 approvals failures, one a gateway 502 before the database; that file then passed 4/4 three times.
Browser after: 13 story pages × 2 sizes with no overflow, clipping, console errors or outside requests; 23 routes at 390 unclipped; axe clean except an existing `nested-interactive` on mobile pipeline cards; reduced motion visible everywhere; story in 7 clicks at both sizes; Clear demo data left 0 rows.
The synthetic owner and shop were removed afterwards. Release acceptance is per commit: run on this commit, result in the handoff.
NOT done: hosted anything, real sign-in mail, providers, Stripe, model quality, Safari/Firefox, screen reader, 200% zoom, the full integration folder (CI is the authority).
Residual: no owner time-zone setting (default `America/New_York`; Home and Calendar can disagree), a draft quote is not linked to its lead, the price preview is not a lock.

[AI: claude-code] [DATE: 2026-12-01] [AREA: platform] [STATUS: done]
Independent review of the inbound SMS opt-out fix; rebased onto `origin/main` `e7c8b7e` (`claude/security-release`; the 11-30 commit `807c53f` is now `99c8ef6`; local only, not pushed, no PR). The only conflict was this file; every entry from both sides is kept. The 11-30 entry below is history: its "not rebased" and "no integration test" lines are superseded here.
Held up under review, unchanged: signature before claim, claim before write, record before acknowledge, tenant from the signed `To` (unique number; the RPC re-checks shop, customer and destination), ids-only page, START, short codes, `record_sms_keyword`, send policy. No SQL.
Confirmed (probes failing before the fix, or the route's own code for the fourth) and fixed, each only more restrictive: (1) full-width, zero-width, non-breaking-hyphen and `_STOP_` forms and ARRET were missed, and Twilio's signed `OptOutType=STOP` (Advanced Opt-Out; a shop's own keyword) was ignored and answered 200. Only STOP is read from the verdict, and none of the folding reaches START.
(2) Attempts were bounded in count, not time: a hung database or page destination meant no failed claim, no evidence and (database) no page. Now 4 s per attempt and 6 s for the page. (3) Retries reused a customer id that a merge can retire; now resolved each time. (4) A duplicate of an unfinished opt-out got 200; now 503 with zero side effects. Completed duplicates and everything else still get 200.
Verified (Node 24.15.0, OS-level network denial): unit 224 files / 3,634 passed / 4 intentional skips; types clean; lint 0 errors (3 existing warnings); production build exit 0; `git diff --check` clean. Real database (the idle `gradia-release-acceptance` stack, already at this tree's 134 migrations; not reset): 21 files / 245 tests, including new failed-then-redelivered STOP, every keyword and verdict with two shops, and a concurrent STOP.
One run failed in seeding (local Auth refused `createUser` at host load 12; no test in that file ran); three reruns of that file with three others then passed 47/47 each. `npm audit --omit=dev` is now 1 critical (cross-spawn) and 6 moderate (terser is new); not changed. Release acceptance is per commit, so it runs on the commit that contains this entry and is reported in the handoff, not here.
**Not run:** the full `eval/integration` folder (the acceptance stack omits pg-meta; `ci-integration` is the authority), mutation checks for this round (the command was declined), anything hosted or against Twilio.
Still open: as listed on 11-30, plus a function killed between the claim and the write (no page, no sweep of stale claims), unreadable shop credentials (401, unauthenticated, no page), and a signed message with no MessageSid (answered 200; Twilio always sends one). Not done: push, PR, merge, deploy, provider, shared or production data, secrets, messages.

[AI: claude-code] [DATE: 2026-11-30] [AREA: platform] [STATUS: done]
Release-candidate acceptance (`codex/hosted-acceptance`, base `09235a3`; local commit only, not pushed, no PR, no deploy). Audit: the earlier signed-in acceptance harness was never committed, and the first governed
playbook had only been tested with hand-supplied passing checks. New `eval/integration/owner-journey-acceptance.int.test.ts` takes ONE owner through 13 ordered stages using the product's own code: proxy gate and callback, one-time-link
cookie session, onboarding, Starting point, setup and Home truth, seven-step builder output, trusted evaluator, Control Center activation, billing blocked then ready through the SIGNED webhook route, activation, the real cron route with the
REAL pre-effect checks, approval and rejection, draft quote, and billing-lapse/pause stops. New `npm run release:acceptance` (`scripts/release-acceptance{,-core}.mjs`): per-commit report keeping local proof, read-only hosted probes and
human-attested hosted steps apart; it never prints READY on local proof and refuses the production alias. `test-stack.mjs`/`isolated-check.mjs`/network guards gain a fourth exact loopback target (`--acceptance`, 596xx) so acceptance cannot reset
another session's stack. The demo seed adds one marked `create_quote` proposal (no price of its own) and the investor runbook shows its result and its limits. Runbook: `docs/release/RELEASE_CANDIDATE_ACCEPTANCE.md`.
**No product blocker was confirmed; no `src/` file changed.** Verified (Node 24.15.0, dedicated disposable stack, all 133 migrations from zero, OS-level network denial): journey 13/13 repeatedly; 9 of 10 temporary product mutations caught, the survivor removed the
first of two duplicate guards and the durable command key still blocked the duplicate; unit 222 files / 3,581 passed / 4 intentional skips; types clean; lint 0 errors (3 existing warnings); Next 16.4.6 build; 29/29 probes against the local production build
(reported as rehearsal only); 10 related integration files / 162 tests (one failed first on a shop row left by the crash, which held its fixed number; it passed once that row was removed). Findings recorded, not changed: a vehicle with no saved size is quoted at the menu base price; `GRADIA_GOVERNED_MISSED_LEAD_V1` is deployment-wide, not per shop; no agent playbook stages quotes yet.
Not done: the full `eval/integration` folder locally (the acceptance stack omits pg-meta, so `ci-integration` is the authority), a signed-in browser walk, anything hosted, Stripe, provider, shared or production. The session was interrupted by a host crash; nothing was lost.

[AI: claude-code] [DATE: 2026-11-30] [AREA: platform] [STATUS: done]
Security/reliability release lane: an inbound SMS opt-out can no longer be acknowledged without a recorded suppression (`claude/security-release`, base `09235a3`; local commit only, not pushed, no PR, not rebased onto `bbe715c`).
Evidence first: the existing run-1 audit (Cloudflare security-audit skill, source `2cb6b20`, 10 confirmed findings) was read, not rerun. The work log records a fix for all ten plus the A2P item; the six follow-up fix branches were confirmed ancestors of the base. The audit listed this defect only as a hardening note (STOP skipped when `findOrCreateCustomer` fails).
Confirmed (MEDIUM; consent/reliability, not attacker-controlled): reproduced on the real route before the fix. If sender resolution failed, `POST /api/twilio/sms` skipped the STOP write, completed the claim and returned 200. The message was also stored with no customer, so the history scans that look for STOP by customer could not find it, and the send policy had nothing to refuse on.
Aggravated by an untrue assumption in the route: Twilio's documented default retry policy is `rp=ct`, so a 5xx is not redelivered. Also confirmed: END, REVOKE and `opt-out` were not recognized at all.
Fix: new `src/lib/sms-opt-out.ts` resolves the sender and writes the suppression FIRST (before intake, the thread or a model), three bounded attempts, never throws. If it still fails, the evidence is stored when it can be, the claim fails with 500 and one SEV-1 page goes out with the shop id and MessageSid only (no phone, name, text or database error; the SID is in the title so burst dedupe cannot hide a second person).
A signed STOP lost to a claim-storage outage also pages. END and REVOKE count only as the whole message; `opt-out` joins the permissive rule. START, short-code senders, signature-before-claim order, `record_sms_keyword` and the send policy are unchanged; nothing fail-closed was loosened.
Verified (Node 24.15.0): 12 new tests, 10 failing before the fix (2 are controls); 10 mutations, all caught; unit 221 files / 3,573 passed / 4 intentional skips; tsc clean; eslint 0 errors (3 existing warnings); `next build --webpack` exit 0; `git diff --check` clean. No SQL changed. **No integration test was run**: the local stacks may belong to another session, so `ci-integration` is the authority (`twilio-inbound-replay`, `consent-canonical`, `delivery-lifecycle-acceptance`).
Also looked at, no code change: a static migration scan found no non-trigger SECURITY DEFINER function left executable by `anon`, and spot-read `authenticated` ones check authority inside (text scan, not a live grant probe). `npm audit --omit=dev`: 1 critical (cross-spawn, Windows-only, via the MCP SDK) and 5 moderate (Sentry build tooling, major upgrade needed). Key-shaped strings in tracked files are test fixtures by name and context.
Still open: no durable recovery of failed SMS events; a database outage at the unauthenticated shop lookup does not page; a retried event whose thread row was first saved unlinked stays unlinked; legacy Stripe `invoice.paid` replay re-advances the credit period and pack checkout does not check `payment_status`; Aurinko has no event claim; no security headers; the shop-wide public-form quota; hosted alert delivery, backup/restore, rollback and live secrets/grants unproven.
Not done: push, PR, merge, rebase, deploy, provider setting, shared or production data, secret rotation, migration.

[AI: codex] [DATE: 2026-11-30] [AREA: platform] [STATUS: done]
Independently reviewed and verified the first Agentic OS UX slice on `codex/agent-os-home-setup`: the calmer shared shell, Operating Home, and owner-only Setup Readiness. Confirmed tenant-scoped read paths, fail-closed unavailable states, shop-local day/week boundaries, approval-record routing, and the separation of configured, test-ready, and live claims; no provider, execution, or mutation path was added. Focused verification passed 62/62, touched-tree ESLint passed, `git diff --check` passed, and the identical clean-install snapshot compiled with Next 16.4.6 and passed TypeScript plus the production build. The worktree's shared `node_modules` link lacks `jsdom`, Testing Library, and Sentry config packages, so an independent full-suite/typecheck rerun there stopped on dependency-resolution errors after 215 files / 3,473 tests passed; the clean-install implementation run completed 3,549 tests with four existing skips and only the expected repo-hygiene failure in its non-git verification copy. PR #164's first CI run exposed one unrelated timing assertion in the merged Call Copilot review test: the warning could render one transition frame before the Approve button re-enabled under load. The test now waits for both recovery states; product behavior is unchanged. No migration, provider call, authority change, shared or production data, deploy, or merge.

[AI: claude-code] [DATE: 2026-11-30] [AREA: platform] [STATUS: done]
First Agentic OS UX slice (`codex/agent-os-home-setup`, base `084939c`; uncommitted, no PR): Operating Home and Setup Readiness from the approved Figma
file (nodes 1:302 and 1:488). Shell: 232px words-only rail (icons only when collapsed), shop name, Setup in the pinned group, `aria-current`, the phone sheet
closes on navigation, `/setup` signed-in gate and topbar title; the header pill now counts channels, links to `/setup` and no longer says "All channels live".
`/dashboard` is rebuilt: the existing authorized operations queue first (unconfirmed outcomes and recorded conflicts ahead of approvals; rows link to the record,
inline approve moved to `/approvals`), today's jobs, recent activity, agent permission and call switch, money from recorded jobs and exactly linked quotes, channel checks.
Days and weeks use the shop's time zone. `/setup` derives nine steps (Figma's eight plus Starting point) and keeps configured, test-ready and live apart.
Every failed read is written as unavailable or not checked, never zero, empty or ready. New: `src/lib/{shop-day,operating-home,setup-readiness}.ts`, `src/lib/data/{operating-home,setup-readiness}.ts`,
`src/components/gradia/{operating-panel,setup-readiness-view}.tsx`, `src/components/gradia/home/`. Removed what Home no longer uses: dashboard-hero, kpi-row, kpi-spark, data/kpis, eyebrow and
`eval/dashboard-copy-ui.test.ts`; the B-03 and 2026-10-09 Home locks were replaced on purpose. `readActivityFeed` adds an `incomplete` flag; `listActivityFeed` is unchanged for its callers.
Copy differs from Figma where the backend cannot prove it: "Answering calls", "sample customers", "Availability can be read", "Calls handled". A test call stores only that it was placed.
Kept on purpose: the shipped dark tokens (Figma is light; `.light` was compared locally and stays unshipped) and the documented "Gradia Agents" label.
Not done: a person-handoff row (no queue source), per-channel live switches other than calls, writing `quoted_amount_cents` (nothing writes it, so money relies on linked quotes).
No migration, provider call, authority change, shared or production data, deploy or merge. Evidence: see the session report; visual checks used fictional data on the disposable local stack, removed afterwards.

[AI: claude-code] [DATE: 2026-11-20] [AREA: platform] [STATUS: done]
PR E, Call Copilot extraction and approval-first CRM proposals (`claude/call-copilot-proposals`, based on `origin/main` `afe4f5f` = merged PR D + selected-playbook lifecycle; PR opened non-draft, not merged).
Backend only: migration `20261120140000_call_copilot_proposals.sql` adds append-only, tenant-bound transcript segments (stored only after the PR D capture gate passes for the segment's EXACT captured time and the whole span lies inside one consented interval; card data redacted first and refused by the database; NO role can read them directly),
digest-identified evidence revisions with truthful coverage (`complete` only when provider-attested AND call ended, no unknown outcome, no mid-call gap, contiguous segments, matching count; otherwise `partial` with reasons), terminal extraction runs (an unknown outcome is never re-invoked), and append-only proposals
whose cited spans the database re-resolves (speaker, captured time, exact-span digest). `src/lib/call-copilot/` adds a strict closed extractor schema (ten approved proposal kinds, confidence + 1-5 citations per field), a Gradia-owned bounded extractor seam (fixtures only; no live model or provider), existing customer/vehicle resolution by canonical identifiers,
and a deterministic planner: executable proposals are staged as ordinary APPROVAL-REQUIRED `pending_actions` using existing action types (`resolve_customer`, `update_customer` vehicle block, `record_interaction` note, `create_quote` names-only draft, `book_appointment`, `send_sms` strictest category); lead update, follow-up task and customer memory are review-only; ambiguity, conflicts, low confidence, ungrounded or unverified values stay reviewable and are never guessed;
instruction-shaped text and card/sensitive data are refused. `control_claim` (the existing executor boundary) gains ONE recheck that can only deny, with the rest of the function unchanged (asserted by a unit lock, the upgrade probe and a textual comparison): it denies an edited payload, an automatic (non-human) claim, a revoked requester, consent no longer permitting CRM mutation, changed evidence, an inactive bound agent definition, or a changed customer identity. Customer-specific memory enters the existing reviewed-memory candidate lifecycle inert via an owner-session hand-off.
Evidence (disposable stacks only, Node 24.15.0): unit 209 files / 3,365 passed, 4 skipped; tsc, full eslint (3 existing warnings, 0 errors) and `next build --webpack` (Next 16.4.6) clean; upgrade probe `scripts/verify-call-copilot-proposals-migration.py` PASS on existing data with 15 `--mutate` defects each caught; all 131 migrations apply from zero on a fresh stack and the upgraded stack and the from-zero stack have identical `call_copilot_*` and `control_claim` definitions;
`call-copilot-proposals.int.test.ts` 41 tests (replay, 12-way/6-way concurrency, tenant isolation, revocation, prompt injection, PII, partial coverage, unknown outcomes) clean 41/41 twice at the final tree on the from-zero stack; the existing suites touching `control_claim` passed, but host load (Docker VM saturated by other sessions) made other runs fail on timeouts and transport errors and **no single clean run of the whole `eval/integration` folder was obtained, so `ci-integration` is the authority** (details and the missing-`SUPABASE_SERVICE_ROLE_KEY` runner caveat in the handoff). Found and fixed on the way: the database card detector matched UUIDs (about 10% Luhn false positives) and an instruction hidden next to a narrow cited span.
Not done: any route, UI, provider seam, live extractor, extractor output cache, retention job, lead/task/memory executors, customer-scoped memory retrieval (a published customer candidate would be retrievable shop-wide; the PR F review must show the scope), deploy, shared or production data, pricing, merge. Next 16.4.6 route docs were not needed: no route, page or action changed.
Details and limitations: `docs/architecture/CALL_COPILOT_PROPOSALS.md`; handoff: `docs/handoffs/CALL_COPILOT_PR_E_RESUME.md`.

[AI: claude-code] [DATE: 2026-11-19] [AREA: platform] [STATUS: done]
PR C, governed (selected-playbook) run lifecycle (`claude/selected-playbook-lifecycle`; PR #161, non-draft, not merged).
Extends the merged scheduled-run claim (no second executor, no second claim table): migration `20261120103700_agent_run_step_lifecycle.sql`
adds steps, stable commands (immutable identity, database-derived idempotency key, optional per-agent dedupe key) and write-ahead attempts,
heartbeats, stale-lease recovery that classifies a dead worker from its evidence (in-flight attempt => `unknown` + one reconciliation wait;
nothing in flight => resumable), pause/cancel/kill request and acknowledgement (requested is not stopped; provider cancellation is a separate
per-attempt state), one open wait per run with reason/due/owner/escalation/typed tenant-checked links, a resume claim that bumps the attempt
fence and re-validates the exact binding, human reconciliation (owner/manager, written note; only a confirmed non-effect allows one new
admitted attempt), an append-only event ledger, and a pre-effect gate (binding, immutable grant, credit budget, approval status + payload hash,
plus six application checks stored as evidence). Unknown provider outcomes are never retried. New states `waiting/paused/cancelled/killed`
exist only for governed runs; legacy rows are untouched. TS: `run-lifecycle.ts` (fail-closed wrappers), `pre-effect-checks.ts`,
`run-executor.ts` (step runner; effects injected, no provider imports); the cron tick runs `recoverStaleRuns` + `drainResumableGovernedRuns`
(executor stays OFF). Existing run-list copy gained wording for the four new states. One deliberate contract change: an expired governed lease
with NO attempt in flight is now resumable instead of `unknown` (`agent-runtime-binding.int.test.ts` updated); an in-flight attempt is still
`unknown`. Evidence on the disposable local stack (Node 24.15.0): 52 new integration tests (36 lifecycle + 16 executor) and the existing
lifecycle/binding suites (87 total) pass twice; unit 202 files / 3,190 passed, 4 skipped; tsc and eslint clean (3 existing warnings);
`next build --webpack` exit 0; upgrade probe `scripts/verify-agent-run-lifecycle-migration.py` (28 checks, rolled back) on a stack still at
the previous schema; 7 mutation checks (each caught, then restored). Related suites: `tenant-relationships` has one failure in the service-proof
send path ("Service purpose could not be verified"), unrelated to this change and not re-checked on pristine main. Not done: enabling the
governed executor, any playbook or provider adapter, a trusted content classifier, escalation delivery, any operator screen for
waits/control/reconciliation, event/manual governed triggers, ledger retention, deploy, shared or production data, billing, Call Copilot, merge.
The migration was renamed from `20261119120000` because a parallel session already used that version. Details and limitations:
`docs/architecture/AGENT_RUN_LIFECYCLE.md`; handoff: `docs/handoffs/CLAUDE_AGENT_RUN_LIFECYCLE_PR_C_RESUME.md`.

[AI: claude-code] [DATE: 2026-11-19] [AREA: platform] [STATUS: done]
Commercial Billing PR F3 (`claude/commercial-billing-f3-reconciliation`, base `01eacaa`, Stripe TEST mode only; PR opened non-draft, not merged): polling reconciliation of subscription state for when signed Stripe
webhooks stop. A fourth leased worker task (`subscription_poll`, same cron route) claims ONE due shop at a time (migration `20261119120000_commercial_subscription_poll.sql`: per-shop schedule/rate limit + append-only
observations as the replay claim; tenant, customer, known subscription and Checkout attempt come only from server rows), reads Stripe GET-only (`GET /subscriptions?customer=…&status=all`, plus the server-held Checkout session for a
never-seen subscription), judges it with the SAME normalizer as the signed webhook, and applies a material difference only through the one subscription writer under a new source `provider_poll`. It cannot clear a sticky integrity
block (only `reviewed_reconciliation` can), never marks `active` from ambiguous/unverified evidence (truncated reads, another live subscription, unverified/elapsed period, unbound subscription), still applies restrictive states
(past_due/canceled), orders its evidence 5 minutes before the claim so a fresh signed webhook wins, treats a metadata shop id as a cross-check that blocks only the customer's own shop, backs off 15 min→6 h on failures, and is
observable (observation rows, overview function, worker counts, all-unreadable run = 503 alert). `commercial_subscription_apply_evidence` and `commercial_execution_gate` were widened in place (source `provider_poll`, verified
period required; the gate widening was found necessary by the first integration run). Verified: unit 202 files / 3205 passed (+28 poll, +6 worker), integration `commercial-subscription-poll` 32/32 (x3) and 10 commercial/membership/tenant
files 263/263, upgrade verifier PASS and both `--mutate` checks fail as required, F1/F2 verifiers PASS, types/lint clean. **No real Stripe request was made** (no TEST credentials were used); the real object shapes, a
webhooks-stopped renewal on a test clock, the failure directions and zero-write confirmation are manual (runbook section 7). Deliberately NOT done: live mode, deploy, production/shared Supabase, any merge, settlement scheduling, polling of
Checkout-create unknowns, advancing expired Checkout attempts, provider-fact rows from polling, resubscription, and every open founder policy (proration, grace/dunning, tax, refunds, reviewer role, resend policy, Metronome, production
promotion). Details: `docs/architecture/COMMERCIAL_SANDBOX_ACCEPTANCE.md` ("PR F3"), `docs/qa/COMMERCIAL_SANDBOX_ACCEPTANCE_RUNBOOK.md`, `docs/handoffs/COMMERCIAL_BILLING_PR_F3_RESUME.md`.

[AI: codex] [DATE: 2026-11-18] [AREA: platform] [STATUS: done]
Added a bounded demo-readiness polish slice on `codex/demo-readiness-polish` after
merged signed-in acceptance PR #154. `UsagePill` now preserves Next.js redirect and
not-found control flow before handling genuine optional-read failures; delegated
message approvals render a semantic, human-readable UTC queue time; Settings retains
one `knowledge` navigation anchor with a distinct reviewed-memory card id; and the
chat eyebrow/progress text uses the full muted token that passed acceptance contrast.
Added four source locks. Validation: 199 unit files, 3,166 passed and four intentional
skips; focused tests 21/21; TypeScript, touched-file ESLint, `git diff --check` and the
isolated Next.js 16.2.6 webpack production build passed. No schema, authority, billing,
provider, shared data, deployment or production state changed.

[AI: codex] [DATE: 2026-11-18] [AREA: platform] [STATUS: done]
Reviewed signed-in launch acceptance PR #154, including its auth-route inventory,
team-queue presentation scope, responsive topbar, accessibility changes and locking
tests. Rebased `claude/signed-in-launch-acceptance` without conflict onto current
`origin/main` `b528e96` (merged commercial-billing PR #153). After the rebase, the
three focused regression files passed 25/25, TypeScript passed and touched-file ESLint
passed. No authority, schema, provider, Stripe, shared data, deployment or production
state changed; hosted acceptance and real-provider/model/Checkout paths remain gates.

[AI: claude-code] [DATE: 2026-11-18] [AREA: platform] [STATUS: done]
Commercial Billing PR F2 (`claude/commercial-billing-sandbox-f2`, Stripe TEST mode only; PR opened non-draft, not merged): the exact Founder Pilot
subscription item set (licensed base x1 + the six reviewed metered Prices, by lookup key, any order, no quantity on metered items) now gates Checkout
creation and retrieval (read-only resolve of Price/Product/Meter, `line_items` expanded on retrieval, item-set digest in the request fingerprint) and the
signed subscription webhook (`commercial-subscription-items.ts`; the database is unchanged: anything but the exact set is the existing sticky
`catalog_mismatch`). Per the founder's 2026-11-18 direction the F1 meter contract is the TEST-mode contract, so `REVIEWED_SETTLEMENT_METER_MAPPING` is
provisioned from one source of event names and pinned equal to the sandbox contract (value basis unchanged; no price, allowance, cap or catalog change).
Added a leased, bounded, fail-closed billing worker (pending settlement dispatch, unknown-delivery reconciliation that never resends, approved-only
adjustment application) with migration `20261118120000_commercial_worker_lease.sql` (objects only; lease is an optimization, per-line claims stay the
safety), a `CRON_SECRET`-authenticated GET cron route (`/api/cron/commercial-billing`, disabled unless `GRADIA_COMMERCIAL_BILLING_WORKER=enabled` + TEST
config) and a dispatch preflight that refuses to send unless the read-only sandbox verifies. Added the opt-in real Stripe test-clock harness
(`npm run billing:test-clock-acceptance`; fenced allowlist, owned-object and live-response guards, CI refused, always deletes its test clock, finite output)
and a stricter readiness report (offline: local fixtures PASS and real Stripe acceptance `NOT RUN`; READY also needs a verified sandbox, current real evidence
and operator-attested manual steps). Verified: unit 189 files / 3012 passed, new integration (`commercial-worker` 11) and the updated PR C/D/E1/F1 billing
suites, upgrade verifier PASS (and fails under mutation), types/lint clean, `next build --webpack` exit 0, and a full integration run whose only failures are the same 10 pre-existing messaging/delivery files that fail identically on pristine main (plus one flaky booking test). **The real Stripe run was NOT
executed:** no Stripe TEST credentials were available to this session (none were read), so the harness is proven only against a local stand-in; hosted Checkout
completion and a Stripe-delivered webhook are manual steps. Deliberately NOT done: live mode, deploy, production/shared Supabase, any merge, settlement
scheduling (system-actor policy undecided), Metronome evaluation, and the open founder policies (partial-day seat proration, grace/dunning, tax, refund/credit
eligibility, resubscription, reviewer role/UI, voice/SMS runtime gating, unknown-delivery resend). Details: `docs/architecture/COMMERCIAL_SANDBOX_ACCEPTANCE.md`
("PR F2"), `docs/qa/COMMERCIAL_SANDBOX_ACCEPTANCE_RUNBOOK.md`, `docs/handoffs/COMMERCIAL_BILLING_PR_F2_RESUME.md`.

[AI: claude-code] [DATE: 2026-11-16] [AREA: platform] [STATUS: done]
Provider boundary V1 review follow-up (PR #148, `claude/provider-boundary-sms-email`): the content-free hold marker
claimed idempotency but `recordBoundaryHold` did a lookup then an insert, and Aurinko email has no durable replay claim,
so simultaneous duplicate deliveries could each write a marker. Reproduced on the disposable Postgres stack first
(24 concurrent writers wrote 22 markers; the lookup also matched unrelated system rows carrying the same key text).
Migration `20261116120000_provider_boundary_hold_unique.sql` adds a partial unique index over marker rows only
(`shop_id, channel, metadata->>'boundary_hold_key'`, `role='system'`, `source='provider_boundary'`, `kind='hold'`) after
removing any later duplicate markers; `hold.ts` is now a single atomic insert where `23505` means already recorded.
No new table, column, grant, policy or function; RLS, cascades and service writers unchanged; raw evidence untouched.
Verified: new `eval/integration/provider-boundary-hold.int.test.ts` (3/6 failed before, 6/6 after, 3 runs), rolled-back
upgrade probe `scripts/verify-provider-boundary-hold-migration.py`, from-zero stack reset (124 migrations),
`twilio-inbound-replay` and `delivery-lifecycle-acceptance` integration files, unit 2,877 passed, lint, types (only the
pre-existing `@testing-library` errors), build. origin/main merged in. Deliberately NOT done: Aurinko provider-event
replay claim/lifecycle, billing, voice, live evals, deploy, production, merge.

[AI: claude-code] [DATE: 2026-11-16] [AREA: platform] [STATUS: done]
Provider boundary V1 (`claude/provider-boundary-sms-email`): the first bounded Gradia-owned model/provider security
boundary, for public inbound SMS and email classification and immediate drafting only (`src/lib/provider-boundary/`;
`sms-classifier`, `email-classifier`, `sms-drafter.draftSmsReply`, `email-drafter.draftEmailReply`; the Twilio SMS and
Aurinko email routes). A finite deterministic preflight holds clear role/tool/policy override, secret-exfiltration,
alternate-recipient, claimed consent/price/booking, smuggling-shaped (bidi/control/invisible) and oversized input
before any CRM write or model call; a held message keeps its raw evidence and gets one content-free idempotent
`system` thread note, with no model call, metering, customer, lead, draft or send. Model input is a bounded, redacted,
fenced excerpt (no phone/email/links/ids/headers/secrets/sender/display name; email phone now extracted in code);
structured output is strict-schema plus an output policy, and model output cannot carry tenant, recipient, channel,
consent, purpose, policy, tool, price, booking or execution authority. Provider error/timeout/malformed/unsafe output is
a typed hold, never `is_lead:false`; email's old fail-open "treat as inquiry" path is removed; SMS now completes the
event as a hold instead of 5xx-retrying (an unexpected throw still meters and fails the claim). Logs carry closed
fields only. Normalization is applied only at the proposal boundary; stored evidence is untouched. Also fixed: the
inbound-email drafter prompt's literal `{make/model}` made LangChain throw before the model call on every draft
(swallowed by the route's try/catch); now escaped. Evidence: `eval/provider-boundary.test.ts` and
`eval/provider-boundary-routes.test.ts` (all providers mocked; mutation check: removing the preflight fails 83 tests,
the output text policy 16). Deliberately NOT done: live evaluations (prompt wording changed, so a human must run
`npm run eval` before provider activation), a dedicated held-message review surface, other drafters/call sites,
Aurinko provider-event replay claim, embeddings, billing, voice, Agent OS storage, deploy, merge. Integration files
`twilio-inbound-replay` and `delivery-lifecycle-acceptance` had mock shapes updated but were not run locally.
Details: `docs/architecture/PROVIDER_BOUNDARY.md`; handoff: `docs/handoffs/PROVIDER_BOUNDARY_V1_RESUME.md`.

[AI: claude-code] [DATE: 2026-11-15] [AREA: platform] [STATUS: done]
Security audit run-1 residual of finding #6 (`claude/security-fix-remaining-voice-columns`): the voice
provider identity and launch gate on `public.shops` were still owner-writable through PostgREST. Reproduced
first on a private disposable Supabase stack (`gradia-voice-columns`, port 59431): an owner JWT PATCHed
`vapi_assistant_id`, `vapi_phone_number_id`, `voice_live`, `voice_test_called_at` and `vapi_server_secret_enc` on its
own row in one request (accepted), and INSERTed a shop born live with a provider identity (accepted); only the
existing unique index stopped claiming an assistant id held by another shop. Migration
`20261115120000_shops_voice_columns_guard.sql` extends the existing `shops_protected_columns_guard` in place
(CREATE OR REPLACE; same trigger, SECURITY INVOKER, 42501 / DETAIL server_written / HINT column): all five are
refused on UPDATE (including clearing, and `voice_live` in both directions) and must equal their defaults on INSERT
for `authenticated`/`anon`; service_role, SECURITY DEFINER and migrations are unaffected; no row is rewritten.
`setVoiceLive` previously ran the launch gate in the action and then wrote through the owner session, so a direct
PATCH skipped the gate; it now goes through `src/lib/voice-live.ts`, which takes shop and user from the session,
re-verifies ownership with the service client, evaluates the gate on the fresh row and repeats it in the UPDATE's own
WHERE clause (a lost add-on or cleared assistant between read and write writes nothing). The unused owner-session
`saveVapiAssistantId` (it let an owner store any assistant id, which the hourly sync would then PATCH) is deleted.
The other writers (`syncVoiceAssistant`, `attachVoiceNumber`, `startVoiceTestCall`, the voice-sync cron, the Stripe
webhook) already used the service client; a structural unit test now locks that set. Deliberately left owner-writable:
`voice_config` and `credit_limit`. Not claimed: the guard cannot prove a stored provider id belongs to the shop at
Vapi; that rests on the trusted writers, and there is no unique index on `vapi_phone_number_id` (existing data was not
inspected, so none was added). Existing rows are not repaired; `scripts/preflight-voice-columns.sql` is a read-only
operator query for shops that may already hold forged values. Evidence on the private stack, Node 24.15.0: new
integration suite 35 tests plus the extended protected-columns suite (73), 108 passed together and 24 fail with the
previous guard function restored; full integration 952 passed (75 files, zero failures) and full unit 2,679 passed
(4 existing skips), both after rebasing onto main `1ce68de` (PR #144's migration sorts before this one, so
on a stack that already held this migration it needs `migration up --include-all`); `scripts/verify-shops-voice-columns-migration.py` PASS (real migration SQL in a rolled-back
transaction: exploit reproduced on the old guard, rows unchanged, defaults, transitions, cross-tenant, anon, service
and definer writers); tsc, eslint and the offline webpack build clean. The literal `supabase db reset` from-zero path
was blocked by the auto-mode classifier and not used; the stack had been built from all 120 migrations before this one
was upgraded onto it. The integration allowlists (`_db.ts`, `_network-guard.ts`) name only the fixed stacks, so the
private stack was allow-listed locally and that change is NOT committed; CI runs these files on its own stack. No
live Vapi/Twilio call, shared or production data, secret, deploy, provider configuration, billing or A2P change, and
no merge. Handoff: `docs/handoffs/CLAUDE_SECURITY_VOICE_COLUMNS_RESUME.md`.

[AI: claude-code] [DATE: 2026-11-13] [AREA: platform] [STATUS: done]
Security audit run-1 finding #3 (`claude/security-fix-sms-consent`): inbound SMS opt-in
detection (`looksOptedIn` in `src/lib/agent-audience.ts`) was an unanchored word regex, so
ordinary prose such as "when can you start on my car?" called `record_sms_keyword` with
`p_opted_in=true`, lifting an `sms_keyword` STOP suppression and stamping
`marketing_consent_at`. Opt-in is now a whole-message match (NFKC, bounded surrounding
whitespace/punctuation stripped, 40-char raw cap, case-folded) against START, UNSTOP,
SUBSCRIBE, OPT IN/OPTIN. Deliberately NOT included: YES (a routine appointment-confirm
reply; Twilio treats it as opt-in, we choose the consent-preserving side) and
"subscribe please"-style phrases. `looksOptedOut` is unchanged and still permissive, and
still wins in the route. No SQL/RPC change (`record_sms_keyword` already ties destination
to customer and shop), so tenant scoping is asserted at the route. Regression tests in
`eval/send-policy.test.ts` and `eval/webhooks.test.ts`: exploit prose writes no consent,
valid START, opt-out precedence, replayed START idempotency, shop/customer/destination
binding. No Twilio/live call, deploy, secret or migration change. The unit suite ran with
`platform/node_modules` symlinked; `jsdom`/`@testing-library` are absent there, so
`eval/agent-builder-navigation.test.tsx` could not start (unrelated).

[AI: claude-code] [DATE: 2026-11-04] [AREA: platform] [STATUS: done]
Commercial Billing PR B (`claude/billing-seat-proration`): replaced PR A's
`seat_proration_unavailable` with immutable membership billing history and
deterministic daily extra-seat proration. Migration
`20261104140000_membership_billing_history.sql` adds append-only, tenant-bound
`commercial_membership_events` and `commercial_membership_coverage`, a row trigger on
`shop_memberships` that captures every billing-relevant change in the same transaction
(RPC, invitation, bootstrap and direct trusted writes), an interval guard, a
service-only idempotent correction RPC and an owner/service read RPC. Coverage starts at
the migration instant with a snapshot of existing memberships; nothing earlier is
claimed or backfilled. `src/lib/commercial-seat-proration.ts` computes UTC seat-days
(distinct users, any-instant rule, included 3, rounded once half-up) and returns the exact
gap when coverage is incomplete; the PR A preview now assembles `invoiceTotal` only when
base, seats and usage are all available. The PR A usage calculation is unchanged. No
Stripe, checkout, subscription, meter, webhook, tax, dunning, refund, UI, deploy or
shared-data change. The literal `supabase db reset --version` upgrade path was blocked by
the auto-mode classifier and is NOT used; `scripts/verify-membership-billing-migration.py`
applies the migration's real SQL inside a rolled-back transaction and was run. Details:
`docs/architecture/MEMBERSHIP_BILLING_HISTORY.md`.

[AI: codex] [DATE: 2026-11-04] [AREA: docs] [STATUS: done]
Prepared Commercial Billing PR B on `claude/billing-seat-proration`: immutable,
tenant-authorized membership billing history and deterministic daily additional-seat
proration, with explicit coverage gaps, atomic membership/event capture, replay,
rounding and migration tests. Stripe checkout, subscriptions, meters, webhooks, tax,
dunning, refunds, UI, deployment and production/shared-data changes remain outside
this assignment. No application or external-system mutation occurred in this entry.

[AI: claude-code] [DATE: 2026-11-04] [AREA: platform] [STATUS: done]
Commercial Billing PR A (`claude/commercial-billing-ledger`): added the tenant-safe,
append-only commercial usage-recognition ledger and a deterministic period preview.
Migration `20261104130000_commercial_usage_recognition.sql` adds an immutable catalog
registry, immutable recognitions and compensating corrections (service-role RPC writes
only, owner-only authority-checked read, no browser-role table access) and a plain
unique index on `usage_events (shop_id, id)`; no `usage_events` row is modified or
reclassified. `src/lib/commercial-usage*.ts` hold the contract, exact scaled-integer
preview (allowances, highest-value-only outcomes, markup floors, one combined cap) and
service wrappers. Seat proration returns `seat_proration_unavailable`; no producer is
wired because old voice rows carry no call direction and rate-card wholesale. No
checkout, Stripe call, meter, webhook, deploy or shared-data change. The
upgrade/ACL/immutability probe `scripts/verify-commercial-usage-migration.py` was
written but NOT executed (blocked by the auto-mode classifier); it must be run before
merge. Details: `docs/architecture/COMMERCIAL_USAGE_RECOGNITION.md`.

[AI: codex] [DATE: 2026-11-04] [AREA: docs] [STATUS: done]
Prepared the isolated Commercial Billing PR A handoff on
`claude/commercial-billing-ledger`. It limits Claude to an append-only,
tenant-authorized commercial usage-recognition and deterministic period-preview
foundation over the approved catalog, with exact replay/concurrency, outcome
deduplication, markup evidence, cap and isolation requirements. Checkout, Stripe
meters/webhooks, seat-proration invention, tax, dunning, live mode, deployment and
shared-data changes remain explicitly outside PR A. No application, Stripe or
production change occurred in this entry.

[AI: claude-code] [DATE: 2026-11-04] [AREA: docs] [STATUS: done]
Ran the Stripe sandbox browser handoff. In the empty Gradia sandbox (`acct_…4uAK`,
verified by the "testing in a sandbox" banner) I created one product, "Gradia Founder
Pilot" (`prod_VZJEf6qd7rbr8i`, metadata catalog_version/plan_key), with the manifest's
$199/month price (`price_1UYAbmK7rmyH4uAK2g67Wr8K`, lookup key
`gradia_founder_pilot_2026_11_monthly`) and $39/month seat price
(`price_1UYAbmK7rmyH4uAKaQ5vYkbY`, lookup key `gradia_operator_seat_2026_11_monthly`),
both licensed, no trial. Customer Portal (sandbox) already matched policy; I only
enabled Tax ID editing and saved. Not done: meters, webhooks, customers, subscriptions,
test clock, portal login link, any live-mode/production/code/activation change. Branch
`claude/stripe-sandbox-setup`; nothing committed.

[AI: codex] [DATE: 2026-11-04] [AREA: docs] [STATUS: done]
Added a sandbox-only Stripe browser handoff for Claude Code. It translates the
founder's tiered, per-operator and pay-as-you-go references into the already-approved
hybrid Gradia catalog, requires read-only inventory before mutation, permits only
the manifest-defined sandbox workspace/seat prices and safe portal settings, and
blocks live mode, secrets, duplicate lookup keys, invented meters, production
webhooks and checkout activation. It records that the meter/settlement contract
must be reviewed in code before usage objects are created. Work is on
`codex/stripe-sandbox-browser-handoff`; no Stripe, deployment, provider, shared-data
or production action occurred in this entry.

[AI: codex] [DATE: 2026-11-04] [AREA: docs] [STATUS: done]
Recorded the founder direction to complete Gradia for a full production launch rather
than stop at pilot acceptance. Added an evidence-backed launch-readiness contract
covering the already-merged Cursor UI, remaining Agentic OS/product spine, disabled
Gradia subscription checkout, Stripe settlement gaps, security/reliability gates,
signed-in usability acceptance and controlled production activation. Updated the
Agentic OS master plan title and directive without changing application behavior,
prices, providers, shared data, deployment or production gates. Work is on
`codex/production-launch-readiness`; no merge or deployment occurred in this entry.

[AI: cursor] [DATE: 2026-10-29] [AREA: platform] [STATUS: done]
Added a read-only Operations Brief to `/team` on `codex/operations-brief-ui`.
The server-rendered component consumes the existing authorized `OperationsOverview`
loader, preserves source links and observation time, and distinguishes unavailable,
empty, partial, needs-review and outcome-unconfirmed states. It does not add retries,
mutations, a new route, a second agent schema or any PR #85 code. Validation results
on Node 24.15.0: focused UI/queue tests 23/23; full unit suite 1,710 passed with
four existing skips; TypeScript, full lint and the Next 16.2.6 webpack
production build passed. Signed-in browser acceptance was not run. No push, merge,
deployment, shared database or provider activity occurred.

[AI: cursor] [DATE: 2026-09-24] [AREA: docs] [STATUS: done]
Reconciled MVP documentation onto `codex/mvp-documentation-reconciliation`
and opened draft PR #49. Recorded the September 11 documents as authority,
PR #48 as merged draft-only Control Center code, and left founder `CONTEXT.md`
at local `20e153a` untouched. Did not implement features, merge, or deploy.

[AI: cursor] [DATE: 2026-09-24] [AREA: docs] [STATUS: done]
Recorded the founder trial decision: no free trial. A future exception, if
ever approved, is manual tools only and excludes AI. Recorded payments/POS as
a future intention, not current MVP. Described fleet accounts and full work
orders without adding them to the pilot. Added this log and the README rule.
Moved loose parent-folder clutter into `old-gradia-info/`. Did not move
`platform/`, `marketing/`, worktrees, or scripts.

[AI: cursor] [DATE: 2026-09-24] [AREA: docs] [STATUS: done]
Recorded the founder confirmation that full work orders are a future Gradia
product system, alongside payments and POS. Fleet accounts stay described
only. No build, merge, or deploy.

[AI: cursor] [DATE: 2026-09-24] [AREA: docs] [STATUS: done]
Recorded three future products, not in the MVP: win-back campaigns, Google
review request texts, and on-the-go owner access by texting a Gradia number
or an in-app Muse-style conversation. Same Agent. No build, merge, or deploy.

[AI: cursor] [DATE: 2026-09-24] [AREA: docs] [STATUS: done]
Added `docs/CHEAT_SHEET.md` and linked it from the README and `CLAUDE.md`.
No product code, merge, or deploy.

[AI: cursor] [DATE: 2026-09-24] [AREA: docs] [STATUS: done]
Corrected the diary `CONTEXT.md` on this branch so it no longer outranks the
five September 11 documents. Fixed the false "no data export" and "email is
read-only" lines, and stopped the build list from sending the next session to
billing. Founder checkout untouched. Parent `CLAUDE.md`, pricing, and
`WHAT_GRADIA_DOES.md` got the same warning. No application code.

[AI: cursor] [DATE: 2026-09-27] [AREA: platform] [STATUS: done]
Finished the local Control Center execution slice on
`codex/mvp-policy-execution` at `f2fccee`. Saving a draft still does nothing
until the owner activates that revision. The approval claim rechecks the
current policy, and catalog automations are marked automatic instead of
looking like an owner approval. Verified on the disposable test stack only:
1,024 unit tests passed with the four existing live skips, 210 integration
tests passed with zero skips, and the permission/rollback probe passed.
Preview deploy for this branch is disabled. Not pushed, merged, or deployed.
Manager approval stays owner-only. Direct tools, voice, alerts, and crons are
not covered by this claim.

[AI: codex] [DATE: 2026-09-29] [AREA: platform] [STATUS: done]
Resumed policy execution commit `f2fccee` without recreating completed work.
Finished disposable browser activation verification and reran 1,024 unit tests
(four intentional live skips), 210 integration tests (zero skips), lint, offline
Node 22 build and post-build typecheck. Corrected the historical 70→71 probe to
remove later dependent tables only inside its rolled-back transaction; all 72
ledger, permission, relationship and refusal probes pass. Existing editor and
executor reused; no second settings screen. The bounded execution slice is ready
for local review; complete direct-tool/transport policy coverage and delegated
manager approvals remain outstanding. No push, merge, deployment, production or
provider activity. Founder checkout and CONTEXT.md preserved. See the September 29
entry in `docs/architecture/CONTROL_CENTER_IMPLEMENTATION.md` for limitations.

[AI: codex] [DATE: 2026-09-29] [AREA: platform] [STATUS: done]
Added the bounded Agent capture adapter: owner-Agent notes/leads and MCP lead
proposals now use a durable, current-policy staging RPC and the existing approval
executor. Added migration 73, command retry binding, token revocation checks and
Shadow Mode enforcement. Verified 1,037 unit tests (four existing live skips),
220 integration tests (zero skips), fresh 73-migration initialization, all existing
migration probes, lint, offline build and post-build typecheck. Live model routing
evaluation remains unrun; capture prompt wording and its eval expectations now say
queued rather than saved. Direct customer edits/materialization and MCP memory
writes remain the next adapter work. This does not complete universal Control Center
coverage. No push, merge, deploy, production/provider action or founder-file change.

[AI: cursor] [DATE: 2026-10-01] [AREA: platform] [STATUS: done]
Finished the local record-command slice on `codex/mvp-policy-execution`.
Owner-agent customer edits, MCP identity resolution, and MCP reported history
now queue for review and commit only inside the existing approval claim.
Lead-only matches queue identity resolution instead of creating a customer or
disappearing. Customer and vehicle writes advance `updated_at`, so a stale
snapshot rolls back. Verified on the already-initialized disposable stack:
16 record integration tests, 30 adjacent integration tests, and 16 focused
unit tests passed; typecheck and touched-file lint passed. No from-zero reset,
full suite, build, browser pass, push, merge, or deploy. MCP read scoping,
voice, alerts, crons, and delegated manager approval remain uncovered.

[AI: codex] [DATE: 2026-10-01] [AREA: platform] [STATUS: done]
Completed verification and hardened the existing local record-command slice.
Customer/vehicle edits, identity resolution and reported history use existing
policy-controlled approvals with atomic domain write, audit and claim. Added
canonical lead identity comparison, field-bound vehicle snapshots and customer-bound
history references. Final Node 22 results: 1,048 unit tests passed (four intentional
live skips), 239 integration tests passed (zero skips), lint, offline build and
post-build typecheck passed. All 75 migrations initialized from zero in a separate
unlinked disposable stack; all migration probes and 26 relationship checks passed.
A fictional customer edit was approved in the local browser and verified in the
database with exactly one decision audit. Local preview preserved. Live model evals
and broader policy coverage remain outstanding as documented in
`docs/architecture/CONTROL_CENTER_IMPLEMENTATION.md`. Nothing pushed, merged,
deployed or sent to production/providers; protected founder checkout unchanged.

[AI: cursor] [DATE: 2026-10-01] [AREA: platform] [STATUS: done]
Added the first half of normalized lead intake on `codex/mvp-lead-intake`,
based on `a02fc97`. `record_lead_intake` writes one envelope and one workflow
transition in the same transaction, deduped on provider plus provider event id.
The shop id is an explicit argument. Contact text is stored only. The workflow
stays in `identity_review` with handoff pending. A duplicate, an out-of-order
explicit thread, and a replay after the row is saved keep a single record and
do not create a customer, lead, consent row, or approval. Focused result on
the already-initialized disposable stack: 3 unit tests, 4 integration tests,
touched-file lint, and typecheck passed. Migration `20261001130000` was applied
in place (ledger 76); no from-zero reset, full suite, or build. Did not wire
live SMS, the website form, Meta, or a Chief of Staff card, and did not change
owner-agent, MCP, approvals, or agent capture. Nothing pushed, merged, or deployed.

[AI: cursor] [DATE: 2026-10-01] [AREA: platform] [STATUS: done]
Wired the existing Twilio inbound SMS webhook on `codex/mvp-lead-intake` through
`record_lead_intake`. After signature verification and the provider-event claim,
each MessageSid writes one intake envelope and one workflow transition. A
duplicate delivery and a retry after the row is saved keep that single record;
the first payload wins, and the sender phone is not a thread key. The intake
write does not create a customer, lead, consent row, or approval. The existing
SMS path still resolves or creates a customer, applies STOP/START consent, and
stages `create_lead` for review when the classifier marks a lead. Verified on
the disposable stack: 5 lead-intake unit tests, 77 webhook unit tests, 5
lead-intake integration tests, and 14 Twilio inbound replay integration tests
passed; touched-file lint passed. No website-form handler exists in this tree,
so it was not built. Did not build Meta lead ads or a Chief of Staff card.
Nothing pushed, merged, or deployed.

[AI: cursor] [DATE: 2026-10-02] [AREA: platform] [STATUS: done]
Added website-form intake on `codex/mvp-lead-intake`. `POST /api/intake/website-form`
calls `record_lead_intake` once per caller-supplied submission id, with provider
`website_form`. This app has no website-form token or public form key — a quote
`public_token` identifies one quote, not a lead form — so the shop is the
signed-in owner's active shop. A missing shop, a body shop id that does not
match that session, or a submission id already stored for another shop does not
write. An unsigned body cannot name the tenant, and no public marketing site
was added. Submitted fields are stored as text. Phone and email are not a
thread key unless the caller sends one. The write does not create a customer,
lead, consent row, or approval. Disposable-stack result: 5 website-form
integration tests, 5 existing lead-intake integration tests, 14 Twilio inbound
replay integration tests, 9 lead-intake unit tests, 6 tenant-scoping unit tests,
and 77 webhook unit tests passed; touched-file lint and typecheck passed. Did
not build A2P, Twilio Trust Hub, Meta lead ads, or a Chief of Staff card, and
did not push, merge, or deploy.

[AI: cursor] [DATE: 2026-10-02] [AREA: platform] [STATUS: done]
Added Meta Lead Ads intake on `codex/mvp-lead-intake`. `GET` and `POST /api/intake/meta-lead-ads`
check `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with `META_APP_SECRET`) before any
parse or write, and fail closed when that secret is unset. The shop is a row in
`meta_lead_page_bindings` (`shop_id` plus a unique `page_id`). An unknown page, a page bound
to two shops, or a body shop id that disagrees with the binding does not write. Provider
`meta_lead_ads`, event id the Meta `leadgen_id`; the first payload wins. The envelope stores
`page_id`, `form_id`, `leadgen_id`, and `created_time` only, with no thread key. The write
does not create a customer, lead, consent row, or approval. The hub challenge is echoed only
when `META_WEBHOOK_VERIFY_TOKEN` matches, and is refused when that token is unset. Disposable
stack: 5 Meta integration tests, 5 existing lead-intake integration tests, 5 website-form
integration tests, 14 Twilio inbound replay tests, and 21 focused unit tests passed;
touched-file lint and typecheck passed. Migration `20261002075347` was applied in place on
`gradia-isolated-tests` (ledger 77). Did not call the Meta Graph API
(`meta_graph_lead_field_retrieval` remains), did not map in-body `field_data`, and did not
build an OAuth connect screen, a Settings tile, a Chief of Staff card, or A2P. Nothing
pushed, merged, or deployed.

[AI: codex] [DATE: 2026-10-02] [AREA: platform] [STATUS: done]
Added the next bounded Control Center adapter: current-authority admission for
all ten MCP data-reading tools/resources. Rechecks token/shop/current owner and
membership, then the activated policy; Off and unavailable authority deny before
business data or embedding access. Reuses existing policies/settings, no schema or
UI added. 1,093 unit tests passed (four intentional live skips), 243 integration
tests passed (zero skips), lint, offline Node 22 build and post-build typecheck
passed. PR #50's prior a02fc97 checks were both green before starting. New work
remains local. No production/provider activity or founder-file changes. Per-token
capability grants, read audit, in-flight revocation semantics and remaining MCP
proposal/transport policy coverage are explicitly not complete; see the October 2
section of docs/architecture/CONTROL_CENTER_IMPLEMENTATION.md.

[AI: codex] [DATE: 2026-10-02] [AREA: platform] [STATUS: done]
Added explicit per-token MCP read/proposal grants in the existing Settings card and
migration 76 (existing tokens default to no grants). Routed remaining booking,
SMS and email proposals through durable policy-controlled staging with customer/
destination validation, stable command IDs and token checks at staging and approval.
Removed provider-reaching booking preflight; approval retains authoritative checks.
Final Node 22 verification: 1,102 unit tests (four live skips), 254 integration tests
(zero skips), lint, offline build and post-build typecheck passed. Fresh exact
76-migration ledger, all 26 tenant relationships and refusal/rollback probes passed.
Used the separate disposable fresh stack after the usual stack's unrelated extra
migration caused migration-up refusal; preserved that stack and the local demo.
Existing fault fixture was installed before the passing full integration rerun.
Release requires explicit replacement of legacy unscoped tokens and live tool evals;
new grant-picker browser testing remains outstanding. See the implementation report.
No push, merge, deployment, production/provider activity or founder-file changes.

[AI: codex] [DATE: 2026-10-02] [AREA: platform] [STATUS: done]
Prepared the additional intake work for push. Preserved commits bdbdb5a, b998248,
8ca34ab and 6ce508a, merged the current policy/capability branch 2e634cf locally
without rewriting history, and retained both work-log histories. Merge commit
45d2609 adds the exact Vercel exclusion for codex/mvp-lead-intake while preserving
all other deployment settings. This is a feature-branch reconciliation, not a merge
into main or a production deployment.

Combined Node 22.23.2 verification passed: 1,118 unit tests (four intentional live
skips; 97 files), 272 database integration tests (zero skips; 27 files), lint,
offline production build and post-build typecheck. All 78 migrations initialized
from zero on the separate unlinked gradia-record-fresh stack with the existing
merge-failure fixture. Exact ledger, atomic-record rollback/ACL probe, all 26 tenant
relationship definitions and tenant/photo inconsistent-data refusal probes passed.
Commands: node scripts/isolated-check.mjs unit; integration --fresh; lint; build;
types; python3 scripts/verify-agent-record-migration.py --fresh. Tenant/photo probes
used their existing code with only the fixed disposable target/config names
substituted in memory. Credential-pattern scans covered every previously unpushed
commit; changed files passed runtime-artifact, machine-path and whitespace checks.
No dependencies installed, shared database modified or real provider contacted.

This is intake foundation, not pilot activation. Website-form intake requires a
signed-in shop owner; it is not yet a public lead form. Meta POST verifies HMAC;
GET validates only the subscription verify token. Meta stores notification IDs,
not contact fields; Graph retrieval, connect/binding UI and Chief of Staff intake
review remain unfinished. Intake workflows remain in identity_review; the existing
SMS handling still performs its separate customer/consent flow. Missing routing,
provider acceptance, live tool evaluation, existing-token replacement and production
release safeguards remain gates. Founder checkout and CONTEXT.md hash are unchanged.

[AI: codex] [DATE: 2026-10-02] [AREA: platform] [STATUS: done]
Added read-only unresolved intake visibility to Chief of Staff and a paginated
/intake workspace view, linked from the team page. Owners and explicitly CRM-read
managers can inspect submitted details; a session-only fixed-search-path RPC checks
live membership and shop ownership. Staff, revoked managers and cross-shop reads
are denied. No identity/consent inference, acknowledgement or business writes.
The dashboard does not claim all-clear when intake exists or cannot load. Meta
cards disclose missing contact retrieval. Final Node 22 checks: 1,128 unit tests
passed (four intentional live skips), 278 integration tests passed (zero skips),
lint, offline build and post-build types passed. Fresh 79-migration ledger, all 26
tenant relationship definitions and refusal/rollback probes passed. Static render
regressions passed; interactive browser/a11y acceptance remains outstanding.
Next is reviewed identity linking and atomic workflow advancement, not provider
activation. See docs/architecture/LEAD_INTAKE_REVIEW.md. Local commit only; no push,
merge, deployment, production/provider activity or protected founder-file change.


[AI: codex] [DATE: 2026-10-02] [AREA: platform] [STATUS: done]
Pushed the existing intake-review slice at 81d086f to codex/mvp-lead-intake. Built
owner-confirmed linking to an existing same-shop customer in the existing queue.
Database-enforced active-owner authorization, exact customer snapshot and workflow
revision checks, durable command dedupe and atomic audit/link updates prevent stale,
foreign or duplicate decisions. New evidence reopens review; duplicate intake does
not. Existing atomic customer merges preserve workflow links and immutable decision
history, with rollback coverage. No consent inference, delivery or qualification.
Migration 80 applied from zero to the unlinked disposable stack. Final Node 22:
1,134 units passed (four live skips), 287 integrations passed (zero skips), lint,
offline build and post-build types passed; exact 80-migration ledger, all 26 prior
tenant constraints and refusal/rollback probes passed. Full evidence history,
vehicle linking, qualification and interactive browser acceptance remain outstanding.
See docs/architecture/LEAD_INTAKE_REVIEW.md. New slice is local only; no merge,
deployment, shared database/provider activity or protected founder-file changes.


[AI: codex] [DATE: 2026-10-02] [AREA: platform] [STATUS: done]
Pushed verified customer-linking commit adcfdf9 on codex/mvp-lead-intake. Built the
next bounded slice: read-only, paginated intake evidence and decision history,
including late submissions and completed identity decisions. Session-only SQL
checks live owner/CRM-read manager authority and same-shop relationships. Revision-
anchored continuation rejects stale history; historical customer snapshots remain
separate from current records. Provider/internal evidence IDs are withheld. Reads
have no domain, consent or delivery effects. Migration 81 adds only the read RPC.
Final Node 22: 1,144 unit passes (four intentional live skips), 293 integration
passes (zero skips), lint, offline build and post-build types passed. Fresh exact
81-migration ledger, all 26 tenant relationships and refusal/rollback probes passed.
Interactive browser/a11y acceptance and completed-history search remain outstanding.
Vehicle linking and qualification remain next. See docs/architecture/LEAD_INTAKE_REVIEW.md.
New history slice is committed locally, not pushed; no merge, deployment, production,
provider activity or protected founder-file changes.


[AI: codex] [DATE: 2026-10-04] [AREA: platform] [STATUS: done]
Completed reviewed vehicle linking in the existing intake history. Owners explicitly
select an existing vehicle belonging to the confirmed same-shop customer. SQL checks
live authority, workflow revision, customer timestamp and exact vehicle snapshot;
link/revision/audit commit atomically with durable command dedupe. Customer changes
and new evidence invalidate the current link; edits require review; deletion retains
nullable workflow references and immutable history. A composite FK rejects foreign
customer references and direct reassignment of a linked vehicle. Existing customer
merges clear vehicle confirmation, preserving rollback and historical decisions.
Migration 82 applied from zero to the dedicated disposable stack. Node 22: 1,153
unit passes (four live skips), 305 integration passes (zero skips), lint, offline
build and post-build types passed. Exact ledger, both intake relationships, 26 prior
tenant constraints, RPC grants and refusal/rollback probes passed. No qualification,
consent change, communication or second settings screen. Browser/a11y acceptance,
completed-workflow discovery and reassignment recovery remain limited. See
LEAD_INTAKE_REVIEW.md for commands and restrictions. Local commit only; no push,
merge, deployment, shared Supabase/provider activity or protected founder changes.

[AI: codex] [DATE: 2026-10-05] [AREA: platform] [STATUS: done]
Built the first Whisper operational-inbox slice in the existing /conversations
route: shop/customer/channel history, personal unread acknowledgement, owner and
explicitly authorized manager handoff, in-app notifications, and owner SMS/email
drafts staged through existing Approvals. No new transport, message store, settings
screen or Agent engine. Pending/uncertain execution remains visible; handoff flags
do not pause queued delivery. Active membership, assigned staff visibility, current
recipient binding, stale revision checks, durable command dedupe and atomic audit
are database enforced. Direct RPC payloads reject caller classifications/proofs.
Customer merges preserve metadata conservatively, clear assignments and reset read
state while retaining restrictive consent/provenance and original audit bindings.

Migration 83 applied from zero to unlinked gradia-record-fresh. Final Node 22:
1,162 unit passes in 104 files (four existing intentional live skips); 322 integration
passes in 32 files (zero skips); lint, offline build and post-build typecheck passed.
The 17 new integration cases and nine units cover authority, direct RPC abuse,
concurrent commands, stale recipients, notifications, SMS/email staging, unknown
execution, merge collisions/failure and transactional rollback. Exact 83-version
ledger, four new composite relationships, direct-table denial and session-only
RPC grants passed catalog checks; original 26 tenant relationships, intake
relationships and tenant/photo refusal plus atomic-record rollback probes passed.
Whitespace and changed-file credential/runtime/machine-path scans passed.

Interactive browser checks used fictional local owner/manager sessions under an
outbound-denied preview: owner handoff persisted, one draft entered Approvals,
manager saw both notifications without reply/approval controls, and personal
acknowledgement cleared unread/notification state. Three inbound interactions
remained unchanged and no outbound interaction was created. Temporary preview and
session helper stopped. Prior intake browser checks also confirmed late-arrival
history, owner customer/vehicle confirmation, stale-vehicle denial and manager
read-only access; full responsive/accessibility acceptance remains outstanding.

This does not complete milestone 4. Independent email notification delivery,
provider-threaded email, trusted service-reply proof issuance, quiet hours/digest/
retry handling and actionable uncertain-delivery reconciliation remain gaps.
Manager email delivery is explicitly disabled pending provider choice and separate
activation approval. See docs/architecture/WHISPER_INBOX.md for exact boundaries
and commands. Only local commits in this task; no push, merge, deployment, shared
Supabase or real provider activity. Founder main remains at 20e153a and CONTEXT.md
retains its approved hash. Additional concurrent UI edits were observed in the
original checkout; none were made, reset, copied or changed by this task.


[AI: codex] [DATE: 2026-10-05] [AREA: platform] [STATUS: done]
Added exact-context Whisper service-reply review using existing Approvals and the
existing durable send executor. The immutable staging command anchors the precise
owned inbound interaction, channel and canonical recipient; an explicit owner
review signs that action and inbound content/time fingerprint with the outbound
message. Later messages cannot substitute context; changed or unavailable evidence
fails closed. Marketing defaults and STOP/DNC/suppression/policy checks remain.
No new settings screen, provider adapter or automatic purpose classification.

Consumed proof claims now hold inbox work even after pending-status rollback or
operator completion. Approvals replaces send/edit controls with a read-only delivery
review and manual reconciliation guidance. Purpose/edit actions refuse spent or
unverifiable claims. This does not record reconciliation resolution or query provider
activity: uncertain delivery stays held, and no automatic replacement is sent.

Migration 84 initialized from zero on the dedicated unlinked disposable database.
The initial PL/pgSQL CASE comparison needed parentheses; the corrected migration
applied successfully. An added test incorrectly tried to deactivate an owner; the
existing constraint rejected it. The test now verifies that protection without
changing the constraint. A subsequent concurrent-execution assertion failed during
a slow overlapping local preview run; final isolated rerun results follow below.

Local browser acceptance used a fictional shop and outbound-denied runtime: staged
one SMS draft, displayed its exact inbound evidence, reviewed purpose without
sending, then simulated a durable claim directly in the disposable fixture. The
approval page showed the read-only uncertain-delivery panel with no send/edit
controls. Three inbound interactions remained and zero outbound interactions were
created. Task preview/session helper stopped. SMS and email automated coverage
includes mismatched/expired/forged proofs, changed context/destination, lookup/claim
failure, consent overrides, concurrent execution, retries and persistent holds.

True provider-threaded email, independently delivered manager notifications,
quiet-hours/digest/retry workers, persisted reconciliation decisions and full
responsive/accessibility acceptance remain milestone gates. Cursor's separate UI
polish worktree was not edited. No push, merge, deployment, shared database or real
provider activity. Founder main remains at 20e153a and the approved CONTEXT.md hash
is unchanged; concurrent original-checkout UI edits remain untouched by this task.

Final Node 22.23.2 verification: 1,169 unit passes in 105 files with four existing
intentional live skips; 338 integration passes in 33 files, zero skips (47.53s).
All 16 exact-context integration cases passed without changing timeouts or skipping
coverage. The overlapping-run assertion failure could not be reproduced after
stopping the preview; its precise underlying error was not retained, so it is not
claimed as a proven timeout diagnosis. Failure diagnostics now include executor
results. Full lint, offline production build and post-build typecheck passed.
Exact 84-version ledger, RPC/table grants, four Whisper and two intake relationships,
all 26 original tenant definitions, tenant/photo refusal probes and atomic record
rollback passed. No inconsistent data was repaired. Changed-file credential,
runtime-artifact, machine-path and whitespace scans passed.

Commands: Node 22 `node scripts/isolated-check.mjs unit`, `integration --fresh`,
`lint`, `build`, then `types`; `python3 scripts/verify-whisper-migration.py`,
`python3 scripts/verify-intake-vehicle-migration.py --fresh`,
`python3 scripts/verify-agent-record-migration.py --fresh`; original tenant/photo
verifiers redirected in memory only to unlinked gradia-record-fresh; `git diff
--cached --check`. Fresh initialization used `supabase --workdir
.local-tools/record-fresh db reset --local --no-seed` and the three disposable
failure fixtures. Build warnings about existing Sentry configuration/source maps
remain; OS egress denial and absent provider credentials prevent external delivery.

Implementation commit: `4a95652` (11 implementation/test/migration files); this
verification update changes two documentation files, for 13 files in the slice.


[AI: codex] [DATE: 2026-10-06] [AREA: platform] [STATUS: done]
Added persisted owner delivery reconciliation to the existing approval record, the
next bounded Whisper milestone-4 slice. Owners record delivered, not-delivered or
still-uncertain assessments with evidence notes. These are human reports, not
provider-verified receipts. Paginated append-only history preserves each decision,
actor/name snapshot, timestamp and reviewed execution state. No new settings screen,
Agent memory publication, provider lookup or delivery worker.

The session-only SQL command checks live owner authority, tenant-bound consumed
proof, expected revision and provider-completion timestamp. Exact retries dedupe;
competing/stale decisions and changed command reuse fail closed. Anonymous, manager,
staff, revoked-member and sessionless service callers are denied. All direct table
privileges are revoked, including service role. Recording any outcome changes only
the review history: it cannot release a proof, edit/retry the message, clear the
conversation hold, grant consent or authorize a replacement. Historical reviews and
spent authority survive pending-action deletion. No existing deletion behavior changed.

Migration 85 initialized from zero on unlinked gradia-record-fresh. All 85 ledger
versions, new RPC grants/RLS/composite proof relationship, existing four Whisper/two
intake relationships, original 26 tenant definitions and tenant/photo refusal plus
atomic-record rollback probes passed. Node 22: 1,176 unit passes in 106 files with
four existing intentional live skips; 347 integration passes in 34 files, zero
skips. Seven new unit and nine new integration cases cover validation, no retry,
history escaping/pagination, tenant/role/direct-access denial, independent-session
command dedupe, concurrent/stale decisions, late provider-completion changes and
retained history. Lint initially caught JSX inside a try/catch; the database catch
was narrowed, and full lint, offline build and post-build types passed without
weakening the rule.

Browser acceptance used a fictional owner/shop and consumed-action fixture on an
outbound-denied local runtime. One still-uncertain assessment appeared in attributed
history; pending state and consumed proof remained unchanged. Three inbound
interactions remained; no outbound interaction was created. Temporary preview and
session helper stopped. Final unit and typecheck were repeated after browser work.
Credential/runtime/machine-path and whitespace scans passed for the changed files.
Commands remain the Node 22 isolated-check unit, integration --fresh, lint, build,
then types commands and disposable catalog/refusal commands documented above.

Still outstanding: provider-evidence lookup, separately authorized replacement
handling, delegated manager reconciliation, provider-threaded email, independent
manager notification delivery/digest/quiet-hours/retry workflow, and full responsive
and accessibility acceptance. Human review does not clear the delivery hold. No
push, merge, deployment, shared Supabase or real provider activity. Founder main and
CONTEXT.md are protected; concurrent founder-checkout edits were not touched. The
separate Cursor UI-polish worktree was not changed by this task.

Implementation commit: `0847317` (nine implementation/test/migration files), plus
two documentation files in the verification commit: 11 files for this slice.


[AI: cursor] [DATE: 2026-10-05] [AREA: platform] [STATUS: done]
Polished the existing Whisper list, thread, loading state, and controls on
`codex/cursor-whisper-ui-polish` for phone, tablet, and desktop reading, keyboard
focus, labels, and error or status text. Permissions, command IDs, revisions, and
approval staging were left in place. Node 22 isolated unit result: 1,169 passed
and 4 skipped; lint, offline build, and post-build types passed. A fictional
static fixture was checked at 320, 390, 768, and 1280. Authenticated browser
sessions were not run. See docs/qa/WHISPER_UI_ACCEPTANCE.md. Local commit only;
no push, merge, deployment, shared database, or provider activity.


[AI: codex] [DATE: 2026-10-07] [AREA: platform] [STATUS: done]
Consolidated committed policy, intake/vehicle, Whisper, threaded email, disabled
manager notification and Cursor polish work on codex/mvp-consolidation-2026-10-07
(PR #51), with current documentation and historical PR branches. Resolved doc
conflicts without restoring the superseded voice-first scope. Updated email reply
wording to reflect trusted-thread requirements. Added docs/HANDOFF_CURRENT.md for
separate Cursor UI and Claude Code backend lanes. User explicitly authorized
push/merge. Git automatic deployment is disabled in vercel.json; this entry does
not claim deployment or pilot acceptance. Original founder and backend dirty trees
are untouched; snapshot branches preserve both for UI follow-up. Billing PR #38
remains separate because its free trial/tier assumptions need reconciliation.

Node 22 isolated verification: 1,232 unit passes with four existing live skips,
362 integration passes with zero skips, lint, offline webpack production build and
post-build typecheck passed. All 87 migrations initialized from zero on the unlinked
gradia-record-fresh disposable stack with four test-only fixtures. Whisper/intake
catalog and atomic-record rollback probes passed. The final copy-only correction
passed all 11 Whisper UI tests. Credential-pattern scans of new commit diffs passed.
GitHub required checks must pass before merge; no shared database, real provider,
production write guard or live channel was changed. Historical source ledgers retain
their original dates; the new handoff identifies the assembled baseline.


[AI: codex] [DATE: 2026-10-08] [AREA: platform] [STATUS: done]
Built the public website intake backend on codex/public-form-intake, independently
of Cursor's layouts and Claude Code's delegated reconciliation. Owner-session form
configuration binds an immutable public form UUID to one shop and exact HTTPS origin.
The public JSON route bounds streamed bodies, rejects caller tenancy/thread/consent,
and returns only generic acceptance. Database submission rechecks enabled binding,
serializes owner changes and shop-wide rolling quotas, dedupes exact retries and
refuses changed content. Inquiry evidence enters existing identity review; no CRM
identity, consent, outbound action or provider effect is inferred. No setup UI was
added; its contract and remaining activation/browser/anti-bot gates are documented
in docs/architecture/PUBLIC_FORM_INTAKE.md. All original worktrees are untouched.

Node 22: 1,246 unit passes (four existing intentional live skips), 369 integration
passes (zero skips), lint, offline production build and post-build typecheck passed.
All 88 migrations initialized on the new unlinked gradia-public-form-tests stack at
57331; this deliberately avoids the other agents' disposable stacks. Form catalog,
RPC ACL/fixed-search-path, three new relationships and injected intake rollback
probes passed. The existing 26 tenant definitions, inconsistent tenant/photo refusal
and team audit rollback probes also passed on that dedicated stack. Network guards
permit only its exact loopback origin and sentinel when explicitly selected with
--forms. Service-role importer inventory records the new database-bound public route.

Initial verification caught a missing local test-port allowlist, the required
service-importer inventory entry, a test-only TypeScript inference issue and a fixture
that incorrectly tried to deactivate an owner (forbidden by an existing invariant).
Fixed the harness/type issue, reviewed/registered the importer, and tested manager
revocation plus form disablement without relaxing owner protection. No production
migration, deployment, provider activation, real visitor or live model call occurred.


[AI: claude-code] [DATE: 2026-10-08] [AREA: platform] [STATUS: done]
Added the first delegated manager operation on `codex/claude-backend-next`: an owner
can grant a manager `delivery.reconcile` (valid only with `crm.read`) to record
delivery assessments on held sends. Migration 88 adds the constrained grant, a
reviewer-role column, a private live-authority helper, delegated authority in the two
existing reconciliation RPCs and a session-only `list_delivery_holds` read. Added
`/team/delivery-reviews` as a minimal surface reusing the existing history and form.
Shared contract changes Cursor should know: `TEAM_CAPABILITIES` has a fifth entry (it
appears in the team grant checkboxes), `DeliveryReconciliationHistory` takes an
optional `pageHref`, history items carry `actor_role`, and outcome labels are now
role-neutral.

Left alone: `claim_control_action` and all approval, edit, reject and reply staging
remain owner-only. Reviews still release no proof, clear no hold and authorize no
resend. No notification, provider or transport code changed.

Node 22.23.2 isolated runner on unlinked `gradia-record-fresh`: 1,235 unit passes
with four existing live skips; 369 integration passes, zero skips; lint, offline
build and post-build types passed; 88 migrations from zero with exact ledger; all
existing catalog, relationship and refusal probes passed. The new page was not run
in an authenticated browser. Details and limits are in
`docs/architecture/WHISPER_INBOX.md`. Committed as `23f2932` and pushed for review
as a pull request at the founder's request. No merge, deployment, shared database
or provider activity. This worktree's
dependencies were installed with `npm ci`, and the disposable stack was reset.


[AI: codex] [DATE: 2026-10-08] [AREA: platform] [STATUS: done]
Reviewed Claude Code's delegated delivery review PR #54 and merged it after both
required checks passed (one database-startup failure passed on retry). Integrated
that main into public form PR #55; the only source conflict was the append-only work
log, and both histories were retained. Combined Node 22 verification: 1,249 unit
passes (four existing live skips), 376 integration passes (zero skips), lint,
offline build and post-build types passed. All 89 migrations initialized from zero
on the dedicated form stack. Public form and updated Whisper permission/relationship
probes passed together. Updated the current handoff with the public form backend
and remaining setup UI. No Cursor/Claude checkout, shared database or production
configuration was modified; Git deployments remain disabled.


[AI: claude-code] [DATE: 2026-10-08] [AREA: platform] [STATUS: done]
Added delegated manager approval of queued texts and emails on
`codex/claude-delegated-message-approval`, stacked on PR #54. The founder chose
messages only for this slice. Migration 90 adds the `approvals.messages` grant (valid
only with `crm.read`), moves the claim body into a private `control_claim`, adds a
session-only `claim_delegated_message` bound to the reviewed payload hash, records
`actor_role` on every execution decision, and adds a session-only
`list_delegated_message_approvals` read. `executeApproval` gained a delegated option
that claims on the manager's session and then runs the unchanged send executors with
shop-scoped service access. Added `/team/approvals` and `approveDelegatedMessage`.
Shared contract changes Cursor should know: `TEAM_CAPABILITIES` has a sixth entry,
and the team grant help text now describes message approval truthfully.

Left alone: the owner claim path and its grants, send policy, consent, proof and
purpose review, and every non-message action type. Managers cannot edit, reject or
stage. `eval/tenant-scoping.test.ts` gained one reviewed service-client importer
with its justification; no locking test was weakened.

Node 22.23.2 isolated runner on unlinked `gradia-record-fresh`: 1,248 unit passes
with four existing live skips; 390 integration passes, zero skips; lint, offline
build and post-build types passed; migrations from zero with exact ledger; new
and existing catalog, rollback and refusal probes passed (final counts after the
main merge are in the Control Center ledger). Transports were mocked;
the page was not run in an authenticated browser. Found and left for a separate
task: no migration adds `create_quote` to `pending_action_type`. Details and limits
are in `docs/architecture/CONTROL_CENTER_IMPLEMENTATION.md`. Pushed for review as a
pull request at the founder's request; no merge, deployment, shared database or
provider activity.


[AI: claude-code] [DATE: 2026-10-08] [AREA: platform] [STATUS: done]
Added delegated manager rejection of queued texts and emails on
`codex/claude-delegated-message-rejection`, stacked on PR #56. The existing
`approvals.messages` grant now covers declining as well as approving. One migration
adds a session-only `reject_delegated_message` bound to the reviewed payload hash;
it audits the reviewer, sends nothing, consumes no authority and refuses messages
whose sending was already claimed. Added `rejectDelegatedMessage` and a reject
button beside approve on `/team/approvals`; the grant label and help text now say
"approve or reject".

Left alone: the owner reject and undo paths, the executor, send policy and every
non-message action type. No service client is used for rejection.

Node 22.23.2 isolated runner on unlinked `gradia-record-fresh`: 1,271 unit passes
with four existing live skips; 402 integration passes, zero skips; lint, offline
build and post-build types passed; 91 migrations from zero with exact ledger; all
catalog, rollback and refusal probes passed. Not run in an authenticated browser.
Details are in `docs/architecture/CONTROL_CENTER_IMPLEMENTATION.md`. Pushed as a
pull request; no merge, deployment, shared database or provider activity. The
`create_quote` enum fix is separate, in PR #57.


[AI: claude-code] [DATE: 2026-10-08] [AREA: platform] [STATUS: done]
Fixed a schema gap on `fix/create-quote-action-type`: no migration added
`create_quote` to `pending_action_type`, so the voice receptionist's draft-quote
proposals failed at staging on any database built from the repository, while the
executor and policy adapter already handled the type. Added
`20261008170000_create_quote_action_type.sql` (one idempotent `ADD VALUE IF NOT
EXISTS`) and three integration cases: staging as the voice tool does, owner approval
producing a menu-priced draft that is never sent, and no automatic claim even under
a policy that grants quote autonomy. No application code changed.

Whether production already carries the value by hand was not checked; the
migration is safe either way. Node 22.23.2 isolated runner on unlinked
`gradia-record-fresh`: 1,249 unit passes with four existing live skips; 379
integration passes, zero skips; lint, offline build and post-build types passed; 90
migrations from zero with exact ledger. Its timestamp follows PR #56's migration, so
merge #56 first to keep ledger order. Pushed as a pull request; no merge,
deployment, shared database or provider activity.

[AI: cursor] [DATE: 2026-10-08] [AREA: platform] [STATUS: done]
Reconciled the saved app-shell and two-pane inbox from
`codex/wip-inbox-layout-2026-10-07` onto `codex/cursor-ui-next` without
bulk-copying that snapshot. Conversations now use the shared shell in a
flush layout: at the large breakpoint the list stays beside the open
thread, and on a narrow screen the list hides while a thread is open.
Ask Gradia sits in the center of the top bar from that breakpoint up so
it does not share a cluster with help. The list query lives in
`src/app/conversations/load-inbox.ts`. Message history still uses `page`;
the list window uses `list`, so older messages do not page the list.
Deliberately not copied: the WIP nav regroup and Inbox rename (the
documented order stays Home, Approvals, Activity, Conversations), the
dense list with color-only unread and local times, client-side channel
filters, the WIP control rewrite, and its older email wording. Permissions,
exact reply context, durable command IDs, uncertain-delivery holds, and
the mailbox-thread hold sentence stay on the current controls. A skip
link rule was added because utility order was keeping the link off-screen
when focused. Node v24.15.0 vitest: `eval/whisper-inbox-ui.test.ts`, 13
passed. Browser acceptance used a disposable local dev server and fictional
fixtures, not a signed-in shop: desktop 1920, phone 390 and 320; list,
thread, hold, email, staff, failed load, empty page, and unavailable
thread. A reply was typed and not submitted. The embedded browser did not
move focus on Tab; click focus and the Back link navigation did work.
Missing Supabase env blocked a real owner session on `/conversations`.
No shared action contract changed. `vercel.json` deployment stays disabled.
Nothing committed, pushed, or deployed.

[AI: codex] [DATE: 2026-10-08] [AREA: platform] [STATUS: review]
Preserved Cursor's uncommitted inbox-shell reconciliation in the separate
`worktrees/oct8-integration` checkout. The Cursor and stale platform checkouts
remain unchanged. Reviewed the list/thread pagination, permission boundaries,
delivery-hold copy and unchanged reply controls. Fixed two React createElement
test calls with a required children default and positional rendered children;
the initial typecheck caught missing props despite the unit tests passing. CI
then caught a lint conflict in the first fix; targeted tests, lint and types
passed again after correcting it. On main including PR #56: 1,264 unit
passes (four existing skips), 13 targeted inbox tests, full lint, offline Node 22
build and typecheck passed. Keep this UI PR draft pending signed-in owner/manager/
staff browser acceptance and real keyboard focus/skip-link testing; Cursor's
fixture-only responsive checks do not cover the usage/setup pills.

Read-only service inspection: both Supabase projects report INACTIVE. Vercel's
platform overview shows a Ready production deployment dated September 24. Project
settings offer Pause Project, confirming it is not paused. The public URL returns
HTTP 403 and automatic Git deployments remain disabled in
vercel.json. The CLI API returned 403; deployment evidence came from the signed-in
Vercel dashboard. No service was resumed, production migration run, provider
activated or deployment created. Database ledger and write-guard inspection must
precede a separately planned production release.


[AI: codex] [DATE: 2026-10-08] [AREA: platform] [STATUS: done]
Reviewed and merged Claude Code PRs #56, #58 and #57 in that order, waiting for
both protected checks at each merge. Retargeted #58 to main and updated both
remaining branches to the latest main before CI. Preserved both sides of the
append-only work-log conflicts. Main now contains 92 migrations and the quote
enum fix together with manager message approval/rejection. No shared database
migrations or deployments occurred. Updated draft UI PR #59 to this main; its
authenticated browser and keyboard acceptance remain outstanding.

[AI: cursor] [DATE: 2026-10-10] [AREA: platform] [STATUS: done]
Closed draft PR #59's signed-in owner/manager/staff/revoked keyboard gap on
`codex/cursor-component-polish` using the existing disposable preview
(launcher 3128, app 3127). Did not start a second Next server and did not
touch Codex 3109/3110. Presentation-only: shell skip link, `:focus-visible`
on skip links, labelled handoff selects, focusable list/thread headings,
`RouteFocus` after in-app navigation, and a scrollable thread column so
Refresh is not clipped. Extended `eval/whisper-inbox-ui.test.ts`. Wrote
`docs/design/ROUTE_INVENTORY_2026-10-09.md` (every `src/app/` route still
`pending` for the later component slice) and a 2026-10-09 section in
`docs/qa/WHISPER_UI_ACCEPTANCE.md`. Screenshots under
`docs/qa/screenshots/2026-10-09/`. No server actions, RPCs, migrations, or
query semantics. No push or new PR. Remaining: live Tab paint in a focused
OS window, Jordan email thread read still unavailable, sidebar hydration
warning, team chrome without the shell skip link, contrast/200% zoom, and
the token/component pass.

[AI: cursor] [DATE: 2026-10-10] [AREA: platform] [STATUS: review]
Finished the first visual slice on `codex/cursor-component-polish` without
starting over. Semantic tokens in `globals.css` now match the founder
charcoal / silver / violet table. Shared wrappers added: ErrorState,
ListToolbar, Pagination, FormField, DetailSection. Reused SectionHeader
(action slot), EmptyState, StatusPill, Skeleton, AppShell, inbox frame,
and existing Base UI / shadcn buttons. No community installer. Home now
states channel readiness with StatusPills and drops “agents watching”;
KPI sparklines stay off. Conversations keep #59 panes, reply context,
command IDs, holds, and disabled submissions — restyle only. Customers
is presentation: labelled shop search, quiet card edges, DetailSection
on the record. Disposable preview reused launcher 3128 / app 3127; Codex
3109/3110 left alone. Owner demo: Home, Conversations list + Alex SMS
thread (typed a reply, did not queue), Customers list + Alex detail.
No page overflow at 320/390/768/1440/1920. After shots in
`docs/qa/screenshots/2026-10-09/`. Touched tests: 27 passed
(`design-tokens-2026-10-09`, `whisper-inbox-ui`, `perf-001`). Full lint
passed. No server actions, RPCs, migrations, or query changes.
`vercel.json` deployment stays disabled. Remaining: later inventory PRs,
SkipLink hydration warning, Jordan email thread read, live Tab paint in
a focused OS window, 200% zoom / measured contrast, team chrome without
the shell skip link.

[AI: cursor] [DATE: 2026-10-10] [AREA: platform] [STATUS: review]
Closed the first-slice leftovers on `codex/cursor-ui-a11y` (stacked on
#63). NavRow dropped the Framer Motion rail morph that mismatched
server/client markup. Team pages share the shell skip link via TeamChrome.
Skip link becomes visible on `element.focus()`. Command bar restores
focus to the opener. Measured contrast is in
`docs/qa/CONTRAST_2026-10-10.md`; 200% (960 CSS px) Home and Conversations
had no page overflow. Jordan email thread read stays a fixture/backend
block. Reused 3128/3127; did not touch 3109/3110. No server actions,
RPCs, migrations, or query changes.

[AI: cursor] [DATE: 2026-10-10] [AREA: platform] [STATUS: review]
Approvals and Activity presentation on `codex/cursor-ui-approvals`.
Owner queue keeps Send / Tweak / Drop at equal weight and the same
actions. Delegated `/team/approvals` uses ReviewCard with approve-and-send
as the one filled primary and reject as outline. Activity chips say they
filter the loaded page only. No server actions, RPCs, or query changes.

[AI: cursor] [DATE: 2026-10-10] [AREA: platform] [STATUS: review]
Team and Settings presentation on `codex/cursor-ui-settings`. Team workspace
selector, member/grant forms, assigned list, and delivery-review evidence use
the shared tokens and wrappers. Settings, Control Center, and receptionist
use SectionHeader / StatusPill / skip; billing is layout-only with the same
$20 / +$29 copy. Owner + manager spot-check on 3128/3127. Touched tests 44
passed. No server actions, RPCs, migrations, or query changes. vercel.json
deployment stays disabled. Codex 3109/3110 left alone.

[AI: cursor] [DATE: 2026-10-12] [AREA: platform] [STATUS: review]
Intake review and login/onboarding presentation on `codex/cursor-ui-settings`
(this worktree; PR branch `codex/cursor-ui-intake`). Restyled existing
`/intake` and `/intake/[workflowId]` with TeamChrome, ReviewCard, StatusPill,
ListToolbar, Pagination, FormField, EmptyState, ErrorState, and loading/error
siblings. Wired only `linkIntakeIdentity` and `linkIntakeVehicle`. Owner
customer search is the existing `search_intake_customers` RPC and is labelled
as linking help, not a queue filter. Staff and revoked see unavailable.
Login got labelled FormField, field errors, and 44px targets; onboarding got
an accessible stepper, field errors, and 44px actions. Auth, redirect,
provisioning, billing, and `$20` / `+$29` copy are unchanged.

No qualification library exists in this checkout (Claude owns that backend).
No reject/defer/dismiss intake actions exist — did not invent them. Did not
resolve identity in the UI, auto-create customers, record consent, start
nurture, send messages, or call public-form submit. Ask: this fixture shows
one unidentified Whisper interaction but zero `list_lead_intake_review` rows;
if qualification is persisted on another branch, it still needs a contract
before a review screen can call it.

Reused launcher 3128 / app 3127. Did not touch Codex 3109/3110. Owner empty
queue, Home compact intake, onboarding hours step, staff/revoked unavailable.
Viewports 320/390/768/1440/1920: no page overflow. Signed-in `/login`
redirected to `/dashboard` (unchanged). Touched tests 49 passed; lint on
touched files passed. Screenshots in `docs/qa/screenshots/2026-10-12/`.
`vercel.json` deployment stays disabled. SkipLink hydration warning remains.
[AI: codex] [DATE: 2026-10-09] [AREA: platform] [STATUS: done]
Prepared the founder-requested UI/component handoff for Cursor, with a charcoal,
silver and violet semantic palette, source links to 21st.dev/shadcn/Base UI/Origin
UI, route inventory requirements and staged browser acceptance. These are fit-based
references, not a claimed global ratings ranking. Created the separate
cursor-component-polish worktree from PR #59, and claude-qualification from main;
the latter has a bounded durable-qualification backend brief. Original agent
checkouts and the running local preview remain untouched. Briefs are in docs/handoffs.
They are ready for the founder to pass to those external agents; no external agent
was started or messaged by this change.

Completed the independent channel-evidence fix in whisper-summary.ts: recorded
inbound counts now produce a neutral fixed-vocabulary activity fact instead of
inventing a stated customer preference. Ties retain all channels, invalid counts
and unknown labels are omitted, and the model prompt explicitly forbids converting
history into preference or contact permission. Deterministic do-not-contact output
is preserved. Nine focused tests and 1,275 full unit tests pass (four intentional
live skips), along with targeted lint and TypeScript. No provider call, schema,
permission, deployment or shared-database change. Live-model fidelity remains an
evaluation requirement; prompt wording is not a deterministic output guarantee.


[AI: claude-code] [DATE: 2026-10-09] [AREA: platform] [STATUS: done]
Built durable lead qualification persistence on `codex/claude-qualification`, per
`docs/handoffs/CLAUDE_QUALIFICATION_2026-10-09.md`. Inspected first: no existing
structure held structured, reviewed qualification (`lead_workflows` carries identity
only; `leads` carries a stage and free text). Migration 93,
`20261009100000_lead_qualification.sql`, adds one record per intake workflow and an
append-only audit, reachable only through four session-only RPCs (read, list,
history, update). The record stores requested service, reported vehicle condition,
timing, location, constraints and open questions with explicit unknown/reported/
confirmed status and per-field provenance. It stores no customer or vehicle of its
own: saves are bound to the workflow's reviewed links and evidence, and reads report
`needs_review` when any of those change. Added the owner-granted `leads.qualify`
capability (off by default, valid only with `crm.read`); reading reuses `crm.read`.
Added `src/lib/lead-qualification.ts`, read helpers, the `updateLeadQualification`
action, a catalog probe and the UI contract in
`docs/architecture/LEAD_QUALIFICATION.md`.

Left alone: intake functions, workflow states and transition reasons, the customer
merge, the executor, policy, globals.css, shared UI components, whisper-summary.ts
and Codex's preview. No UI, no model or provider call, no nurture or scheduling.
Shared contract change Cursor should know: `TEAM_CAPABILITIES` has a seventh entry,
so the team grant checkboxes show it.

Node 22.23.2, isolated runner, unlinked `gradia-record-fresh` only; the public-form
stack at 57331 was not touched. 1,302 unit passes with four existing live skips
(112 files; 31 new); 424 integration passes, zero skips (39 files; 19 new); lint,
offline production build and post-build typecheck passed. All 93 migrations applied
from zero with exact ledger. The new probe and the Whisper, delegated-approval,
intake-vehicle, agent-record, team, tenant (26 relationships), photo,
control-policy and control-execution probes passed. New integration coverage: two-
shop isolation and foreign customer/vehicle/service references; owner, delegated
manager, read-only manager, assigned staff, revoked, foreign, anonymous and service
callers; 39 malformed documents each refused with its path; unknown versus reviewed
completeness; evidence reopen, vehicle edit, merge and customer deletion; concurrent
edits, exact replay and changed-command refusal; injected audit failure rolling back
first save and later edit; and zero change to customers, vehicles, leads, quotes,
appointments, pending actions, interactions, consent, intake or usage tables. One
test-only type error was fixed after the first post-build typecheck; no assertion
changed.

After merging `main` (PR #60, no migrations) the full gate was rerun: 1,306 unit
passes, lint, offline build and post-build types passed. The full integration suite
then passed once (424 of 424) and failed in four further runs with one to three
failures each, in different files every time (booking, conflict, intake, quote,
team). Every failing run logged local gateway 502s ("invalid response from the
upstream server"; Kong reported connection resets from the API container), and each
affected file, and the new qualification file, passed when run on its own. The
Docker VM was at about 6.5 of 7.75 GiB across 64 containers, with another stack's
analytics container being OOM-killed in a loop. This is recorded as an unresolved
local-environment instability, not as a clean repeated pass; GitHub's `integration`
check is the clean-environment run for this PR. Only this stack's own API container
was restarted; no other stack was stopped or reset. Not applied to any shared database; no deployment setting changed. This is
persistence, not a working nurture-to-book loop.


[AI: codex] [DATE: 2026-10-09] [AREA: platform] [STATUS: done]
Completed two bounded public-intake tasks, isolated from Cursor's component pass
and Claude's qualification backend. First, the anonymous form body reader now has
a ten-second total deadline and abort handling, returning a generic CORS-compatible
408 before any submission RPC. Oversize and stalled streams no longer wait for an
uncooperative cancellation hook. Second, added an immutable browser inquiry helper
that snapshots validated content with one UUID, shares concurrent attempts, keeps
manual retry bytes identical, caches confirmed acceptance and labels unconfirmed
outcomes honestly. It omits credentials, refuses redirects, has a twenty-second
whole-attempt deadline and never retries automatically. The UI integration contract
and reload/uncertainty limits are documented in PUBLIC_FORM_INTAKE.md.

Node 22 verification: 1,295 unit passes (four existing live skips), full lint,
offline build and post-build typecheck; seven public-form integration passes on
the unlinked local form stack, using test-owned records without resetting it.
No migrations, production configuration, live provider calls or UI changes.
The local preview and other agent worktrees remain unchanged. This does not replace
public-origin browser/anti-bot acceptance or implement the pending form setup UI.
Also merged PR #60 after both required GitHub checks passed.

[AI: codex] [DATE: 2026-10-09] [AREA: platform] [STATUS: done]
PR #61's remote checks exposed a prefer-const lint failure for the body deadline
timer despite the prior local lint result. Changed the single-assignment timer to
const; targeted lint and the 34 public-form unit tests pass. Pushed the correction
for fresh CI. No runtime contract or other agent checkout changed.


[AI: claude-code] [DATE: 2026-10-10] [AREA: platform] [STATUS: done]
Fixed the activity feed reporting unconfirmed work as done, on
`fix/unresolved-delivery-visibility`. Reproduced on the Cursor preview fixture
(read-only): a `send_sms` action with status approved, no result and no claim was
shown on Home as "Texted a customer — Handled". `src/lib/data/activity.ts` now
derives each action's outcome from `result_id` and the consumed sending claim, with
a new `unresolved` outcome titled "… — delivery not confirmed" that links to the
action's approval record. A failed claim lookup leaves messages unresolved. The
Approvals "completed agent actions" list applies the same rule. `activity-feed.tsx`
gained the "Not confirmed" pill and no longer falls back to "Handled" for an
outcome it does not recognise; `strings.ts` gained two labels.

Investigated the Jordan email thread that rendered "unavailable". The read is
correct for owner and manager and renders on every repeat load. The preview gateway
logged one `502` on that read during the acceptance session; the page presents any
failed read as an access problem. No code change for this: the thread page is being
rewritten in the open UI PR. Finding and suggested wording are in
`docs/architecture/WHISPER_INBOX.md`.

Shared contract changes Cursor should know: `ActivityOutcome` has a fourth value,
`unresolved`; `STRINGS.pages.activity` gained `outcome.unresolved` and
`reviewResult`; `activity-feed.tsx` changed in the pill and link label only.

Node 22.23.2 isolated runner: 1,348 unit passes with four existing live skips
(22 new); lint, offline production build and post-build typecheck passed. No
migration, RPC or executor change, so the database integration suite was not rerun.
Not viewed in a browser. The preview database was only read, inside read-only
transactions and through its own sign-in helper; nothing was written or reset.
[AI: codex] [DATE: 2026-10-10] [AREA: platform] [STATUS: done]
Integrated PR #59 with main 3487600 in a separate detached worktree. Only the
append-only work log conflicted; both sides were retained. Reconciled head edc3259
passed 1,328 unit tests (four intentional live skips), lint, offline Node 22 build,
post-build typecheck and both required GitHub checks. Merged #59 as fd46f24.
Integrated Cursor PR #63 with that baseline in another separate worktree; only
the append-only log conflicted. Its combined application tree passed 1,331 unit
tests (four intentional live skips), full lint, offline production build and
post-build typecheck. The final main merge had no file changes. Retargeting #63
to main for required CI before merge. No original agent checkout was modified.

Local Cursor owner preview loads the styled Home and inbox. Its recorded
owner/manager/staff/revoked and responsive checks remain supporting evidence;
live keyboard-focus paint, 200% zoom/contrast and the reported hydration warning
remain acceptance follow-ups, not claimed passes. Email fixture thread read and
Activity labeling an unconfirmed execution as handled are existing data-path
issues outside these presentation diffs; they remain open backend follow-ups.
No full pilot acceptance, shared migration, deployment or provider activation.
Git deployments remain disabled.

[AI: claude-code] [DATE: 2026-10-12] [AREA: platform] [STATUS: done]
Added a read-only "next qualification question" suggestion on
`auto/qualification-next-question` (from main 1cacb18), in the
`claude-qualification` worktree. `proposeNextQualificationQuestion` in
`src/lib/lead-qualification.ts` picks the first missing item in a fixed order
(service, vehicle link, timing, condition, location, constraints, then the
reviewer's own open question) and returns fixed wording with the record revision it
was derived from; `loadNextQualificationQuestion` in
`src/lib/data/lead-qualification.ts` derives it from one `read_lead_qualification`
call. A record in identity review or no longer current yields no suggestion. Nothing
is stored, staged as an approval or sent; no model, provider, migration, RPC,
capability or screen. Contract: "Next question suggestion" in
`docs/architecture/LEAD_QUALIFICATION.md`.

Isolated runner on Node 24.15.0 (not the usual Node 22): 1,367 unit passes with four
existing live skips (10 new), lint and typecheck passed. Build and the database
integration suite were not run: no migration, RPC or route changed. Committed as b76ca4d; not viewed in a browser, since no screen uses it yet.
The stale `platform` checkout and every other worktree were left alone.
[AI: codex] [DATE: 2026-10-10] [AREA: platform] [STATUS: done]
Completed the bounded inbox load-error follow-up while integrating #64–#67 in
separate checkouts. Only SQL permission refusal 42501 renders access guidance;
other read failures and malformed responses offer a refresh without claiming
an empty thread or a permission problem. Invalid identifiers still skip the RPC,
raw error details stay hidden, and failed loads expose no mutation controls.
Seven new route-level regressions cover these cases; combined unit suite passed
1,364 tests (four intentional live skips), lint, offline Node 22 production build
and post-build typecheck. The build caught an accidental extra presentation prop
on the controls component; it was removed and the build/types passed afterward.

A separate local production-build preview at 3130 uses only the existing disposable
Cursor database at 58331, with provider egress denied. Browser review confirmed the
unknown-delivery fixture now reads Not confirmed with its review link; Jordan's
email thread rendered its message and reply-context hold wording. No action was
submitted; no fixture/schema reset or other agent checkout change. No browser
errors were captured on those loads. Added next-lane briefs for Cursor's usable
qualification review UI and Claude's read-only next-question proposal. These briefs
have not been sent to either agent. Deployment requested by founder but currently
blocked by invalid Vercel CLI authorization and inactive Supabase; no production
migration, write-guard removal, provider activation or deployment was performed.


[AI: codex] [DATE: 2026-10-12] [AREA: platform] [STATUS: in-progress]
Resumed integration after the founder status request. PRs #64 and #65 were merged;
#66 passed both required checks and merged as 8b31c47. Retargeted #67 to main and
pushed its reconciled head for fresh CI; only the append-only work log conflicted.
The Activity reconciliation retains both Cursor's toolbar and Claude's unresolved
outcome rendering. Vercel CLI login has been restored and verified; the Supabase
project zfxkzciumhrrgfeacwds remains INACTIVE. No deployment or shared migration.
The next-lane handoff now reflects this remaining blocker.


[AI: codex] [DATE: 2026-10-12] [AREA: platform] [STATUS: done]
Finished integrating #64, #65, #66 and #67 with both protected checks green before
each merge. Latest main is 1cacb18 (merge #67). Each integration check passed all
424 database tests. The combined application source matches the already-validated
local production build. No other agent worktree was changed. Preparing the separate
thread-load error PR from this merged baseline; deployment remains unperformed
while Supabase is inactive.

[AI: claude-code] [DATE: 2026-10-12] [AREA: platform] [STATUS: done]
Claude lane of `docs/handoffs/NEXT_LANES_2026-10-10.md`: a read-only next-question
proposal from the persisted qualification record, on
`auto/qualification-next-question` from main c350573, in the `claude-qualification`
worktree. `proposeNextQualificationQuestion` (`src/lib/lead-qualification.ts`) and
`loadNextQualificationQuestion` (`src/lib/data/lead-qualification.ts`) reuse the
existing `read_lead_qualification` loader and its authority. Order: review
requirement when identity or evidence needs review; the reviewer's first open
question verbatim; the first unknown of service, vehicle condition, timing, location,
constraints; an unconfirmed vehicle link reported as a review requirement; otherwise
complete. Every reply carries the qualification and evidence revision it came from.
Fixed wording; a known empty constraint list is an answer. Nothing is stored,
enqueued, staged or sent. No migration, RPC, capability, action, model, provider,
executor, cron or UI file. Contract and the rechecks any later staging step owes:
"Next question proposal" in `docs/architecture/LEAD_QUALIFICATION.md`.

Isolated runner with outbound network denied, Node 24.15.0 (the machine has no
Node 22; earlier entries used 22.23.2): 1,375 unit passes with four existing live
skips (11 new in `eval/lead-qualification-next-question.test.ts`), full lint, offline
production build and post-build typecheck passed; `git diff --check` clean. The
database integration suite was not run: no SQL changed, and tenant and role refusal
of the read is already covered by `eval/integration/lead-qualification.int.test.ts`.
Not viewed in a browser; no screen calls it. Other worktrees and the stale
`platform` checkout were left alone.
[AI: codex] [DATE: 2026-10-12] [AREA: platform] [STATUS: done]
Reviewed Cursor #69 and Claude commit b76ca4d in separate worktrees. Reconciled
both with current main while preserving append-only work-log entries. #69 merged
as 711f00c after both required checks passed; its Node 22 unit run passed 1,368
tests (four live skips). Persisted qualification has existed since #62; Cursor's
old checkout was missing it. A populated qualification review screen remains
unimplemented, and the supplied intake browser fixture was empty. Updated #69's
PR description to correct that dependency and retain the acceptance limitation.

Published Claude's read-only question proposal as #70 on
codex/qualification-next-question, corrected its stale uncommitted status, and
verified 1,374 units on Node 22. Both initial CI checks passed. Reconciled the
branch with merged #69 for a fresh combined CI run before merge. Original agent
checkouts remain untouched. No migration, provider send or deployment performed.

[AI: cursor] [DATE: 2026-10-12] [AREA: platform] [STATUS: review]
Qualification review UI on `codex/cursor-ui-qualification` after merging
`origin/main` so the existing backend is in this checkout. Wired only
`loadLeadQualifications`, `loadLeadQualification`,
`loadLeadQualificationHistory`, and `updateLeadQualification`. Extended
`/intake` (list) and `/intake/[workflowId]#qualification` (review/edit)
with intake chrome. Owners and `crm.read` managers can read; save follows
`can_update` (owner or manager with `leads.qualify`). Staff/revoked get the
same unavailable state as intake.

Unknown fields render as **Unknown** with no source, not yes/no or empty
defaults; known-empty constraints stay distinct. Provenance (source and
intake evidence revision) is shown per field. Stale records use
`needs_review` plus `review_reasons`. `revision_conflict` and other
reload-required outcomes lock saving until a fresh load. Uncertain saves
retry the same command id. `updateLeadQualification` now revalidates
`/intake` and `/intake/[workflowId]` after an accepted save (the contract
said to add that when a screen exists). No new migrations, RPCs, or
nurture/message/consent/identity actions.

Did not copy Claude’s next-question helper — it is not in this checkout
(`proposeNextQualificationQuestion` remains Claude’s lane). Missing fields
come from the record’s `missing` array. Login/onboarding were already
labelled with 44px targets and field errors; no further auth polish.

Local-only preview: applied existing `20261009100000_lead_qualification.sql`
to the disposable 58331 stack and seeded unknown + stale workflows with
`scripts/cursor-preview-qualification-fixture.mjs`. The running 3127
process has a dead file watcher (EMFILE) and kept serving the pre-change
intake compile; screenshots of the new qualification section were not
captured from that process. Targeted tests: 43 passed
(`qualification-review-ui`, `intake-review-ui`, `lead-qualification`,
`login-onboarding-ui`). Lint on touched files passed after removing an
unused helper. `vercel.json` deployment stays disabled. Codex 3109/3110
left alone.

[AI: codex] [DATE: 2026-10-13] [AREA: platform] [STATUS: review]
Reconciled #71 with #70's merged helper, retaining the updated review-first/open-question
contract, then merged #71 after both required checks passed (Node 22 local units:
1,379 passes). Reconciled #72 with current main without touching agent checkouts.
Found and fixed qualification editor state surviving a new server revision and edits
remaining possible after an uncertain save. The editor now remounts on changed server
record context, preserves exact retry payload/command, catches transport failures as
uncertain, and prevents repeat saves after success until refreshed. Four state
regressions added; local units 1,389 passed before #71 integration, lint/offline build
and post-build types passed. Combined CI and browser acceptance follow.
Production read-only audit: correct Supabase project ACTIVE_HEALTHY, 71 applied/93
repository migrations, 22 pending and no production-only versions; all 42 public
tables have RLS. Application release-freeze triggers remain. Hosted scheduled backups
are unavailable on the current Free plan; recoverability is not yet verified.
No production migration, deployment, provider activation or freeze removal performed.

[AI: codex] [DATE: 2026-10-14] [AREA: auth] [STATUS: review]
Private review login was blocked by two mismatched contracts: Supabase allowed only
the production callback, and the callback always returned to the production origin.
Added a deployment-only opt-in using Vercel's server-provided generated hostname,
restricted to this project/team; invalid review configuration fails before code
exchange. Production defaults and redirect/credential filtering remain unchanged.
Full redirect suite now runs against both origins; 97 targeted tests pass. Local Node22: 1,446 unit passes, four live skips; lint, offline build and
post-build types passed. Hosted login verification remains pending. Added exact-host setup
and rollback instructions. This source change does not activate providers/crons,
remove database guards, or promote the public domain.

[AI: codex] [DATE: 2026-10-14] [AREA: qualification-ui] [STATUS: review]
Reviewed Cursor PR73 and merged current main (including private-review callback
fix PR75) into its branch in an isolated checkout. The card calls the existing
pure proposal helper and adds no RPC, send/approval path, or database writes.
It distinguishes questions, review-required reasons and qualification completion;
failed reads render no suggestion. Cursor reports 1,396 unit passes/four skips,
build/types/lint success and fixture contrast/layout checks. Its programmatic focus,
CSS zoom and simulated-width checks are not native keyboard/browser-zoom/mobile
acceptance; can_update=false verifies a read-only manager, not delegated save, and
a failed-load fixture is not a real membership-revocation session. These remain
acceptance follow-ups. Combined verification and merge are recorded separately.

[AI: cursor] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
C1 website-intake setup on cursor/cloud-agent-1792041640122-hbrjc from current
origin/main (baseline merge 3747330; stale pre-baseline local experiments dropped
in favor of origin/main per the handoff baseline rule). New owner-only
WebsiteIntakeCard in Settings (own section + nav, after SMS) reusing the existing
listPublicIntakeForms/configurePublicIntakeForm actions and PUBLIC_FORM_INTAKE
contract; no new RPC, migration, executor, or send path. Shows exact HTTPS origin,
Enabled/Disabled pill and revision per form plus the POST endpoint path; new forms
start disabled and enabling is a separate explicit action. Stale/uncertain saves
refresh the list first with guidance to re-apply against the current revision; no
silent retry. Copy states submissions land in identity review as unverified text
and claims no consent, identity, or readiness. Non-owner reads render an
unavailable notice with no form controls. Local Node22: 1,460 unit passes / 4
skips (122 files, 9 new), lint/tsc/build clean. No live-browser namespace exists
in this environment, so keyboard/mobile acceptance is via native controls,
label-for associations, fluid-layout assertions and existing token contrast —
not a native Tab/zoom/device walk; the full native walk stays in C3. No merge,
deployment, migration, or provider change.

[AI: claude-code] [DATE: 2026-10-14] [AREA: platform] [STATUS: review]
B1: rechecked PR #74 at head `0fd4c9b`. It contains current main, both required
checks pass, and it has no reviewer findings, so no follow-up PR was opened. Migration
94 was re-applied from zero on the disposable `gradia-record-fresh` stack, with
exactly 94 migrations. `verify-lead-qualification-migration.py` passed.
`stage_qualification_question` is security definer with an empty search path,
executable only by `authenticated`. The two qualification integration files passed
33 of 33 in three repeat runs. The first run after the reset had one transient
intake-seed failure.

B3: step 6 quote/booking readiness audit, recorded in
`docs/roadmap/STEP6_QUOTE_BOOKING_AUDIT.md`. Fixed the smallest uncovered
invariant: an accepted quote staged a fixed 120-minute booking whatever the menu
said. `respondToQuote` now sums the shop's current menu durations for the quoted
services, sized to the quote's vehicle, for both the staging availability check and
the booking. When any line has no shop-scoped menu service, it keeps the old 120
minutes, labelled `duration_source: "default"`. The new integration scenarios
failed on unfixed main and pass with the fix. No migration, executor, policy or
conflict-rule change.

Disposable `gradia-record-fresh` stack only, reset from main's 93 migrations, Node
22.23.2 isolated runner:

- `quote-acceptance.int.test.ts`: 17 of 17 on a clean run. Two other runs failed
  only on local-gateway errors: an "invalid response from upstream" while seeding
  a customer, and one run where `beforeAll` hung and tests were skipped.
- Unit: 1,452 passed, 4 skipped.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

Nothing was merged, deployed, migrated on a shared database, or activated.

[AI: claude-code] [DATE: 2026-10-14] [AREA: platform] [STATUS: done]
Added the step from a reviewed qualification question to a queued message approval,
on `auto/qualification-question-approval` from origin/main `316511d`. The contract
and permission checks were committed first, in `docs/architecture/LEAD_QUALIFICATION.md`.

Migration 94 adds one session-only function, `stage_qualification_question`. Under
the shop and workflow locks it rechecks:

- active owner, before the exact-retry check;
- qualification revision and evidence revision against the proposal basis;
- identity and review state;
- that the target is still the proposed question;
- DNC, STOP and suppression;
- SMS and email readiness;
- that no other question for the lead is waiting.

It then reuses `whisper_command`'s reply staging in the same transaction and tags
the pending row with its qualification binding. Server action
`stageQualificationQuestion` wraps it.

Nothing is sent. Marketing consent, quiet hours, A2P and at-most-once execution
remain the existing executor's checks at approval time. Not built: no screen, no
second executor, no automatic queueing, no change to `whisper_command`, the
executor or consent rules. Leads with no SMS or email thread cannot be queued.

Verified on the disposable `gradia-record-fresh` stack only, reset from this
branch's 94 migrations with the five test fixtures:

- new integration file: 14 of 14;
- unit: 1,395 passed, 4 skipped;
- lint, offline build, types before and after build, `git diff --check`, and
  `verify-lead-qualification-migration.py` (exact 94) all passed.

The full integration suite had 4 failing files out of 40 (3 failed tests,
416 passed). The failures were statement timeouts, seed `createUser` failures,
and auth sign-in timing out after about 18 seconds with `context deadline
exceeded`. Over 10 minutes the gateway logged 119 502 or reset errors, and another
stack's analytics container was crash-looping. Run on their own,
`delegated-message-approval`, `public-form-intake` and `agent-records` passed.
`manager-notification` failed again on its own, each time at sign-in or user
creation. This is recorded as the same unresolved local-environment instability
as October 9, not as a clean pass.

No production or shared database was touched. Nothing was merged or deployed, and
no provider was activated.

### [Codex] 2026-10-14 — PR74 integration review: preserve uncertain delivery holds

Reproduced a replacement question being queued after its predecessor was marked
rejected with an uncompleted send claim. The qualification duplicate guard now
uses the inbox's existing consumed-claim hold definition, including rejected
claims and results recorded without a completed claim. Ordinary rejection before
any send claim still permits a new question. Exact retries remain idempotent.

Added three integration regressions and clarified the contract. A rolled-back
SQL transaction against disposable gradia-record-fresh reproduced the original
bug, then verified all three fixed claim/status cases without persisting schema
or fixture changes. The HTTP regression attempt could not reach the function
because that local stack no longer had migration94; CI must run the complete
suite from migrations. Targeted five unit tests, touched-file lint and diff check
passed. No shared/production migration, deployment, send or provider activation.

[AI: cursor] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
C2 review-and-queue step on cursor/qualification-queue-ui-3f75 from current
origin/main (50e1236, PR74 merged). New QualificationQueueQuestion on
/intake/[workflowId]#qualification behind PR73's suggestion card, staging through
PR74's stageQualificationQuestion action only: editable wording, channel choice
limited to threads that actually exist (read_whisper_thread SMS+email for the
linked customer, owner views only), recipient shown read-only as reviewed, basis
shown, one command id per attempt reused for exact retries. Queued/already_queued
shows an Approvals link and never claims sent/delivered/consent. Mapped
refusal/reload guidance for every code (uncertain retries same id; stale family
locks until reload; command_conflict restarts fresh after re-review; forbidden
hides the control). Managers see an owner-only note with no controls even with
qualify/approve grants; leads with no thread get an honest no-first-message note;
stale/complete suggestions render no queue step. No new RPC, executor, migration,
consent exception, auto-send, or silent retry. Local Node22: full unit 1,470
passed / 4 skipped (13 new), lint/tsc/build/diff-check clean. Same environment
limit as C1: no live-browser namespace here, so native Tab/zoom/device acceptance
stays in C3; revocation/consent-hold paths rest on the existing integration
suite. No merge, deployment, migration, or provider change.

[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
B2: connected lead-workflow acceptance on main `50e1236`, after #74. New file:
`eval/integration/lead-workflow-acceptance.int.test.ts`. It drives one synthetic lead
through the real path, with the SMS provider faked:

1. Inbound SMS intake, including the provider redelivering the event (one workflow).
2. The owner links the identity.
3. The qualification proposal.
4. The `stageQualificationQuestion` server action.
5. Owner or delegated-manager approval through the existing executor.

It covers:

- one send under concurrent and exact retries;
- a hold without consent or a reviewed reply purpose;
- stale evidence;
- a changed recipient, DNC and STOP after queueing;
- manager staging refused, and a deactivated manager unable to approve;
- an unknown provider outcome that never resends and blocks a replacement
  question;
- a website-only lead with no thread that is refused.

Defect found and fixed: `stageQualificationQuestion` refused the proposal's own
`basis` as `invalid` with `field: "basis"`. The proposal includes `workflow_id`,
and the action's schema was strict without it. Every caller following the
published "copy basis unchanged" contract would have failed. #74's tests called
the database function directly and missed it. The schema now accepts `workflow_id`
and requires it to equal `workflowId`. A unit regression fails without the fix.

The unsupported transitions are recorded in `LEAD_QUALIFICATION.md`:

- a queued question is not withdrawn when the record changes;
- there is no "asked" marker;
- an inbound answer does not update the record;
- email was not exercised end to end.

Disposable `gradia-record-fresh` stack only, reset from main's 94 migrations, with
`verify-lead-qualification-migration.py` passing. Node 22.23.2 isolated runner.

- The new suite plus the staging suite passed 23 of 23 in two runs.
- A third run failed seed `createUser` before those tests ran, which is the
  known local auth instability. The first run after the reset also failed seed
  `createUser` and was retried once.
- Unit: 1,459 passed, 4 skipped.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

Nothing was merged, deployed, migrated on a shared database, or activated.

### [Codex] 2026-10-14 — C1 release review: await configuration reconciliation

Integrated current main while preserving both work-log entries. Replaced the
fire-and-forget route refresh with an awaited session-scoped list action. A
synchronous guard prevents repeat submissions while save/read is outstanding;
a failed read removes mutation controls until page reload. Uncertain creates
retain the original form ID, and a confirmed list containing that ID clears the
add draft. The unavailable message no longer claims nothing changed after a
potentially committed save.

Three state regressions exercise delayed reads, duplicate clicks, failed reads,
and a committed create with a lost response; all pass alongside nine existing
setup tests. Touched-file lint and diff check pass. These are component state
checks, not browser keyboard/mobile/zoom acceptance; Cursor C3 remains outstanding.
No production form was enabled or configured, and no shared migration was applied.

### [Codex] 2026-10-14 — PR78 integration review

Reviewed the staging input fix: an unchanged proposal basis is accepted; a supplied
workflow_id must match the command's workflow. Existing strict fields and database
authorization remain in place. Integrated current main through PR77, preserving
both work-log entries. Eighteen targeted unit tests, touched-file lint and diff
check pass; final combined CI is required before merge. Connected acceptance uses
fake SMS transport and a mocked interaction writer, not live channel or persisted
outbound-history acceptance. Email, send-time qualification freshness, asked-state
tracking and inbound-answer extraction remain documented follow-ups. No migration,
production write, deployment or provider activation was performed in this review.

### [Codex] 2026-10-15 — C2 release review: exact retries and stale-form locks

Integrated main through PR78, retaining website settings and both work logs.
An uncertain staging outcome previously left the message editable despite offering
an exact retry. The submitted command is now frozen; a synchronous guard blocks
concurrent clicks; every failure locks edits. Stale/invalid inputs require a full
reload before a new attempt rather than unlocking ahead of router.refresh.
Held or non-replyable threads are excluded from channel choices. Unusable-thread
copy no longer asserts every read failure means no conversation, and pending-question
guidance includes delivery review rather than assuming approval is always next.

Three behavioral state regressions plus thirteen existing queue UI tests pass;
touched-file lint and diff check pass. Full combined CI remains required before
merge. This is not native browser keyboard/zoom/mobile acceptance or a live send.
No production write, migration, provider activation or deployment performed here.

C2 CI follow-up: two integration attempts failed at disposable Supabase startup,
before tests, with raw output intentionally suppressed. The wrapper was dropping
setup-cli's GHCR registry selection when constructing its clean environment.
Preserved only the allowed ghcr.io value and added fixed-category diagnostics
(no raw CLI output or credentials). Two diagnostics regressions and lint pass.
This is a configuration fix and improved failure visibility, not proof of the
startup failure's root cause; the complete integration run must still pass.
[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
Follow-up from the step 6 audit: the booking confirmation is now staged exactly once
per appointment. Every existing booking suite mocked the drafter to throw, so no
test ever reached confirmation staging.

The new `eval/integration/booking-confirmation.int.test.ts` reproduced the defect on
main `93a9f4a`. When an approved booking's appointment was written but its
confirmation was not staged, the confirmation was lost for good. That happens after
a crash between the write and staging, or after a drafter outage. Both replay
paths, the fast path and the serialized write's `exists` result, returned before
the staging step.

Fix (`src/lib/approvals.ts`, `ensureBookingConfirmation`): on replay, stage the
missing confirmation, but only when:

- no booking confirmation of any status exists for that appointment, which
  includes one the owner rejected;
- the appointment has not started yet.

It is best-effort and never fails the booking. No migration, and no change to the
send path, consent rules or the 48-hour cron.

Disposable `gradia-record-fresh` stack only, 94 migrations. Node 22.23.2 isolated
runner.

- The new suite failed 2 of 6 before the fix.
- Run one file at a time after the fix:
  - `booking-confirmation`: 6 of 6;
  - `booking-atomicity`: 13 of 13;
  - `conflict-enforcement`: 6 of 6;
  - `quote-acceptance`: 17 of 17.
- Two combined runs had failures only in seed helpers: "An invalid response was
  received from the upstream server". The stack's database container had also
  restarted outside this session about 16 minutes before.
- Unit: 1,457 passed, 4 skipped.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

Nothing was merged, deployed, migrated on a shared database, or activated.

[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
B5 (PR #79 review finding). Reproduced four stale-repair cases in
`booking-confirmation.int.test.ts`. On the previous head, the replay repair:

- confirmed an appointment rescheduled after the failed confirmation for its old
  time;
- confirmed a closed appointment;
- used the customer's old phone;
- left a stale confirmation queued when the appointment moved during the repair,
  shown with a deterministic interleaving before the insert.

Fix (`ensureBookingConfirmation`):

- It drafts from the current appointment (time, length, service, timezone,
  status) and the current customer (name, phone), never from the original
  proposal.
- It refuses a closed or already-started appointment, or a customer with no
  phone. A cancelled appointment is deleted, so there is nothing to confirm.
- After staging it re-reads the appointment. If anything changed, it deletes
  the unsent card it just created, and the next replay drafts a fresh one.
- Rejected confirmations are still respected.
- The guarantee stays scoped to replays serialized by the action claim. There
  is no database uniqueness key per appointment.

Disposable `gradia-record-fresh` stack, 94 migrations. Node 22.23.2 isolated runner,
one file at a time:

- `booking-confirmation`: 10 of 10, after one run that failed seed `createUser`
  before any test.
- `quote-acceptance`: 17. `conflict-enforcement`: 6. `booking-atomicity`: 13.
- Unit: 1,489 passed, 4 skipped.
- Lint, offline build, types after build, and `git diff --check` passed.

Nothing was merged, deployed, migrated on a shared database, or sent.

[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
Follow-up from the step 6 audit: a held quote send approved later, and manager
approval of a quote-bearing message.

The new `eval/integration/held-quote-send.int.test.ts` reproduced the defect on main.
`sendQuote` updated the quote and lead itself, only when its own immediate send
succeeded. When the SMS gate held the send, for example an unverified own number,
a later approval from Approvals sent the quote link but left the quote as `draft`.
The customer's link then refused any response.

Fix: a shared `markQuoteSent` step in `src/lib/approvals.ts`. It runs after any
executed `send_sms` or `send_email` carrying `quote_id`, whoever approved it. It is
shop-scoped, idempotent and best-effort. The lead moves to `quote_sent` only from
`new` or `needs_quote`, never back from `booked`. `sendQuote`'s inline copy was
removed so both paths share it.

Manager finding: a manager with `approvals.messages` can approve a held quote send.
The review hash binds the owner's exact text, and a direct edit changed nothing,
so this is delivery of an owner-priced quote, not price or discount authority.
Whether managers should deliver quotes at all is recorded as an open product
question. The SQL was not changed.

Disposable `gradia-record-fresh` stack only, 94 migrations. Node 22.23.2 isolated
runner, one file at a time:

- `held-quote-send`: 4 of 4. Before the fix, 2 of 3 failed with the quote still
  `draft`.
- `delegated-message-approval`: 26 of 26.
- `whisper-reply-context`: 19 of 19.
- `service-proof-replay`: 15 of 15.
- `quote-acceptance`: 17 of 17.
- Unit: 1,469 passed, 4 skipped.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

Nothing was merged, deployed, migrated on a shared database, or activated.

[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
B4 (PR #81 review findings). Reproduced with deterministic interleavings. A test
client runs a competing write after the code's read and before its write. Five new
scenarios in `held-quote-send.int.test.ts` failed on the previous PR head:

1. A customer's acceptance during an email quote send was overwritten back to
   `sent`.
2. Racing SMS and email sends lost one channel.
3. A booking during the quote-sent stage move was regressed to `quote_sent`.
4. A racing board move overwrote the winner and its history.
5. A bookkeeping failure left no reconciliation record.

Fix:

- `markQuoteSent` is a compare-and-swap on the status, `sent_via` and `sent_at`
  it read. It retries on a fresh read, up to 5 times. A decided quote keeps its
  status, and SMS plus email become `both`.
- `moveLeadToStage` writes stage, history, timer and legacy `status` in one update.
  The update lands only if the stage and `stage_entered_at` it read are unchanged.
  A new `from` allowlist is checked in the same update, so the quote-sent move
  only advances from new or `needs_quote`. A lost race returns false; the board
  now says to reload instead of blaming a migration.
- A bookkeeping failure never resends. It is logged and recorded on the action as
  `quote_sent_reconciliation`. Replaying the action returns already_decided.
  Recovery is a manual repair of the quote, not a resend.
- An email quote case was added with a fake transport.

Disposable `gradia-record-fresh` stack, 94 migrations. Node 22.23.2 isolated runner,
one file at a time:

- `held-quote-send`: 9 of 9.
- 13 other suites that move leads or send passed, including `quote-acceptance` 17,
  `delegated-message-approval` 26, `control-execution` 16, `agent-records` 19 on
  retry, and `twilio-inbound-replay` 14 on retry.
- `booking-atomicity`: 11 of 13 twice. The two concurrency tests failed in setup,
  in `stagePending`, with "An invalid response was received from the upstream
  server". The local gateway logged 31 such errors in 30 minutes, and this is not
  claimed as a pass.
- Unit: 1,489 passed, 4 skipped.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

Nothing was merged, deployed, migrated on a shared database, or sent.


[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
B6: connected qualification acceptance through delivery evidence, built on merged
#78 with no new executor. New file:
`eval/integration/qualification-delivery-acceptance.int.test.ts`. It covers SMS and
email, with the real interaction history (only embeddings disabled) and fake
Twilio and Aurinko:

- one send under concurrent and exact retries;
- exactly one outbound interaction linked to the action and customer, set as
  `result_id`;
- the email threaded to the customer's message;
- `provider_accepted`, never "delivered";
- an unknown outcome held as `claimed`, never resent, with no outbound record
  and a replacement question refused;
- suppression, DNC and SMS STOP after queueing held, with zero external effects
  (no transport, token refresh, ledger entry or interaction).

Added a question transition inventory to `LEAD_QUALIFICATION.md`. Three transitions
are unsupported: a stale question at send, an asked marker, and an inbound answer.
Each is a separate PR; the stale-at-send hold is next.

Disposable `gradia-record-fresh` stack, 94 migrations. Node 22.23.2 isolated runner,
one file at a time:

- New suite: 7 of 7 in two runs.
- `lead-workflow-acceptance`: 6. `qualification-question-staging`: 17.
  `whisper-reply-context`: 19.
- Unit: 1,489 passed, 4 skipped.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

Nothing was merged, deployed, migrated on a shared database, or sent.


[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
B6 transition 1: a queued qualification question is now held at send when its
record moved on.

Reproduced first in `eval/integration/qualification-stale-at-send.int.test.ts`. The
previous executor sent a question whose answer had been recorded after queueing.
That happened on SMS, on email, and through delegated manager approval.

Migration 95, `qualification_question_currency`, is one read-only security-definer
function. It applies the staging rules to the action's `qualification` binding:
revision and evidence, identity review, and still the proposed question. Callers
are the owner, a manager with `crm.read`, or the service role.

Both send executors call it first, before the token refresh, consent and proof
checks, transport and ledger. A hold has zero external effects and returns the
action to pending, with a published reason. Messages without a binding are
unaffected, and a check that cannot run fails closed. The contract is in
`LEAD_QUALIFICATION.md` → *Held at send when the record moved on*.
`verify-lead-qualification-migration.py` now also asserts the grants and definer
settings for migrations 94 and 95.

Disposable `gradia-record-fresh` stack, reset from this branch's 95 migrations, with
the verifier passing. Node 22.23.2 isolated runner, one file at a time:

- New suite: 7 of 7. On the old executor it failed 3 of 7.
- Passed: `lead-workflow-acceptance` 6, `whisper-reply-context` 19,
  `delegated-message-approval` 26, `service-proof-replay` 15, `whisper-inbox` 17,
  `lead-qualification` 19.
- `qualification-question-staging`: 17 of 17 on retry, after a seed `createUser`
  failure.
- Unit: 1,489 passed, 4 skipped.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

Migration 95 is not applied to any shared or production database.


[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
B7: booking length is decided from the menu at the execution boundary.

Reproduced first in `eval/integration/booking-duration.int.test.ts`. On main, the
executor booked whatever length was staged: a voice model's 30 minutes or a
caller's 600 minutes for a 180-minute menu service. It also booked unmatched,
ambiguous and size-dependent services at the staged length, with no hold.

Fix: `src/lib/booking-duration.ts` → `resolveBookingDuration`, called by
`executeBookAppointment` after the replay check and before the conflict gate.

- **Owner length:** used as given when the owner saved the card in Approvals.
  The editor now sets `duration_source: "owner"`.
- **Quote length:** used as given when quote acceptance computed it server-side
  (#76).
- **Everything else:** exactly one matching menu service sets the length, sized
  to the customer's single known vehicle size when the length varies by size.
- **Holds:** an unmatched or ambiguous service, an unknown size where it matters,
  or an unreadable menu. The owner sees the reason, and nothing is booked.

Voice staging now prefers the menu over the model's duration for its staging
snapshot. Existing booking-atomicity and conflict fixtures now state an
owner-set 2-hour length, which is what their slot arithmetic tests. No
migration, calendar activation or scheduler change.

Disposable `gradia-record-fresh` stack, 95 migrations. Node 22.23.2 isolated runner:

- New suite: 9 of 9 twice. On the old executor it failed 7 of 9.
- `booking-atomicity` 13, `quote-acceptance` 17, `approvals` 4,
  `control-execution` 16, `mcp-capabilities` 11, `agent-records` 19,
  `delegated-message-approval` 26.
- `conflict-enforcement`: 6 of 6 in two of three runs. The failing runs died in
  `stagePending` with PostgREST connection resets, and a branch without this
  change failed the same way on the same stack.
- Unit: 1,494 passed, 4 skipped.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

Nothing was merged, deployed, migrated on a shared database, or sent.


[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
One Twilio subaccount per business. Reproduced with a fake Twilio Accounts API on
the disposable stack.

The previous `ensureSubaccount`:

- created a subaccount for every concurrent purchase and overwrote the stored
  SID, orphaning the others;
- created a second subaccount after a failed save;
- replaced a stored SID with a brand-new subaccount when its token stopped
  decrypting;
- relied on the caller's stale shop snapshot.

Fix:

- It reads the stored SID fresh and never replaces it, recovering the token for
  that SID, which must be named for this shop.
- With no SID stored, it adopts an active subaccount named for the shop and
  refuses when there is more than one.
- It saves only if no SID is stored, and closes a duplicate it created on losing
  that race.
- New Twilio helpers: list by FriendlyName, fetch, and close.
- Migration 96 adds `shops_twilio_subaccount_sid_unique`.
- Contract: `docs/architecture/CHANNEL_PROVIDERS.md`.

Disposable `gradia-record-fresh` stack, reset from this branch's migrations (main's
94 plus 96, applied from zero). Node 22.23.2 isolated runner:

- `twilio-subaccount`: 7 of 7 twice, after one run whose concurrency test failed
  seed `createUser`. On the old code it failed 6 of 7.
- `twilio-status-callback` 12, `twilio-inbound-replay` 14, `tenant-isolation` 8,
  `tenant-relationships` 8.
- Unit: 1,489 passed, 4 skipped.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

No real Twilio call, number, migration on a shared database, or activation.


[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
Resumable SMS (A2P 10DLC) registration with clear rejection and retry handling.
Reproduced against a fake `twilio-a2p` module on the disposable stack. The previous
flow:

- saved SIDs only at the end, so a midway failure orphaned steps and a retry
  rebuilt the whole chain;
- allowed resubmission while carriers were reviewing or after approval;
- recreated the messaging service when a campaign failed;
- kept only a free-text reason.

Fix:

- Each step's SID is checkpointed as soon as it exists, and a resubmission with
  the same details resumes.
- Resubmission is refused while with carriers or approved.
- A rejected brand or changed details start a fresh chain. A rejected campaign
  keeps the approved brand and messaging service.
- The messaging service is created once, and an "already attached" number
  counts as done.
- Sync reports a stage as advanced only once it is saved.
- Migration 97 adds `failed_step`, `retryable`, `attempts` and
  `last_attempt_at`.
- `describeA2pRegistration` gives the UI one `nextAction`, exposed via
  `getA2pState` and `refreshA2pStatus`.
- Contract: `CHANNEL_PROVIDERS.md`.

Disposable `gradia-record-fresh` stack, reset from this branch's migrations (main's
94 plus 97, applied from zero). Node 22.23.2 isolated runner:

- `a2p-registration`: 7 of 7 twice. On the old code it failed 7 of 7.
- `twilio-status-callback`: 12 of 12 on retry, after a seed gateway error.
- `tenant-isolation`: 8.
- Unit: 1,492 passed, 4 skipped.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

No real Twilio registration, migration on a shared database, or activation.


[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
Owner attestation for own-number (BYO) texting. Contract:
`docs/architecture/BYO_SMS_ATTESTATION.md`. Migration `20261015150000` (95 on
main; PRs #83, #87 and #88 hold 95–97, so the number will move at merge).

`shops.byo_sms_verified` gates every text from a non-Gradia number
(`smsGateForShop`, plus the `stage_qualification_question` mirror). Nothing wrote
it, so every own-number text was held.

New pieces:

- Owner-only `attest_byo_sms_registration`, `revoke_byo_sms_registration` and
  `read_byo_sms_attestation`. The caller must be `shops.owner_id` with an active
  owner membership; managers and staff are refused whatever their capabilities.
- Attesting needs `confirm: true`, the current statement version, and the exact
  number the owner was shown. It refuses `number_changed`, `no_number` and
  `gradia_number`.
- An append-only `byo_sms_attestations` history records event, number, actor,
  statement version and time.
- A guard trigger stops a signed-in session setting the flag directly on shops,
  on update or insert. A second trigger clears the attestation whenever
  `twilio_phone_number` changes, through any writer.
- Session-client server actions `getByoSmsAttestation`,
  `attestByoSmsRegistration` and `revokeByoSmsRegistration`.

The Gradia-number gate is unchanged, and a unit test pins that the flag never
opens it. A provider-verifiable check was considered and deferred: it needs live
calls and covers only some numbers. The `source` column leaves room for it.
UI is Cursor's.

Disposable `gradia-record-fresh` stack, reset from this branch's 95 migrations,
Node 22.23.2 isolated runner:

- `byo-sms-attestation`: 6 of 6 in three of four runs. The other run failed
  seed `createUser` before any test ran.
- After a reset, 68 tests passed: this suite plus `qualification-question-staging`
  (17), `lead-workflow-acceptance` (6), `team-permissions` (27) and
  `tenant-isolation` (8). Those suites set the flag through the service role,
  which still works. `approvals` was the one failure in that run.
- The full suite failed 24 tests, then 17 on retry, all with gateway 502s,
  statement timeouts or seed failures. A reset to origin/main on the same stack
  showed the same thing: the same 10 tests fail in `manager-notification`,
  `whisper-inbox`, `lead-qualification` and `customer-merge`. `approvals` passes
  on the first run after a reset and fails 3 of 4 on the second, on main and on
  this branch alike. These are pre-existing local-stack failures, not regressions.
- Unit: 1,498 passed, 4 skipped, 9 of them new.
- Lint, types before and after the offline build, and the build itself passed.

No merge, deployment, shared migration, provider call or send.

[AI: claude-code] [DATE: 2026-10-16] [AREA: platform] [STATUS: review]
Reworked BYO SMS attestation (PR #93) against
`ONBOARDING_AND_BUSINESS_UX_HANDOFF.md`, which the first pass hadn't read. Gap
found: a non-Gradia number on a shop with no Twilio credentials of its own sends
through Gradia's pilot `env` account (`resolveTwilioCredentials`). The first pass
let the owner attest it, which would put texts on Gradia's account under a
registration the owner can't hold.

Changes:

- Attesting now needs the shop's own encrypted credentials. Otherwise the state
  is `not_own_account`, attesting is refused, and texts stay held.
- A credential change or removal clears the attestation (`account_changed`).
  Rotating only the token doesn't.
- The statement names the owner's own account and Messaging Service. Its version
  is now `2026-10-16`.
- `byoSmsSetupStatus` maps states onto the handoff vocabulary. Confirmed is
  "Ready to test", never "Ready".
- The deferred provider check is now cited against current Twilio docs
  (UsAppToPerson `campaign_status`).

Recorded conflict: PR #89 maps the flag to texting `ready`. It should cap at
"Ready to test" and report `not_own_account`.

Disposable `gradia-record-fresh` stack, reset from 95 migrations:

- Attestation suite: 8 of 8, twice.
- Focused run: 66 of 66 across `qualification-question-staging`,
  `lead-workflow-acceptance`, `team-permissions` and `tenant-isolation`.
- Unit: 1,499 passed, 4 skipped.
- Lint, types before and after the build, and the offline build passed.

The full-suite local failures recorded above are unchanged and also occur on
main.

No merge, deployment, shared migration, provider call or send.


[AI: claude-code] [DATE: 2026-10-15] [AREA: platform] [STATUS: review]
Separate, accurate readiness for calls, texting, email and Meta. Contract:
`docs/architecture/CHANNEL_READINESS.md`.

The single `connectionStatus().connected` flag overstated readiness:

- texting showed connected with A2P pending, rejected or unregistered, or with an
  unconfirmed own number;
- calls showed connected with only an assistant;
- email showed connected with no inbound subscription;
- Meta had no state at all.

New pieces:

- `channelReadiness` (pure). Each channel returns one state (`unavailable`,
  `not_set_up`, `in_progress`, `action_needed`, `limited` or `ready`), with
  reason codes and an owner message, from the evidence that gates it.
- `loadChannelReadiness`, which uses the service client, scoped by shop, because
  Meta bindings are service-role only. A failed read is an error, never "not set
  up".
- The owner action `getChannelReadiness()`, now on the reviewed service-role
  importer list.

`connectionStatus()` and the screens are unchanged; switching the UI is Cursor's.
Gaps are recorded: no in-app BYO attestation writer, a revoked mailbox grant isn't
detected without a provider call, and Meta's subscription is unverified.

Disposable `gradia-record-fresh` stack:

- `channel-readiness`: 4 of 4 twice.
- Unit: 1,504 passed, 4 skipped, including the table of old-flag overstatements
  and `connection-truth`.
- Lint, offline build, types before and after build, and `git diff --check`
  passed.

No migration, provider call, or activation.

[AI: claude-code] [DATE: 2026-10-16] [AREA: platform] [STATUS: review]
PR #89 (`claude/channel-readiness`): texting readiness for an own (BYO) number
now follows the onboarding handoff and the BYO attestation contract in PR #93
(`docs/architecture/BYO_SMS_ATTESTATION.md`). A checked setting alone is never
`ready`.

- New state `ready_to_test`. An own number with the shop's own encrypted
  Twilio credentials and `byo_sms_verified` reports `ready_to_test`
  (`byo_owner_attested`), matching `byoSmsSetupStatus("confirmed")`.
- New reason `not_own_account`. A non-Gradia number without both
  `twilio_account_sid_enc` and `twilio_auth_token_enc` is `action_needed`
  whatever the flag says, because its send would fall back to Gradia's pilot
  env account. It's checked before the flag.
- `readinessStatusLabel()` maps each state to the handoff vocabulary. The
  mapping is documented in `CHANNEL_READINESS.md`, whose known gaps now point
  to #93 as the writer and name the credential-presence and A2P-alone limits.
- Unit tests check every combination of flag, credentials and A2P state for an
  own number: none is `ready` or "Ready". The integration test adds the
  own-number sequence from real rows.

Checks, Node 22.23.2 isolated runner:

- Unit: 1,546 passed, 4 skipped (`channel-readiness`: 57).
- Lint, types before and after the offline build, the offline build, and
  `git diff --check` all passed.
- `channel-readiness` integration on `gradia-record-fresh`: 5 of 5 on the first
  run. The second run hit a gateway "invalid response from upstream" on a
  `shops` update (4 of 5), and its one retry failed in seed `createUser`
  (suite skipped). Both are stack flakes, with no assertion failures; not
  retried further.

Merge-order note: #93's unit test that lists `src/` files mentioning
`byo_sms_verified` will need `src/lib/channel-readiness.ts` and
`src/lib/data/channel-readiness.ts` added as readers, whichever PR merges
second. No migration, provider call, send, merge or deploy.

[AI: cursor] [DATE: 2026-10-18] [AREA: platform] [STATUS: done]
Separated onboarding from the duplicate Super Agent research on PR #91.
Research stays on #85/#86 with migration `20261016040000`. Removed #91's
`20261016053000` research migration so it no longer shares a version with #90's
browser check. Wired setup and Settings to #88 `nextAction`, #89 channel
readiness, and #93 owner attestation. Calls and texting have separate statuses.
An owner-confirmed own number is Ready to test. Skipping the number still
advances. Did not merge, deploy, apply a shared migration, or add a browser
provider. Authenticated saves were not run here: this environment has no
disposable Supabase.

### [Codex] 2026-10-19 — Combined onboarding and telephony integration

Core workflow PRs #79/#81/#82/#83/#84 passed combined Node 22 checks and database
integration and merged as #94. This follow-up integrates #87/#88/#89/#93 and
Cursor's reconciled #91 without the experimental employee schema or routes.

Kept independent channel setup evidence, A2P saved checkpoint/next-action controls,
and owner-only own-number confirmation. Failed/uncertain reads do not invent a
successful registration or an unsaved attestation. Duplicate confirmations are
blocked synchronously, number changes require a fresh confirmation, and progress
saves compare the settings they read before writing to preserve concurrent edits.
Onboarding resolves the active owned business rather than the oldest business.

Unreadable configured Twilio credentials now fail closed, including explicit-null
transport and signature calls; they cannot silently use the shared pilot account.
The new audit table inherits an existing release freeze. No provider was called,
no message sent and no public release or write unfreeze performed.

Local Node 22 unit run: 1,582 passed, 4 skipped; three additional attestation state
regressions pass. Typecheck passes after the integration-test type fix. Full final
CI/build/integration and migration upgrade validation remain required before merge.
Browser acceptance from Cursor's fixtures is not authenticated acceptance.

Integration build caught a client/server import boundary: readiness labels imported
the provider module, pulling node:crypto into onboarding. Moved the unchanged
voice prerequisites into a pure shared module and kept the provider re-export.
The new audit table upgrade is verified with RLS and 63/63 ALWAYS write guards.
[AI: cursor] [DATE: 2026-10-19] [AREA: platform] [STATUS: done]
Signed-in onboarding acceptance against the disposable Supabase stack
(`gradia-isolated-tests` only). `next dev` must list `127.0.0.1` in
`allowedDevOrigins` or the login page never hydrates at the stack's site URL
and the magic-link form does a full reload. After that, an owner session
saved North Shore Auto, reloaded on Your number, skipped the number, and
reloaded on Choose your help. Calls and texting stayed separate rows. With
no telephony provider configured they both read Unavailable, not Ready.
A rejected campaign row seeded only in that disposable database opened Needs
a correction with the saved legal name. Resubmit did not claim "Submitted
for texting review"; the server refused because the number is not on a
Gradia phone account. No Twilio call, no shared migration, no merge, no
deploy. At 390px and at 200% zoom the wizard did not overflow horizontally.
Tab reached See phone help, Back, and Finish setup. The Next.js dev overlay
is also in that tab order while `next dev` is running.

[AI: cursor] [DATE: 2026-10-20] [AREA: platform] [STATUS: done]
Local magic-link callbacks were leaving the loopback site for the production
origin because `trustedOrigin()` ignored `GRADIA_DASHBOARD_URL` whenever
private review was off. The disposable GoTrue site URL was already
`http://127.0.0.1:3000`, so this was application code, not the provider allow
list. Off Vercel, only a loopback dashboard URL may replace production.
Request headers and any non-loopback dashboard URL still cannot. Commit
`6cbcc50909add7bde451ffab8fdef1f517b3de45` on
`cursor/auth-onboarding-acceptance-4757`, based on merged PR #95. Channel
readiness panel and BYO uncertainty handling were not edited. Authenticated
`next start` acceptance on the disposable stack covered owner save, resume,
skip, reload, rejection retry without a submission claim, independent
Unavailable channel rows, owner confirm and withdraw, failed channel and
own-number reads, a manager, and a revoked membership. Keyboard Tab, 390px,
320px, and Chrome 200% zoom were run on that signed-in build. No provider
call, shared migration, merge, or deploy.
[AI: claude-code] [DATE: 2026-10-19] [AREA: platform] [STATUS: review]
A2P registration slice 1: single-flight and no duplicate campaigns. Fixes
findings R1, R2, R3 and R5 of the October 19 Twilio review
(`docs/release/TWILIO_REVIEW_AND_PROVIDER_CHECKLIST.md`). Built on PR #95
(`6644e53`). The review's probes reproduced each finding on the old code.

- R1, R2: submit and status check take the registration's claim with a
  compare-and-swap lease (`a2p_claim_registration`, 15 minutes) before any
  provider call. A caller that can't take it calls nothing. Checkpoints are
  written only while the claim is held. `a2p_finish_registration` releases it
  and writes the registration status and `shops.a2p_status` in one transaction.
- R3: before creating a campaign, the messaging service's existing Usa2p
  campaigns are listed, and one found there is adopted.
- R5: a campaign-only rejection keeps the failed campaign and edits it in place
  (Usa2p update, all seven required fields; Twilio errors 30899, 30901, 30909).
  A refused edit is recorded; no second campaign is created.
- Migration `20261019120000_a2p_registration_claim.sql`: two columns and two
  functions executable by `service_role` only. Additive.
- Regression tests: `a2p-registration-recovery.int.test.ts` (the probes, now
  asserting the fix) and `twilio-a2p-campaign.test.ts` (wire contract with fetch
  faked). The existing suite's campaign-resubmission test now expects the edit.

Disposable `gradia-record-fresh` stack, reset from this branch's migrations.
Node 22.23.2 isolated runner:

- `a2p-registration-recovery` and `a2p-registration`: 14 of 14, first run.
- Unit: 1,588 passed, 4 skipped. Lint, types and offline build passed.
- Full `integration --fresh`: not completed. The stack stopped answering
  partway (ECONNREFUSED, seed `createUser` failures) and the Docker daemon
  stopped. Every failure was a connection or seed error, none an assertion.
  Rerun once Docker is back.

Limits: campaign edit via API is a Twilio beta; brand and campaign progress is
still pulled only by status checks (R6); `MessageSamples` is sent as a JSON
string in one form field, as before, to confirm on the first live run. No
Twilio call, shared migration, merge or activation.

[AI: claude-code] [DATE: 2026-10-19] [AREA: platform] [STATUS: review]
A2P registration slice 2: approved campaigns stay watched. Fixes findings R4
and R7 of the October 19 Twilio review, stacked on slice 1.

- R4: status checks keep re-reading `approved` and `suspended` registrations.
  `campaign_status` is mapped explicitly. VERIFIED opens texting; SUSPENDED sets
  `suspended`, FAILED `rejected`, and IN_PROGRESS, PENDING or anything unknown
  `campaign_pending`. All of these close the gate. A suspended registration
  can't be resubmitted; it reopens only when VERIFIED again.
- R7: every status change writes the registration and `shops.a2p_status`
  together (`a2p_finish_registration`). A verified check rewrites the gate,
  repairing a shop left `pending` by the old two-statement write.
- Migration `20261019140000_a2p_campaign_suspended.sql` widens both status
  checks. Gate reason, readiness reason `registration_suspended`, onboarding
  copy and the wizard say texting is paused and to contact support. Shown as
  "Needs a correction", because the handoff vocabulary has no suspended label;
  that wording is the release lane's call.
- No scheduler or cron. A suspension is noticed on the next webhook or check
  (R6).

Disposable `gradia-record-fresh` stack, reset from this branch (main's 98
migrations plus 20261019120000 and 20261019140000). Node 22.23.2 isolated runner:

- `a2p-registration-recovery` and `a2p-registration`: 19 of 19, first run.
- Full `integration --fresh`: 521 passed, 14 failed. The 14 failures are the
  baseline the number-ownership session measured on main's schema on the same
  stack (manager-notification 6, whisper-inbox 2, intake-identity 2,
  intake-vehicle 2, lead-qualification 1, customer-merge 1). Every Twilio and
  A2P file passed. This run covers slice 1's code too.
- Unit: 1,591 passed, 4 skipped. Lint, types and offline build passed.

No Twilio call, shared migration, merge or activation.
[AI: claude-code] [DATE: 2026-10-19] [AREA: platform] [STATUS: done]
Twilio review slice 3, number ownership and purchase (findings I1 and R8 in
`docs/release/TWILIO_REVIEW_AND_PROVIDER_CHECKLIST.md`), on
`claude/twilio-number-ownership` from main after #95. Gradia's master
(env) account now serves a business only when `TWILIO_PILOT_SHOP_NUMBERS`
lists that shop and number. #95's explicit-null refusals are kept; only the
`{}` fallback is narrowed. Migration `20261019130000` makes
`shops.twilio_phone_number` server-written (guard trigger like #93's). The
owner number form saves only the shop's Gradia number, its listed pilot
number, or a number on its own Twilio account, checked with those
credentials. `purchaseNumber` re-reads the stored number, adopts a number
already on the subaccount, writes only if none is stored, and meters once.
Added a cross-business inbound-isolation integration suite and a read-only
preflight, `scripts/preflight-twilio-number-ownership.sql`. No provider
calls, sends, shared migrations, activation, merge or deploy.
Unit 135 files, lint, types and build pass. integration --fresh on the disposable stack: 527 passed, 14 failed. Those 14 also fail on main's schema in 6 non-Twilio files; every Twilio suite passes.
[AI: claude-code] [DATE: 2026-10-19] [AREA: platform] [STATUS: done]
Twilio review slice 4, delivery status (finding I5), on
`claude/twilio-delivery-status` from main after #95. The status callback
now only moves `twilio_status` forward (queued < sent <
delivered/undelivered/failed), with a compare-and-swap on the status it
read. When terminal outcomes conflict (delivered vs undelivered/failed, in
either order), the first one stored is kept. The later one goes to
`metadata.twilio_status_conflict` for review, as documented in the route
and in `CHANNEL_PROVIDERS.md`. Review probe R5 is now a regression test. No
migration, provider calls, sends, merge or deploy. Existing rows are not
backfilled.
Unit 135 files, lint, types and build pass. integration --fresh on the disposable stack: 512 passed, 14 failed. Those 14 are the main-schema baseline in 6 non-Twilio files; every Twilio suite passes.

[AI: codex] [DATE: 2026-10-20] [AREA: platform] [STATUS: review]
Combined #96/#97/#98/#99/#100 in an isolated branch; preserved both appended work
logs and all conflicting tests. Reviewed trusted auth origin, registration leases,
atomic status checkpoints, number adoption/isolation and delivery conflicts.
See docs/release/OCT20_TELEPHONY_INTEGRATION.md for Cursor acceptance evidence,
remaining activation blockers and three-migration upgrade gate. No experimental
employee work included. Final combined CI is required before merge/deployment;
no provider activation, live calls or write unfreeze is authorized by this review.

[AI: claude-code] [DATE: 2026-10-20] [AREA: platform] [STATUS: done]
Number-lifecycle audit of uncertain provider outcomes on
`claude/twilio-number-release`, on main after #102 (which merged #98). Ran 16 scenarios against the
disposable database with a fake Twilio. On #98's head, 5 proved gaps:
- a second purchase while the first was still provisioning bought a second,
  billed number;
- a stray duplicate stayed on the subaccount after a release;
- the BYO provision path released the number after a failed save, which
  strands it or destroys a save that committed;
- BYO overwrote an already stored number.

Fixed:
- Migration `20261020120000` adds a per-business purchase claim (two
  nullable columns; existing rows unchanged).
- `purchaseNumber` and BYO provisioning take that claim before any provider
  call.
- Release frees every number on the business's subaccount.
- BYO provisioning adopts a number already on the owner's account, writes
  only if none is stored, and never releases after a failed save.

Lost or refused releases, release then re-buy, a disconnect mid-send, and
#95's explicit-null refusals with the pilot allowlist already held. They now
have tests. No provider calls, sends, shared migrations, merge or deploy.

[AI: claude-code] [DATE: 2026-10-20] [AREA: platform] [STATUS: review]
A2P evidence freshness, held reconciler and uncertain-outcome audit. These are
three stacked PRs on main `6d4c235`. Merge them in order: evidence, then
reconciler, then outcomes. Backend only; no Cursor UI files were touched.

- **Evidence** (`77f2eea`, migration `20261020100000`):
  - The send gate opens a Gradia number only when it is `approved` AND a VERIFIED
    campaign read is younger than `A2P_EVIDENCE_MAX_AGE_HOURS` (default 72,
    ceiling 168; missing means stale). A failed check never renews it.
  - Check outcomes are recorded apart from carrier states.
  - A guard stops owners setting `a2p_status = 'approved'` or forging evidence.
    The shops row policy allowed it before.
  - No backfill: approved shops are held until their first successful check
    (`scripts/preflight-a2p-evidence.sql`).
- **Reconciler** (`a730cae`, migration `20261020110000`):
  - `GET /api/internal/a2p-reconcile` is cron-secret guarded and off unless
    `A2P_RECONCILER_ENABLED=true`. It isn't in `vercel.json`.
  - It is bounded and takes each due row with a compare-and-swap, then the
    registration's claim and that shop's own subaccount.
  - Backoff runs from 5 minutes to a cap, and every interval is at most a
    quarter of the evidence age.
- **Outcomes** (`83a5ed8`):
  - The probes (`dfd7228`) reproduced a second brand and a second messaging
    service after a lost create response.
  - Both are now adopted from the subaccount's own lists.
  - Provider calls time out after 30 seconds, well inside the 15-minute lease.
  - The R9 partial TrustHub bundle is still rebuilt on retry. It's unbilled;
    that's a follow-up.

Disposable `gradia-record-fresh` stack, reset from each branch. Node 22.23.2
isolated runner:

- A2P suites: 36/36 on evidence, 43/43 on reconciler, 48/48 on outcomes.
- Full `integration --fresh` on outcomes: 563 passed, 14 failed. Main `6d4c235`:
  542 passed, the same 14 failed. Those are 6 non-Twilio files.
- Unit: 1,622, 1,627 and 1,630 passed. Lint, types and offline build passed on
  each.

No provider calls, purchases, sends, shared migrations, merge or activation.

[AI: claude-code] [DATE: 2026-10-21] [AREA: platform] [STATUS: review]
Diagnosed the "14 baseline" local integration failures, in the same six files
every run (manager-notification 6, whisper-inbox 2, intake-identity 2,
intake-vehicle 2, lead-qualification 1, customer-merge 1). They weren't defects.

CI's `scripts/test-stack.mjs` applies five test-only SQL fixtures from
`tests/sql/` after every reset: injected failures and a notification clock. The
local `gradia-record-fresh` procedure (`supabase db reset` directly) never
applied them. Missing helpers surfaced as `PGRST202`, for example
`test_notification_clock`.

Fix:

- The fixture list is now shared (`scripts/test-fixtures.mjs`), so CI's script
  and local resets can't drift. CI behavior is unchanged.
- A new `scripts/record-fresh-reset.mjs` resets the unlinked record-fresh stack
  and applies the fixtures.
- `eval/test-fixtures.test.ts` fails if a `tests/sql` file is left off the list.

Result: main `6d4c235` with fixtures, full integration `--fresh`: 53 of 53
files, 556 passed, 1 todo, 0 failed. Unit: 1,612 passed, 4 skipped. Lint passed.
Earlier entries citing "14 baseline failures" should be read as this missing
setup. No migration, provider call or shared database change.
[AI: claude-code] [DATE: 2026-10-21] [AREA: platform] [STATUS: done]
SMS status callbacks that arrive before the outbound interaction is saved, on
`claude/sms-callback-evidence` from main `6d4c235`. Previously the callback
was acknowledged and dropped, which was reproduced on main: 5 of 9 new tests
fail there.

- Migration `20261021100000` stores verified callbacks as shop-scoped
  evidence keyed by MessageSid.
- A trigger on `interactions` applies that evidence when any send path writes
  the row, using #99's rules mirrored in SQL. Both sides take one advisory
  lock.
- The route returns 5xx when storing fails.

Full integration with the test fixtures: 565 passed, 0 failed. No provider
calls, sends, shared DB, merge or deploy.
[AI: claude-code] [DATE: 2026-10-21] [AREA: platform] [STATUS: done]
Operator-visible terminal delivery conflicts on the existing delivery-review
authority, on `claude/sms-delivery-conflict-review` from main `6d4c235`.

- Migration `20261021110000` adds `list_delivery_conflicts`,
  `read_delivery_conflict` and an append-only, audited
  `record_delivery_conflict_resolution`. A conflicted message reads as
  `conflicting`, never `delivered`.
- The backend contract for Cursor is in
  `docs/architecture/DELIVERY_CONFLICT_REVIEW.md`, with `smsDeliveryState()`
  for other readers.
- No UI files changed. The interaction timeline still needs to adopt the
  helper.

Full integration with the test fixtures: 565 passed, 0 failed. No sends,
shared DB, merge or deploy.

[AI: claude-code] [DATE: 2026-10-21] [AREA: platform] [STATUS: review]
PR3, delivery lifecycle acceptance:
`eval/integration/delivery-lifecycle-acceptance.int.test.ts`. One business's
message runs end to end on the real disposable database:

1. intake;
2. qualification;
3. an owner-queued question with reply purpose;
4. manager or owner approval, sending exactly once;
5. a signed terminal callback arriving **before** the interaction is saved (kept
   and applied, #113);
6. a failed delivery, never resent;
7. cross-business signer misuse refused;
8. an uncertain send held across owner, manager and service retries, with no
   replacement queued;
9. contradictory delivered and undelivered results shown as `conflicting` on the
   delivery-review surface and resolved by the manager, with the revoked member
   refused (#114);
10. a STOP through the signed inbound route holding a queued send with zero
    transport.

Real: interactions, the SMS gate, the status and inbound routes, consent
keywords, approvals and delegated review. Faked: Twilio transport, the
classifier and drafter, and embeddings. No poller, reconciler or provider is
activated.

One wrong expectation was fixed in the test, not the product: after an
executed approval, a manager approval correctly returns `already_decided` and
sends nothing.

Cursor handoff: `docs/architecture/CURSOR_DELIVERY_STATUS_HANDOFF.md`. It
covers the actual delivery, review, conflict and readiness states with their
conditions, and flags `interaction-timeline.tsx` showing Delivered for a
conflicted text.

Depends on #112 (fixtures), #113 and #114.

Results:

- Lifecycle suite: 5 of 5, twice.
- Full integration `--fresh` with fixtures: 56 of 56 files, 579 passed,
  1 todo, 0 failed.
- Unit: 1,619 passed, 4 skipped.
- Lint, offline build, and types after the build passed.

No migration of its own, provider call, shared database change or send.

[AI: codex] [DATE: 2026-10-21] [AREA: operations] [STATUS: foundation]
Recorded the approved operations OS roadmap, lane ownership, release boundaries and
exact continuation steps in docs/roadmap/AGENTIC_OS_EXECUTION_PLAN.md. Added a pure,
unused pending-action queue projection: mixed-shop input fails closed; missing claim
evidence and terminal delivery conflicts remain unresolved; counts describe only the
loaded window; no payloads or execution paths. Not yet connected to an authorized
loader or UI. No migration/provider/shared-state changes. Isolated Node 22: 1,622 unit
passed, 4 skipped; full lint, types, offline build passed. Database integration is
still required when the authorized loader is added, and for the separate release batch.

[AI: codex] [DATE: 2026-10-21] [AREA: platform] [STATUS: done]
Finished the authorized pending-action operations loader on
`codex/operations-foundation` / draft PR #111. Migration `20261021120000` adds a
bounded read RPC over existing pending actions, sending claims and conflict evidence;
it returns no payloads or proof claims. Live membership is checked on every page.
Owners receive their shop only; managers are filtered by the existing
`approvals.messages` and `delivery.reconcile` grants; staff, revoked, foreign,
anonymous and sessionless service callers fail closed. The server-only owner loader
derives its shop from the authenticated request, and strict response validation makes
failed or inconsistent evidence unavailable rather than empty. No page uses it yet.
Disposable reset: 102 migrations through `20261021120000`; new integration 5/5.
Node 22.22.0: 1,626 unit passed / 4 skipped, lint/types/offline build passed. Full
integration reached 560 passed / 1 gateway-seed failure / 1 todo; the unrelated
booking file passed 13/13 on immediate rerun. No shared migration, UI, executor,
provider/cron activation, send, deploy, write unfreeze or public promotion.

[AI: codex] [DATE: 2026-10-22] [AREA: platform] [STATUS: done]
Extended draft PR #111's authorized operations read model across unresolved intake
without adding a task store or executor. The mixed-source cursor is stable, completed
sends cannot starve a page, linked workflow/action evidence groups as one work item,
and source provenance points only to existing permission-checking routes. Added a
server-observed deterministic brief contract with explicit unavailable and partial
coverage states, plus a manager loader that validates the requested workspace against
the signed-in `team_workspaces` result before the RPC rechecks live grants. Disposable
reset applied 103 migrations; the expanded real-session suite passed 8/8. Node
22.23.4: 1,630 unit passed / 4 skipped; lint, types and offline build passed. Full
integration reached 562 passed / 1 gateway-seed failure / 1 todo; the complete
unrelated callback file passed 16/16 on immediate rerun. No UI, source mutation,
shared database, provider/cron activity, send, deploy, write unfreeze or promotion.

[AI: cursor] [DATE: 2026-10-20] [AREA: platform] [STATUS: in-progress]
Onboarding copy and skippable welcome transition on
`cursor/onboarding-welcome-copy-fdbe`. Help step asks “What would you like
help with first?” Finish setup opens `/dashboard?welcome=1` with
“Welcome to Gradia, [business name].” Continue is immediate — no timer,
progress bar, or “everything is connected.” Particles respect reduced
motion. Handoff recorded in `docs/handoffs/CURSOR_UI_COPY_AND_MOTION_2026-10-20.md`.
Did not change dashboard review copy, inbox empty states, public pages,
actions, or send behavior. No merge or deploy.

[AI: cursor] [DATE: 2026-10-22] [AREA: platform] [STATUS: in-progress]
Rebased #101 onto current main (`6d4c235` / #102) and kept both appended
work logs. Retargeted the 2026-10-09 design-token lock so the wizard
still says “Step N of 3” and phone help still names +$29/month, now
through `STRINGS.pages.onboarding`. Added source locks for skip,
Escape, reduced motion, mobile chrome, and onboarding error recovery —
fixture checks, not signed-in browser acceptance. No disposable
Supabase in this environment. No merge, deploy, permission change, or
provider activation.

[AI: cursor] [DATE: 2026-10-22] [AREA: platform] [STATUS: in-progress]
Rebased #103, #104, #105 and #106 onto current main and kept both
appended work logs. Local copy tests passed on each rebased branch.
Signed-in onboarding/welcome browser acceptance is still blocked here:
no Docker, no Supabase CLI, no `.env.local`, and no disposable
`gradia-isolated-tests` stack. Skip, Escape, reduced motion, mobile
chrome, and error recovery are locked as source/fixture checks on #101,
not as Chrome sessions.

[AI: cursor] [DATE: 2026-10-22] [AREA: marketing] [STATUS: blocked]
Audited `trygradia-max/Gradia-Web-Cursor` `site-v2` against the October
20 copy brief. Prepared `cursor/marketing-copy-audit-fdbe` locally
(commit `581ce59`): drop $20 / founding / July launch, replace trial
CTAs with Request pilot access, stop claiming live channels and
payments. Push and PR were refused — `cursor[bot]` has no write access
to that repo. Patch saved at
`/opt/cursor/artifacts/marketing-copy-audit-fdbe.patch`. Did not merge,
deploy, change backend permissions, or activate providers.

[AI: cursor] [DATE: 2026-10-20] [AREA: platform] [STATUS: done]
Dashboard review copy on `cursor/dashboard-review-copy-fdbe`. Home and
Approvals now say “3 replies need your review.” with a real count, or
“Nothing needs your review.” when the queue is empty. Channel line is
always “N of M channels connected” — it no longer says all channels are
live. Did not change onboarding, inbox, public pages, actions, or send
behavior. No merge or deploy.

[AI: cursor] [DATE: 2026-10-20] [AREA: platform] [STATUS: done]
Inbox empty copy on `cursor/inbox-empty-copy-fdbe`. A first-use inbox now
says “Your customer conversations will appear here.” Later empty pages
still say they have no visible conversations, and a failed load is still
not treated as empty. Did not change onboarding, dashboard, public pages,
actions, or send behavior. No merge or deploy.

[AI: cursor] [DATE: 2026-10-20] [AREA: platform] [STATUS: done]
Public-page copy on `cursor/public-pages-copy-fdbe`. Login and
`/how-it-works` no longer say every channel is live, drop “agentic”
and the $20 “no catch” line, and treat phone as optional. Payments and
invoices are named as not this product. Did not change billing
checkout, onboarding, or send behavior. No merge or deploy.

[AI: cursor] [DATE: 2026-10-20] [AREA: platform] [STATUS: done]
Remaining signed-in empty copy on `cursor/app-empty-copy-fdbe`. Customers
now say “Your customers will appear here.” Activity and Approvals empty
states are the same voice, without claiming live channels. Did not change
onboarding, dashboard counts, inbox, public pages, actions, or send
behavior. No merge or deploy.

[AI: codex] [DATE: 2026-10-23] [AREA: platform] [STATUS: in-progress]
Built the local-only `codex/oct23-local-candidate` from current main `6d4c235`,
combining Claude's dependency tips #107, #110 and #115, Codex #111, and
Cursor #101/#103/#104/#105/#106. The only merge conflicts were append-only
work-log entries; both sides were preserved. Hardened the operations queue's
equal-time pagination fixture against its fixed timestamp expiring and pushed
that isolated test change to #111 as `61034d2`. Node 22.23.4: 1,669 unit tests
passed / 4 skipped; lint, types and the offline Next 16.2.6 webpack production
build passed. The operations integration contract passed 8/8; affected Claude
conflict suites passed independently (delivery review 9/9, booking conflict
enforcement 6/6). The all-at-once local run remained infrastructure-unstable:
the best clean attempt reached 617/624 plus one todo before PostgREST temporarily
lost its database connection; affected files passed on rerun. The branch was then
pushed as draft PR #116 and both GitHub `checks` and the complete disposable
`integration` workflow passed on the combined tree. This is a private integration
candidate, not a release decision. Localhost `127.0.0.1:3101` uses only the
disposable `gradia-isolated-tests` stack and fictional seed data; provider
credentials, external sends, cron activation, deployment, write unfreeze and
public promotion remain off.

[AI: codex] [DATE: 2026-10-06] [AREA: platform] [STATUS: done]
Added the owner quick-reply Control Center check on `codex/human-sms-control-policy`.
An activated policy can refuse `sms.reply` before Twilio; no active policy
preserves the existing send. The owner does not get a second approval queue.
Consent and proof still apply after an allow. Node 22 unit suite: 1,125 passed,
four existing live skips. Touched-file lint passed. Voice, alerts, cron, granular
purposes, delegated manager approval, and per-read audit remain unfinished.
No migration, deployment, shared-database change, provider activation, or
production change was included.

[AI: codex] [DATE: 2026-11-02] [AREA: platform] [STATUS: in-progress]
Added the first durable scheduled-agent run lifecycle on
`codex/agent-run-lifecycle`: an atomic schedule-window claim, immutable agent
definition snapshot, worker lease, compare-and-swap completion, and a terminal
`unknown` state that requires reconciliation instead of automatic retry. The
run history UI now distinguishes running, completed, skipped, failed, and
unknown outcomes. Focused unit tests, TypeScript, lint, and migration checks
pass. The local disposable Auth service timed out while seeding the focused
integration test, so database concurrency and RLS proof remain a required CI
gate. No migration was applied outside the disposable local stack; no cron,
provider, deployment, or production write was activated.

[AI: codex] [DATE: 2026-11-03] [AREA: platform] [STATUS: in-progress]
Built the reviewed-memory control-plane slice on `codex/reviewed-agent-memory`.
New knowledge enters as an inert candidate; owner review and exact-revision
publication are separate actions. Published retrieval is revision-bound, same-name
contradictions become conflicted, instruction-like content is blocked from review,
revocation removes future retrieval, and a workspace memory revision invalidates
future run/cache scope. The Settings UI shows content and safety flags before
publication. The full migration chain applied on the disposable stack; reviewed
memory and tenant-boundary integration tests passed. Node 24 unit suite: 1,731
passed / 4 skipped; types, touched-file lint and the Next 16.2.6 webpack build
passed. One unrelated legacy tenant-isolation rerun received a transient local
PostgREST upstream response after seven assertions passed; required GitHub CI
remains the merge gate. No production migration, provider, cron, Stripe catalog or
deployment was activated.

[AI: codex] [DATE: 2026-11-03] [AREA: commercial] [STATUS: done]
Recorded founder approval of commercial catalog `2026-11-03.v1`: $199 Founder
Pilot, three billable operator seats, two active agents, 100 standard outcomes,
100 inbound voice minutes, $39 extra seats, explicit outcome/voice/SMS rates,
$100 default/$500 maximum overage cap and activation-triggered 14-day build/test
terms. Added a validated application catalog, provider/Stripe contribution-margin
model and deterministic network-free Stripe provisioning manifest that remains
explicitly disabled. Founder/Core estimates 84.4–86.8% planning and 71.9–74.2%
stress contribution margin; Growth and Scale remain blocked from provisioning until
pilot p95 outcome costs prove their roughly $0.23/$0.11 ceilings. Updated billing
copy to show approved terms while checkout continues to fail closed pending usage
settlement, cap enforcement, proration, Stripe reconciliation, tax/dunning decisions
and release acceptance. Added the exact Claude deep-internals handoff and refreshed
the Agentic OS merged-state map. Validation: 1,738 unit passed / 4 skipped; full
lint and TypeScript passed; Next 16.2.6 webpack production build passed. Default
Turbopack could not traverse the isolated worktree's external `node_modules` symlink;
no source error was reported. No Stripe object, charge, provider, cron, deployment,
shared database change, production write or public traffic was activated.

[AI: codex] [DATE: 2026-11-04] [AREA: product] [STATUS: done]
Recorded the founder-approved onboarding starting-point assessment and human-first
inbound Gradia Whisper Call Copilot in the five governing MVP documents and the
Agentic OS master build. The assessment uses immutable revisions, explicit units,
periods and owner-estimate/connected/Gradia-observed/derived/unknown evidence; it
shows response, booking, follow-up and operating-load measures without an opaque
efficiency score or invented ROI. Call Copilot keeps the human on the call, requires
the approved disclosed-consent path before any audio/model capture, extends existing
call/interaction records, and initially produces source-cited approval-required CRM
proposals. Outbound AI calls and silent capture remain Off. Added a PR-sized build
order from baseline persistence through definitions, lifecycle, call ingress,
extraction, Cursor UI, pilot integration and commercial settlement, plus Claude's
exact next five backend assignments and handback requirements. Unit suite: 1,738
passed / 4 skipped; `git diff --check` passed. Documentation does not create a
migration, activate providers/recording/cron/Stripe, change shared data, deploy,
lift production freezes or authorize public traffic.

[AI: codex] [DATE: 2026-11-04] [AREA: platform] [STATUS: done]
Audited quote/job capability boundaries for the Agent OS and added the exact Claude
startup package. The real quote engine, owner Quote Builder, approval-only voice
`create_quote` proposal, draft executor, public response/booking linkage and guarded
send paths already exist. The remaining product seam is a distinct `quote.create`
Control Center/definition tool shared by interactive Gradia, Call Copilot and
configured employees; create, send, discount and booking remain separate authorities
and current server pricing always wins. Recorded that the appointments-based job
lifecycle is lightweight MVP support, not a full technician/labor/parts/inspection/
invoice repair-order product. Added a fresh-worktree, copy-paste Claude prompt for
PR A only and queued quote integration as a later isolated assignment after durable
definitions/lifecycle. Unit suite: 1,738 passed / 4 skipped; `git diff --check`
passed. No application/schema/provider/shared-data/deployment change was made.

[AI: claude-code] [DATE: 2026-11-04] [AREA: platform] [STATUS: in-review]
PR A, onboarding baseline backend (branch `claude/onboarding-baseline-backend`, base
`39d7e17`). Migration `20261104120000_onboarding_baseline.sql` adds a finite,
immutable `baseline.v1` question catalog (bounded values, explicit units, distinct
`unknown`), immutable tenant-bound assessment revisions, one forward-only baseline
pointer plus append-only pointer events, an owner-editable draft with compare-and-set
versions, and append-only measurements (connected_evidence / gradia_observed /
derived / unknown, each with an exact window, source and formula version; written
only by the service role). Authority is derived from live membership in the database:
owner submits/supersedes; a manager with the new explicit `baseline.draft` grant
reads and drafts; staff, revoked, anonymous and cross-shop callers are denied. Tables
have no browser-role grants. Backend TypeScript: `src/lib/onboarding-baseline/*`
(catalog, validator mirroring the database, deterministic starting-point and
comparison DTOs, service) and `src/app/actions/onboarding-baseline.ts`. Failed reads
return `unavailable`/`forbidden`, never zeros; an owner-estimate baseline is
`reference_only` and unlike windows/definitions are `not_comparable`; no delta is a
percentage, saving or ROI. No UI, model, vendor, provider, cron, Stripe, shared-data or
deployment change. Validation: unit 1,752 passed / 4 skipped; types, lint and Next 16.2.6
webpack build passed; migration applied from zero on the disposable
`gradia-record-fresh` stack; focused integration 11/11. Full integration on that stack:
14 failures in 6 untouched files (customer-merge, intake-identity, intake-vehicle,
lead-qualification, manager-notification, whisper-inbox) that fail identically
without this migration, i.e. they predate it.

[AI: codex] [DATE: 2026-11-06] [AREA: agent-ui] [STATUS: done]
Fast-forwarded the founder's primary platform checkout by 342 commits to current
remote main while preserving untracked `GRADIA_START_HERE.md` and `continuity/`.
Audited and closed superseded draft PRs #52, #53, #85, #86, #90, #91 and #92 with
reconciliation notes; their branches/history remain recoverable. The Super Agent
stack was not merged because it creates parallel employee, research, browser and
memory stores that conflict with the governing one-Agent architecture, merged
durable lifecycle and reviewed memory. Confirmed the marketing repository already
ships the newer truthful pilot-recruitment redesign and contains none of the stale
$20, Founding 100 or July-launch claims. Restored `/agents` as the canonical Agent
OS home and navigation destination while leaving the legacy mutable workflow
builder gated off until immutable definitions and activation billing exist. No
provider, cron, shared-data, deployment or production-gate change was made. Full
unit validation passed (1,875 passed / 4 skipped), focused lint and TypeScript
passed, and the Next 16.2.6 webpack production build passed.

[AI: codex] [DATE: 2026-11-06] [AREA: commercial-billing] [STATUS: done]
Independently reviewed and merged Commercial Billing PR B (#132) after both GitHub
checks passed and the purpose-built membership-billing upgrade verifier passed on a
disposable stack. Reviewed daily distinct-operator seat arithmetic, period-level
half-up rounding, append-only corrections, atomic membership capture, tenant and
role authority, same-as-of previews, cascade behavior and fail-closed invoice totals;
no blocking findings. Prepared the isolated PR C worktree and Claude handoff for
sandbox-only Stripe platform customer/subscription state and a fail-closed Checkout
handoff at first agent activation. No Stripe mutation, live-mode activation, shared
database change, deployment or production billing action was performed.

[AI: claude-code] [DATE: 2026-11-06] [AREA: commercial-billing] [STATUS: in-review]
Commercial Billing PR C (branch `claude/stripe-subscription-checkout`, base `344d671`).
Sandbox/test mode only. Migration `20261106120000_commercial_billing_state.sql` adds
tenant-bound PLATFORM billing state separate from Connect: a mutable per-shop pointer
(`commercial_billing_accounts`), checkout attempts with immutable identity, forward-only status
and one in-flight attempt per shop, an append-only event trail that refuses URLs/keys, and
append-only subscription evidence (reviewed sources only, livemode CHECKed false). Writers are
service-role-only functions that re-verify a live owner of that shop in the database; browser roles
have no table or writer access. Only `commercial_subscription_apply_evidence` can make an account
active and nothing in application code calls it (signed webhook = PR E). Stripe adapter extended
(opt-in idempotency key + timeout; legacy callers unchanged) with a typed client: price by lookup key
`gradia_founder_pilot_2026_11_monthly` verified (usd, month, active, 19900, livemode false), one
platform Customer per shop, a bound subscription Checkout Session (no trial, one line item), session
replay by retrieval. Ambiguous outcomes -> reconciliation_required, never retried blindly. Activation
seam `authorizeAgentActivation` (src/lib/agent-os/activation.ts) wired into `setCustomAgentEnabled`
(the only persisted activation; drafts never request billing); it also now enforces the two-active-agent
limit, which previously existed only as a constant. Effect: enabling an agent is refused until PR E
supplies reviewed evidence (intended freeze). Not wired: `setVoiceLive`, future Agent OS definition
activation (documented in docs/architecture/COMMERCIAL_CHECKOUT_ACTIVATION.md). Caught and fixed during
testing: malformed `subscription_data` metadata keys, and a session-id pattern that admitted `cs_live_`.
Validation: types, lint, unit 1,967 passed / 4 skipped, plain and webpack builds passed; commercial
billing integration 61/61 with PR A + PR B integration 97/97 together; purpose-built upgrade verifier
PASS. Full disposable integration: 745 tests; failures confined to files unrelated to this change
(auth/PostgREST flakiness after a local Postgres crash that my probe caused and which self-recovered;
conflict-enforcement fails identically on the baseline schema). No real Stripe call, live key, shared
database, deployment or merge.

[AI: claude-code] [DATE: 2026-11-06] [AREA: commercial-billing] [STATUS: in-review]
Commercial Billing PR C review fixes (PR #134). (1) The approved `agents` Checkout return target now
resolves to the canonical `/agents` (PR #133), with a locking test; docs updated. (2) Atomic
two-active-agent entitlement: new migration `20261106130000_commercial_agent_activation.sql` adds
`commercial_agent_activate(shop, actor, agent)`, a service-role-only SECURITY DEFINER function that in one
transaction verifies a live owner of that exact shop, locks the tenant-bound agent then the shop's billing
account row, treats an already-active agent as a no-op, counts active agents itself (max 2), rechecks the
exact reviewed active evidence/catalog and enables only that agent. `authorizeAgentActivation` no longer takes
a count and `setCustomAgentEnabled` no longer reads a count or writes `enabled`. A guard trigger
(`custom_agents_activation_guard`) stops the owner's direct RLS update from enabling an agent around the
writer; disabling and drafts are unaffected. The existing-gate check still runs before billing/Checkout.
(3) A null/missing/unknown Stripe Checkout Session status is now an unreadable (ambiguous) response, never
"open", so no URL is returned. Added a real concurrency integration test (one active agent + two simultaneous
activations => exactly one succeeds, two active), writer authority/tenant tests, a status regression test, and
extended `scripts/verify-commercial-billing-migration.py` to apply both migrations and prove the activation
writer. No real Stripe call, live key, shared data, deployment or merge.
[AI: codex] [DATE: 2026-11-07] [AREA: agent-os] [STATUS: done]
Prepared the isolated Claude Build 1 lane for immutable Gradia Agent definition
revisions and one atomic active pointer on the existing `custom_agents` identity.
The handoff requires exact server-loaded policy, reviewed-memory, connector,
evaluation, budget and Founder Pilot subscription evidence; atomic composition with
the merged commercial activation gate; tenant/role/concurrency/rollback proofs; and
the minimal DTO for Cursor's seven-step builder. It forbids a second agent schema,
runtime, memory store, policy engine, executor or billing gate. No application,
schema, provider, Stripe, shared-data, deployment or production change was made.
[AI: claude-code] [DATE: 2026-11-07] [AREA: agent-os] [STATUS: in-review]
Build 1: immutable Gradia Agent definition revisions + one atomic active pointer per existing `custom_agents`
identity (branch `claude/agent-definition-revisions`, base `ca629da`). Migration
`20261107120000_agent_definition_revisions.sql` adds `agent_definition_state` (the only mutable row: lifecycle
draft/active/paused/blocked + pointer), immutable `agent_definition_revisions` (database-assigned gapless numbers,
lineage, database-computed hash, always stored as `draft`), immutable `agent_definition_memory_pins` (exact reviewed
memory revision per selected source), append-only `agent_definition_evaluations` (exact revision + hash, trusted
source only) and append-only `agent_definition_events`. Commands are service-role-only SECURITY DEFINER and re-verify
a live owner of the exact shop (manager/staff/revoked/cross-shop/unknown/browser refused; managers read-only because no
`agent.configure` capability exists). `agent_definition_activate` rechecks hash/schema/pointer, the still-current active
policy revision, every memory pin, readiness, limits and the newest exact-revision evaluation under the agent row lock,
then calls the merged `commercial_agent_activate` in the SAME transaction (entitlement, two-agent cap, the only
`enabled` write) and only then moves the pointer; commercial_agent_activate is unchanged. Re-declared (strengthened /
one check added): `custom_agents_activation_guard` (governed agents can be enabled only inside definition activation,
any role) and `claim_scheduled_agent_run` (governed agent not active -> `agent_unavailable`; legacy unchanged). A
trigger pauses the pointer when a governed active agent is disabled by any path. Legacy agents are not backfilled
(`legacy_unversioned`); an enabled legacy agent cannot be given a definition until turned off. Application:
`src/lib/agent-os/definition-store.ts` (writers, server-side evidence loaders, eligibility, DTO readers),
`definition-dto.ts` (finite `ACTIVATION_BLOCKERS`, DTO types), session-derived actions in
`src/app/actions/agent-definitions.ts` (evaluation writer deliberately has no action), and the activation billing
handoff extracted unchanged from `authorizeAgentActivation` into `resolveBlockedActivation`. Legacy
`setCustomAgentEnabled(true)` now returns a typed refusal for governed agents. Doc:
`docs/architecture/AGENT_DEFINITION_REVISIONS.md`. Validation: types, lint, unit 2,028 passed / 4 skipped (166 files),
plain and webpack builds pass; `eval/integration/agent-definition-revisions.int.test.ts` 30/30 on the
`gradia-isolated-tests` stack and on `gradia-record-fresh` (five post-baseline migrations applied in order; `supabase
db reset` is blocked in this environment); touched-code integration suites pass (commercial-billing 70/70, agent-run-
lifecycle, reviewed-memory, control-execution, control-policy-drafts, agent-capture, agent-records, commercial-usage,
membership-billing, mcp-*); purpose-built `scripts/verify-agent-definition-migration.py` PASS (real-SQL upgrade from
current main in a rolled-back transaction; no existing row rewritten; injected-failure rollback in both directions).
Full 69-file integration run on a loaded host: 638 passed / 49 failed; failures are fixture/infra (GoTrue createUser/
sign-in, statement timeouts, injected-failure helpers missing on the fresh stack) and a no-migration baseline reproduces
the deterministic ones. Known limits: no trusted evaluator yet (fixtures only), Founder Pilot evidence still has no
production producer (PR E), governed runs gate on lifecycle only (runtime still executes the legacy config recipe).
No Stripe call, provider call, live send, cron, shared data, deployment or merge.

## 2026-11-07 - [Claude Code] PR #135 review corrections (agent definition revisions)

Addressed the three blocking Codex findings. (1) Agents home no longer aggregates over a fixed
500-row window: last confirmed run is an exact per-agent query, needs-review pages through every
approval-producing run, and any incomplete read is `unavailable`/`null`, never none/zero. (2)
Activation is bound to a database-computed connector evidence fingerprint
(`agent_definition_connector_fingerprint`) rechecked under row locks in `agent_definition_activate`
(new `p_connector_fingerprint`, new `connector_stale` blocker; the unreleased migration was edited in
place). (3) Removed the trailing blank line (`git diff --check` clean). Added >500-row unit
regressions (`eval/agent-definition-home-aggregation.test.ts`), a stale/racing connector integration
test, and verifier probes. No authority, table or billing changes beyond the one function signature.
[AI: codex] [DATE: 2026-11-09] [AREA: docs] [STATUS: done]
Prepared the isolated Claude Build 2 lane for the canonical `/agents` home,
resumable seven-step immutable-definition builder, agent detail and revision pages.
The handoff binds UI behavior to merged PR #135 DTOs/actions, requires honest
forbidden/unavailable/evaluation/billing states, exact save replay, owner-only
identity and lifecycle controls, responsive accessibility and reconciliation of
useful Cursor polish without importing its experimental schema. It explicitly
forbids a second runtime/policy/memory/billing system, fake test evidence, provider
calls, migrations, shared data, deployment or production changes. No application
or external-system mutation occurred.

## 2026-11-09 - [Claude Code] Agent builder and configuration UI (Build 2)

Implemented the Agent OS home, the resumable seven-step definition builder, the agent detail page and the
immutable revision page, wired only to the merged Build 1 actions/DTOs. Replaced the two `/agents` aliases of the
legacy receptionist pages (the legacy `/receptionist` routes and the gated workflow builder are untouched).
Application seam additions only: `createGradiaAgentIdentity` (disabled identity, owner-only, session-derived),
`getSelectableMemory` (read-only reviewed-memory catalog; no bodies), and `expectedLatestRevision` on
`saveAgentDefinitionRevision` so a stale tab conflicts instead of silently becoming the latest. Extracted the pure
definition schema to `definition-schema.ts` for client validation. No migration, evaluator, executor, provider
call, cron, shared-data write or production-gate change. The Test step states the runner is unavailable; no
evaluation evidence is created. Runs still execute legacy `config` (documented in the UI and
`docs/architecture/AGENT_DEFINITION_REVISIONS.md`). Tests: 3 new unit files + a concurrency file (113 + 7 tests),
a real-database integration file, and the updated production-surfaces lock. Signed-in browser checks ran against
the disposable local stack only. Next dependency: the trusted evaluator and lifecycle/runtime revision binding.

## 2026-11-10 - [Claude Code] PR #136 review corrections (atomic expected-latest, guarded builder links)
Codex blocking review. (1) Expected-latest moved into the RPC: migration `20261110120000_agent_definition_atomic_expected_latest.sql`
replaces `agent_definition_create_revision` with a 7-argument version that compares `p_expected_latest` after the
exact-request replay check and under the agent/state locks; the store no longer pre-reads. A real concurrent
integration test (4 racers, 6 rounds, plus a first-save race) proves exactly one revision per round and an unbroken
lineage; replay with a stale view still replays and a changed replay still conflicts. (2) Every link that can leave
the builder (header, Settings, Control Center, Check connections, blocker action links, View agent) is a
`GuardedLink` that opens the unsaved-change dialog when dirty (new-tab clicks are left alone); blocker "Go to
<step>" actions move between steps in place and keep edits. Added jsdom + Testing Library as devDependencies and a
DOM interaction test (8 cases; 6 fail with the guard disabled). No evaluator, executor, provider call, cron or
production-gate change; migration applied only to the disposable local stack.

## 2026-11-10 - [Claude Code] Security fix: Aurinko OAuth `next` cookie injection and open redirect (audit finding #1)
Fixed only confirmed finding #1 of the run-1 security audit. `?next` on `/api/aurinko/auth/start` was accepted with
`startsWith("/") && !startsWith("//")` (so `/\evil.example` and `/</script>...` passed), stored in a cookie, and the
callback interpolated it into the inline script of `finishOauth` with plain `JSON.stringify`. Defence in depth: new
`src/lib/safe-internal-path.ts` (strict allowlist, decoded-form checks up to three passes, dot segments, length cap)
is applied at start, again after reading the cookie in the callback, and again inside `finishOauth`; `finishOauth` now
escapes `<`, `>`, `&`, U+2028/U+2029 for script embedding and sends a nonce-only script CSP, `nosniff` and `no-store`;
start clears a stale next cookie when the value is missing or rejected, and the callback consumes both one-shot
cookies before any early return so every exit path clears them. The shared `finishOauth` hardening also covers the
Jobber callback, whose destinations are static `/settings?...` strings (no behavior change). Tests:
`eval/aurinko-oauth-next.test.ts` (246 cases; runs the emitted script in a stub browser for popup and full-page flows).
Non-goals: findings #2-#10, `src/app/auth/callback/route.ts` (own validator, untouched), no migration, provider call,
Supabase/Vercel change, secret rotation, deployment or merge.

## 2026-11-10 - [Claude Code] Security fix: protected `shops` columns (audit findings #2, #5, #8)
[AI: claude-code] [DATE: 2026-11-10] [AREA: platform] [STATUS: done]
One root cause: `shops_insert_own`/`shops_update_own` let an owner write any column of their own `public.shops` row.
Migration `20261110130000_shops_protected_columns_guard.sql` adds a SECURITY INVOKER `BEFORE INSERT OR UPDATE` guard
(same pattern as the texting-number and BYO guards). `authenticated`/`anon` are refused (42501, DETAIL `server_written`,
HINT = column) on UPDATE for plan, voice_addon, voice_addon_ended_at, stripe_subscription_id, credit_period_start,
stripe_account_id, stripe_charges_enabled, voice_minutes_budget, gradia_number_e164, gradia_number_sid,
twilio_subaccount_sid, twilio_subaccount_token_enc, number_purchase_claim and number_purchase_claimed_at, and for
`vapi_stale` only on true -> false (owner actions still raise it via markVoiceStale). On INSERT every protected column
must equal its default. service_role, SECURITY DEFINER functions and migrations are unaffected; no existing row is
touched. Owner-session writers moved to the service client after `requireShop()`/`getOptionalShop()` (shop id still
comes from the owner session): `stripe-connect.ts`, the two `/api/stripe/connect/*` routes, `disconnectStripe`,
`saveVoiceMinutesBudget`; the reviewed service-client importer list in `eval/tenant-scoping.test.ts` is updated.
`credit_limit` (the owner's own auto-top-up ceiling) stays owner-writable. Tests:
`eval/integration/shops-protected-columns.int.test.ts` (58, real Postgres; fails with the trigger disabled) and
`scripts/verify-shops-protected-columns-migration.py` (real-SQL upgrade in a rolled-back transaction). Non-goals:
findings #1, #3, #4, #6, #7, #9, #10; other server-controlled shops columns outside those findings (vapi_assistant_id,
voice_live, vapi_server_secret_enc); no deploy, shared or production Supabase change, provider call or merge.

[AI: claude-code] [DATE: 2026-11-15] [AREA: platform] [STATUS: done]
Security fix: `a2p_registrations` is now server-written (run-1 audit, NEEDS-VALIDATION item; branch
`claude/security-fix-a2p-registration-state`, based on main `c71035f`). Root cause: the policy was `FOR ALL ... WITH CHECK (owner)` and
`authenticated`/`anon` held table-wide write grants, so a signed-in owner could, through PostgREST, rewrite status, every provider SID,
the claim lease, evidence timestamps and attempt counters on their own row, delete it, or insert a forged one. `startA2pRegistration`
trusts that row, so resetting `approved`/`suspended`/`*_pending` to `draft` re-entered provider registration through trusted service code.
Reproduced first, with a real authenticated owner JWT on the disposable stack: UPDATE reset status to draft and cleared every SID,
DELETE removed the row, INSERT stored a forged approved row with a fake brand SID (all HTTP success); cross-shop writes were already
blocked by RLS. Migration `20261114120000_a2p_registrations_server_written.sql` (the existing untracked draft, kept byte-identical): owner
SELECT-only policy, INSERT/UPDATE/DELETE/TRUNCATE revoked from `authenticated`/`anon`, and a guard trigger refusing any write by those
roles (42501, DETAIL `server_written`). After it, the same three writes return 42501 and rows are unchanged. No application code change:
no owner-session code writes the table; `service_role` writers (telephony-provider, reconciler, claim/finish RPCs) are unaffected. Tests:
the draft's structural lock `eval/a2p-registrations-grants.test.ts` and integration file (extended here with rejected-row tampering,
service_role claim/checkpoint/finish including the shop-gate write and browser-role RPC refusal, and an owner deleting their own shop
cascading the row). Integration file: 6 of 7 failed before the migration, 10 of 10 pass after. Also verified: the guard alone still
refuses owner writes with grants and a permissive policy deliberately re-opened (rolled-back transaction); an in-place upgrade over five
seeded rows in varied states left them byte-identical (md5); all 121 migrations apply from zero. Gates on Node 24.15.0 (no Node 22 on
this machine), isolated runner, `gradia-isolated-tests` stack rebuilt (its auth container had been dead two days; no other stack
touched): full integration 74 files / 902 passed / 1 todo; unit 178 files / 2,655 passed / 4 live skips; lint clean; offline webpack
build passed. Typecheck shows only 2 errors, both in `eval/agent-builder-navigation.test.tsx` (`@testing-library` absent from the shared
`node_modules` symlink; unrelated, as in the 2026-11-13 entry); the unit command exits non-zero for that same jsdom resolution. The
build logged webpack cache ENOSPC warnings: the host disk was at 99%. Twilio was mocked; no live/shared/production database, secret,
deploy or merge. Deliberately not done: the inert default `REFERENCES`/`TRIGGER` grants to `authenticated` were left (no DDL path).

## 2026-11-13 - [Claude Code] Security fix: voice caller identity binding (audit findings #4, #9, #10)
[AI: claude-code] [DATE: 2026-11-13] [AREA: platform] [STATUS: done]
One root cause: Vapi tool handlers used the model-supplied `phone` argument (preferred over the webhook caller ID) to
look up customers, history and appointments and as the target of staged leads, bookings, quotes, cancels and reschedules,
so a caller could talk the assistant into reading or staging against another customer. `callContextFrom` also fell back to
`call.phoneNumber.number` (the shop's own dialed line) when no caller ID was sent. New `src/lib/voice-caller-identity.ts`:
every customer-bound tool (lookup_customer_history, cancel/reschedule_appointment, propose_booking, propose_quote,
capture_lead) is bound to the normalized `call.customer.number` via `bindCaller()`; a supplied phone (any alias key) may
only agree with it (strict E.164 or a bare 10-digit NANP form for a +1 caller; no country guessing). Missing/blocked
caller ID or a mismatch returns one uniform `CALLER_IDENTITY_REFUSAL` for every tool and reason, reads and stages nothing,
and logs tool/reason/call id only (no phone numbers). The shop-line fallback is removed. `phone` is removed from all tool
schemas; handlers still ignore/compare it for assistants not yet re-synced. Staged payloads carry
`caller_identity {source, verified_phone, supplied_phone: matched|not_supplied, call_id}` (a mismatch is never staged, so
it never appears on a proposal) and `phone` is always the caller ID; decision-log inputs gain `caller_id_verified`.
Appointment lookup now uses shop-scoped canonical-phone matching (`findCustomerByChannel`). Approvals card + detail page
show a `CallerIdentityNote`: verified, "phone edited since the call", or "caller ID not recorded" (legacy cards).
Tests: `eval/voice-caller-identity.test.ts` (107; 60 fail on the pre-fix handlers) and two existing suites updated to
supply an authenticated caller ID. Approval requirements, ALWAYS_HITL, consent and executors untouched. Non-goals:
findings #1-#3, #5-#8; end-of-call transcript/customer resolution (still falls back to `phoneNumber.number`); the shared
env-global legacy webhook secret; voice prompt wording (evals gate prompt changes); caller-ID spoofing at the carrier
level; no migration, Vapi/Twilio call, assistant re-sync, deploy, shared-data change or merge. Existing assistants keep
the old schema until their next sync; the handlers are safe either way.

## 2026-11-13 - [Claude Code] Security fix: voice test call entitlement, budget, rate and destination ownership (audit finding #6)
[AI: claude-code] [DATE: 2026-11-13] [AREA: platform] [STATUS: done]
Fixed only confirmed finding #6 of the run-1 security audit. `requestVoiceTestCall` accepted any `+1XXXXXXXXXX` from the
form and rang it through Vapi with no entitlement, remaining-minutes, rate or ownership proof. Read first: this log and the
five September 11 documents (outbound calls stay Off for the MVP; this is the owner launch-gate test of the inbound
receptionist, not outbound calling). There is no existing verified owner/member phone evidence in the repository
(`shops.phone`, `voice_config.escalation_phone` and the BYO attestation are owner-editable or owner-asserted; sign-in is
email OTP). The only trusted evidence is Supabase Auth's own `phone` + `phone_confirmed_at` on the signed-in user, set only
after an SMS code is confirmed, so the guard reads that and otherwise fails closed. No phone-verification flow was built
(none exists; building one would be live-provider work out of scope), so until an owner has a confirmed auth phone the card
says test calls are off and why.
New `src/lib/voice-test-call.ts` (`runVoiceTestCall`) is the only path to the provider. It requires, in order: owner of the
shop (re-read by id + owner_id, shop id from the session); `hasPackage2` (active plan + Voice add-on); saved assistant,
connected Vapi number, server-written Gradia number, not stale; the user's confirmed auth phone as the sole destination
(strict NANP; never the Gradia number; the action no longer takes a destination at all); remaining minutes with a new
fail-closed `voiceBudgetState(..., { failClosed: true })` option (the webhook keeps its fail-open read); then the atomic
claim `voice_test_call_claim` (migration `20261110140000_voice_test_call_claims.sql`: shop row lock, in-DB entitlement
recheck, one in-flight attempt, 60 s minimum interval, 3/hour, 6/day, every attempt counts, service-role only, no phone
stored beyond the last four digits). Everything is re-read and re-evaluated after the claim, immediately before the call
(a changed phone, plan, add-on, stale flag or budget aborts the attempt). `startVoiceTestCall` now requires a branded
authorization only the guard can mint. UI: the free-text number box is gone; the card shows a masked verified number and a
"Call my verified phone" button, or the written reason (`getVoiceTestCallState`, read-only, same controls).
Tests: `eval/voice-test-call.test.ts` (48: arbitrary and unverified destinations, free/past_due/cancelled/exhausted shops,
fail-closed reads, replays, 5-way concurrency, hour/day caps, cross-tenant, post-claim races, UI state, structural locks;
the entitlement check removed makes 4 fail) and `eval/integration/voice-test-call.int.test.ts` (13, real Postgres: grants,
12-way concurrent claim admits one, interval, in-flight expiry, hour/day ceilings, in-DB entitlement, tenant scoping,
end-to-end with a mocked provider). `eval/tenant-scoping.test.ts` reviewed-importer list updated. Non-goals: other audit
findings; no phone-verification flow; no Vapi/Twilio/Supabase-production contact, deploy, provider configuration or price
change. Residual, out of scope: `vapi_assistant_id`, `vapi_phone_number_id`, `voice_live` and `voice_test_called_at` are
still owner-writable `shops` columns (not in the protected-columns guard), so the launch gate and the stored provider ids
remain owner-forgeable; the guard cannot prove the stored Vapi number id belongs to the shop.

## 2026-11-11 - [Claude Code] Trusted revision evaluation and durable runtime binding (Build 3)
[AI: claude-code] [DATE: 2026-11-14] [AREA: platform] [STATUS: done]
New branch `claude/agent-runtime-binding` from main `2cb6b20`. Adds a deterministic governance-contract
evaluator (pure suite + id-only orchestrator that writes only through the existing service-role evaluation
seam; one server action that only requests it; the Test step now runs it), and binds every governed
scheduled run, in the database and inside the claim transaction, to the exact active definition revision,
hash, policy revision, memory pins, newest passing evaluation and activation. Refusals (paused, blocked,
pointer-changed, stale policy/knowledge/memory, unevaluated or newest-failing evaluation, tampered
definition, wrong schedule, concurrency and daily limits) write no row. `assert_governed_run_current` and a
`binding_at_finish` record make a definition that moved mid-run visible. Legacy agents keep their exact
claim/finish behavior; manual and event runs refuse governed agents; the governed executor is OFF, so
governed windows are bound and finished as skipped. One migration; no deployment, provider, model call,
live send, cron or production-gate change. Details and limitations:
`docs/architecture/AGENT_DEFINITION_REVISIONS.md` (Build 3).
Reconciliation 2026-11-14: rebased onto `origin/main` `f4879a0` (kept the newer security entries, the
`20261110130000` shops guard migration and the Aurinko/SMS-consent fixes; the runtime-binding migration
`20261111120000` is byte-identical and still sorts last). Re-audited the claim, assert and finish functions, the
cron tick and the manual/event paths against the binding contract. One gap closed: an agent that becomes governed
between the tick's state read and its legacy claim received a bound claim and fell into the legacy parser; it is now
finished as `skipped` (`governed_during_tick`) without interpreting or running anything, with a regression test that
fails with the guard disabled. Checks on Node 24.15.0: `tsc --noEmit`, `eslint .`, unit 2,448 passed / 4 skipped,
`next build` all clean. NOT re-run after the rebase: the real-Postgres integration suites, because the local Docker
VM is saturated (58 containers) and the disposable stack would not start; the pre-rebase result (29/29) stands and the
migration did not change. No deployment, provider call, shared-data or production change.

## 2026-11-14 - [Claude Code] Security fix: spreadsheet formula injection in CSV exports (audit finding #7)
[AI: claude-code] [DATE: 2026-11-14] [AREA: platform] [STATUS: done]
Fixed only confirmed finding #7 of the run-1 security audit. Both user-downloadable CSV paths hand-rolled quoting and
passed externally sourced text (inbound SMS/email `conversations.content`, public-form and imported customer/vehicle/lead
fields, notes, import `subject`/`drop_reason`) straight into cells, so `=`, `+`, `-`, `@` payloads ran as formulas in
Excel/Sheets/LibreOffice. New `src/lib/csv.ts` (`csvCell`, `csvRow`, `neutralizeFormula`): after skipping leading
whitespace, C0/C1 controls, zero-width/bidi characters and BOM it apostrophe-prefixes cells starting with `= + - @`
(and fullwidth look-alikes); cells starting with tab/CR/LF are prefixed too; then RFC 4180 quoting (now also quotes CR).
Plain numbers and digits-only strings (`+15551234567`, `-5`) are left alone; `+1+1`, `-1e3` and `+1 (555)...` are not.
Applied at the two export boundaries only: `rowsToCsv` in `src/lib/export-data.ts` (GET `/api/export`, all five
entities, header row included) and `buildErrorReportCsv` in `src/lib/recovery/review.ts` (import error report
download). DB rows, the JSON export and in-memory row objects are unchanged. Tests: `eval/csv.test.ts` (direct
formulas, whitespace/control/Unicode bypasses, quoting, ordinary values, both export boundaries, plus a source scan
that fails if another CSV quote-doubler appears in `src/`). Non-goals: findings #1-#6, #8-#10, HTML escaping, JSON
export, import/parse side; no migration, deploy, provider call or shared-data change.

[AI: claude-code] [DATE: 2026-11-15] [AREA: platform] [STATUS: in-progress]
Commercial Billing PR D (`claude/commercial-billing-settlement`, base `1ce68de`): reviewed Stripe event mapping, deterministic
settlement of one closed window and a settlement preview. Sandbox/test mode only; the PR is open for review and is not merged.
Migration `20261115130000_commercial_settlement.sql` adds an immutable settlement header (tenant, exact half-open UTC window of
28-31 UTC-midnight days, fixed evidence instant, database-recomputed evidence digest, document digest, settled totals), immutable
lines carrying a forward-only delivery outbox (`pending -> in_flight -> delivered | rejected | unknown`, write-once claim token,
120 s stale claim becomes `unknown`) and append-only events that refuse URLs and key-shaped text. Writers are service-role only;
`begin` must name a live owner of that exact shop; claim/record are bound to (shop, settlement, line); browser roles have no table or
writer access; owners read through authority-checked functions. The database rechecks authority, closedness, complete membership
coverage, a bound platform customer, that the evidence is still exactly the evidence read, arithmetic invariants (totals, cap, each
delivery equals the settled charge or quantity) and refuses overlap and changed replay. Pricing is NOT reimplemented:
`assembleCommercialPeriodPreview` (extracted from the PR A/B readers, behavior unchanged) is the one assembly, and only an `ok`
preview with an available invoice total can settle. `REVIEWED_SETTLEMENT_METER_MAPPING` ships UNPROVISIONED (every event name null),
so settlement fails closed with `settlement_mapping_unprovisioned`; no meter, event name, lookup key, tax, discount, trial or credit
was invented. The proposed value basis (outcomes = billed quantity; voice, SMS, seat = charge cents) needs founder confirmation at
provisioning. Nothing retries an `unknown` or `rejected` line, and nothing marks an invoice paid or a subscription active.
Validation: unit 30/30 for the new file and 2,679 passed / 4 skipped across 178 files (one environment error: `jsdom` is absent from
the symlinked `node_modules`, so `eval/agent-builder-navigation.test.tsx` cannot start; unrelated); integration 33/33 on the
disposable `gradia-isolated-tests` stack plus PR A (21), PR B (15) and PR C (70) suites re-run green; upgrade verifier PASS (and shown
to fail when an expectation is mutated); focused eslint and `tsc --noEmit` clean apart from the missing `@testing-library` types;
`next build --webpack` passes (the default Turbopack build refuses the symlinked `node_modules`, an environment limit). The full
69-file integration suite was NOT run. No Stripe call, Dashboard object, live key, deploy, shared Supabase change or merge.
Not done and owned later: sandbox meter provisioning and the reviewed commit that names them, Stripe API version check for
`/v1/billing/meter_events`, period alignment with the subscription (PR E/F), signed adjustments for late evidence, reconciliation of
`unknown`/`rejected` lines (PR E), UI. Details: `docs/architecture/COMMERCIAL_SETTLEMENT.md`, handoff
`docs/handoffs/COMMERCIAL_BILLING_PR_D_RESUME.md`.

## 2026-11-15 - [Codex] Controlled-pilot and full-launch readiness assessment
[AI: codex] [DATE: 2026-11-15] [AREA: platform] [STATUS: assessed]
Reviewed current `origin/main` at `c71035f`, the five September 11 governing documents, the November 4
production-readiness/build-order documents, current open PR inventory and active A2P security work. No open PRs were
present at assessment time. Controlled pilot remains gated by completing and reviewing the A2P registration-state fix,
an exact-commit release verification, private signed-in desktop/mobile acceptance, production migration/deploy evidence,
and independently authorized SMS/website/Meta provider activation for named accounts. Broad self-serve launch additionally
requires the remaining commercial billing sequence (usage settlement/meters, signed webhooks, dunning/refunds/portal and
full Stripe sandbox acceptance), production security/operations evidence, and the full five-channel acceptance gate.
No production deploy, provider activation, shared-data change or release-gate removal occurred in this assessment.

## 2026-11-15 - [Codex] Go-to-market and sales master
[AI: codex] [DATE: 2026-11-15] [AREA: marketing] [STATUS: done]
Created `docs/marketing/GRADIA_GTM_SALES_MASTER.md`, an evidence-grounded founder and marketing-agent playbook based on
current governing documents, approved pricing and merged `main` at `c71035f`. It covers category and positioning,
problems, ICP/anti-ICP, personas and jobs, an honest feature-availability matrix, offer/pricing, funnel and website copy,
sales stages, discovery/qualification, demo and objection handling, pilot/onboarding, case-study evidence, outreach,
content, a 30/60/90 plan, metrics, claim/privacy guardrails and an execution handoff. It makes no customer-result,
production-availability, legal/compliance or unsupported competitor claim. No application code, provider, billing,
deployment, shared data or production state changed.

[AI: claude-code] [DATE: 2026-11-16] [AREA: platform] [STATUS: done]
Commercial Billing PR D (#147) reconciled with `origin/main` `b3694ce` after PR #146 merged. #146's
`20261115120000_shops_voice_columns_guard.sql` collided with this branch's `20261115120000_commercial_settlement.sql`
(same version). Only the settlement migration was renamed, to `20261115130000_commercial_settlement.sql` (`git mv`, SQL body
byte-identical); the guard keeps `20261115120000`. Updated every exact reference: `scripts/verify-commercial-settlement-migration.py`
(`NEW`), `docs/architecture/COMMERCIAL_SETTLEMENT.md`, `docs/handoffs/COMMERCIAL_BILLING_PR_D_RESUME.md` and the PR D entry above. The only
merge conflict was this log (both sides appended); both entries kept. History was brought up to date with a merge commit, nothing rewritten.
No pricing, meter value basis, partial-period, late-evidence, tax, dunning, cancellation, refund, credit, meter provisioning or Stripe
policy was invented or changed; the mapping is still unprovisioned. Results: fresh from-zero stack applied 123/123 migrations in order
(`…120000` guard then `…130000` settlement); upgrade verifiers for settlement and voice-columns PASS; integration 232/232
(settlement 33, commercial billing, commercial usage, shops voice and protected columns) on `gradia-isolated-tests`; unit 180 files, 2,701
passed / 4 skipped plus the same 1 `jsdom` environment error as before; `tsc --noEmit` and focused eslint clean; `next build --webpack` passes.
Full 69+-file integration suite NOT run. Not merged, no deploy, no Stripe call.

[AI: claude-code] [DATE: 2026-11-16] [AREA: docs] [STATUS: done]
Commercial Billing PR D (#147): recorded founder decisions received 2026-11-16 Pacific, documentation only. (1) Outcome meters use billed
quantity; voice, SMS and seat proration use settled charge cents (value basis approved as shipped). (2) Settlement periods are the exact
Stripe subscription periods beginning at first agent activation, not calendar months. (3) A settled period is never rewritten; late evidence
becomes a signed append-only adjustment on the next invoice, with human review for credits or refunds. Updated
`docs/architecture/COMMERCIAL_SETTLEMENT.md` (new "Founder decisions" section; proposal wording, limitation 2 and provisioning items revised),
`docs/handoffs/COMMERCIAL_BILLING_PR_D_RESUME.md` and the PR body. PR D remains fail-closed/unprovisioned; its UTC 28-31-day window is a
placeholder NOT authorized for sandbox settlement until PR E/F binds and validates the exact Stripe subscription period; adjustment
implementation is follow-on and was not started. No code, pricing, meter, Stripe call, shared/production data, deploy or merge.

[AI: claude-code] [DATE: 2026-11-16] [AREA: docs] [STATUS: done]
Post-pilot pricing and expansion proposal (`claude/post-pilot-pricing-strategy`): added
`docs/product/POST_PILOT_PRICING_AND_EXPANSION_2026-11-16.md` and a resume handoff
`docs/handoffs/POST_PILOT_PRICING_RESUME.md`. The proposal models an illustrative Core $299 / Growth $799 / Scale $1,999 /
Custom $3,000+ ladder, tests Lean/Balanced/Generous/Recommended included-usage scenarios against 80% target, 75% minimum and
65% stress contribution and a 70% variable voice/SMS margin (exact formulas, Stripe Billing 0.7% added to the catalog's
method), and covers seats, agent slots, outcome/lead/appointment/voice/SMS prices, onboarding, support/SLA, future location and
analytics items, discounts, annual terms, grandfathering, seven ethical in-product upsell moments, packaging principles,
enterprise/consulting guardrails, sales-comp principles, value proof, experiments, willingness-to-pay interviews and 16 founder
decisions. Provider and SaaS reference pricing was fetched 2026-11-16 from primary vendor pages (Vapi, Twilio, Stripe, Intercom,
Zendesk, Gorgias, Salesforce, HubSpot, Jobber, Smith.ai) and caveated as non-comparable; figures need human re-confirmation before external use.
Everything is PROPOSED, not approved or sellable; Founder Pilot ($199, catalog 2026-11-03.v1) stays the only approved catalog.
Findings worth knowing: the previously planned Growth/Scale rows fail the 65% stress gate; 70% voice margin at the high cost end needs
about $0.46/min; Scale passes stress by only 0.9 points. Documentation only: no code, migration, Stripe, provider, checkout,
sales page, deploy, shared-data or production change. Not merged.

[AI: claude-code] [DATE: 2026-11-16] [AREA: platform] [STATUS: done]
Commercial Billing PR E1 (`claude/commercial-billing-reconciliation`, sandbox/test mode only): signed PLATFORM Stripe webhook
reconciliation, subscription lifecycle evidence, safe lapse enforcement, an owner-only Customer Portal handoff, exact
subscription-period settlement binding and the signed-adjustment contract. New dedicated route `POST /api/stripe/commercial-webhook`
with its own secret (`GRADIA_COMMERCIAL_STRIPE_WEBHOOK_SECRET`; disabled unless test mode + a well-formed secret, refused if it equals the
Connect secret or a live-shaped key is present). The raw body is signature-verified before it is parsed; Connect envelopes, live
events and live/unmarked objects are refused with no database call. Migration `20261116140000_commercial_reconciliation.sql`: durable
receipt = replay claim written in the same transaction as the effect; tenant resolved only from the bound customer / known
subscription / own Checkout attempt (metadata is only a cross-check, a disagreement blocks the customer's own shop); the PR C
`commercial_subscription_apply_evidence` is extended in place (still the single truth) with deterministic ordering (older never
advances, same-instant severity rank, canceled terminal, duplicate subscription blocks in any order, sticky integrity reasons cleared
only by a reviewed reconciliation, signed `active` needs a verified period); checkout completion is never active. Append-only
provider facts (payment failure/success, cancellation, refund, credit note) change no state and trigger no refund, credit,
cancellation or retry. Lapse gate `commercial_execution_gate` wired before any claim or recipe work in the scheduled tick, "Run now"
and event recipes (no account = legacy, unchanged; non-active/uncertain blocks new work only, nothing deleted, disabled or revoked;
no grace). Owner-only Customer Portal action (database-verified live owner, exact bound customer, server-built allowlisted return URL,
URL host-validated and never stored or logged). Settlement begin/evidence (PR D functions replaced in place, ACLs unchanged) now
require the exact verified Stripe period with a complete chain to the subscription start; the UTC/28-31-day placeholder is gone; value
basis unchanged. Signed-adjustment contract (append-only tables + service-role propose/review/read; negative = credit, one human
decision, no applied state, nothing applies it). Tests: unit 22 (+30 updated), integration 48 new (+ PR C 70 and PR D 33 updated and
green), upgrade verifier `scripts/verify-commercial-reconciliation-migration.py` PASS (and fails when mutated). Doc:
`docs/architecture/COMMERCIAL_RECONCILIATION.md`; handoff `docs/handoffs/COMMERCIAL_BILLING_PR_E_RESUME.md`. Deliberately NOT done and
failing closed: tax, grace length, automatic dunning timing, refund eligibility/credit policy, partial-day seat proration for a period
not aligned to UTC midnight (PR B refuses it; founder decision needed), meter provisioning/event names, the API-version check for
meter events, resubscription, voice/SMS channel gating, polling reconciliation (PR F), any application of an approved adjustment. No
live Stripe, Dashboard mutation, shared Supabase, Vercel, production secret or data, deploy, pricing/package change or merge.

[AI: claude-code] [DATE: 2026-11-17] [AREA: platform] [STATUS: done]
Commercial Billing PR F1 (`claude/commercial-billing-sandbox-acceptance`, sandbox/test mode only): Founder Pilot sandbox acceptance slice.
Added a deterministic Stripe sandbox contract + read-only verifier (exact Product, base Price lookup key, six meters, six metered Prices, one
reviewed meter API version; refuses absent/duplicate/live/wrong currency/amount/interval/aggregation/API version; no object ids or secrets) and
`npm run billing:sandbox-acceptance` (offline by default, `--network` = GET only; READY or a finite blocker list; manual Dashboard steps listed,
never claimed done). Migration `20261117120000_commercial_sandbox_acceptance.sql` (adds objects only): dispatch/reconcile worklists, append-only
`commercial_delivery_reconciliations` (provider-reported evidence for `unknown` meter deliveries; never resends) and an outbox
`commercial_adjustment_applications` that carries ONLY human-approved signed adjustments (either sign) to Stripe as one pending invoice item each.
`settleCommercialPeriod` gained optional `deferDelivery`; meter sends use the reviewed API version. Pure invoice reconstruction proves meter
values x metered prices + base equal the settled total and never exceed base + seats + cap. Tests: unit 50 new, integration 23 new (operations
+ lifecycle acceptance against a faithful local Stripe fake with test clock, signed webhooks, failure/recovery/cancel, cap, finalization race),
upgrade verifier PASS (fails when mutated). Docs: `docs/architecture/COMMERCIAL_SANDBOX_ACCEPTANCE.md`, `docs/qa/COMMERCIAL_SANDBOX_ACCEPTANCE_RUNBOOK.md`,
handoff `docs/handoffs/COMMERCIAL_BILLING_PR_F_RESUME.md`. Deliberately NOT done: metered Prices on the subscription and the webhook item rule
(F2), a real Stripe test-clock run, any schedule for the workers, resend of unknown deliveries, polling reconciliation, seat partial-day
proration, grace/dunning, tax, refund eligibility, resubscription, voice/SMS gating, reviewer role/UI; meter names/API version are a proposal
awaiting founder confirmation and the settlement mapping stays unprovisioned. No live Stripe, Dashboard mutation, shared Supabase, Vercel,
production secret or data, deploy, public pricing UI or merge.

[AI: claude-code] [DATE: 2026-11-18] [AREA: platform] [STATUS: done]
Onboarding baseline customer experience (`claude/onboarding-baseline-ui`, base `536bb6b`): the resumable Starting point quiz and
evidence-labelled report over the already-merged baseline backend; no schema, billing, provider, model, deploy or production change.
Baseline actions are now session-derived (no shop id, role, period or evidence from the client; strict schemas; period = 90 days
ending yesterday UTC computed on the server; owner first, else a manager holding `baseline.draft`); the database still decides
authority. The `ready` DTO gained an additive `answers` field so an update starts from the current revision. New canonical route
`/starting-point` (report, `?revise=1` update), a wizard step after the business profile (stable persisted ids, display order
`WIZARD_STEP_ORDER`; `saveShop` persists step 4), a status card on Home and in Settings, and a notice on the Agents home; no sidebar
item. Resume uses the existing server draft with compare-and-set versions (nothing in browser storage; "saved" only after the server
confirms; conflict asks for a reload). 24 approved questions in five pages plus review, explicit "I'm not sure" (unknown) versus blank
versus typed 0, shared catalog validator, written loading/error/permission-denied/already-completed/revision states. Report shows four
sections with Owner estimate / Connected / Observed by Gradia labels, exact period, revision and question-set version; no ROI,
savings, score or causal claim. Validation: unit 192 files / 3,076 passed / 4 skipped; lint, `tsc --noEmit`, `next build` clean;
focused integration (baseline + onboarding-progress) 14/14 on the disposable `gradia-isolated-tests` stack; headless layout check at
390px and 1280px. Deliberately NOT done: evidence-attachment UI, day-30 comparison UI, workspace selector for multi-shop managers,
signed-in human acceptance, deploy, merge. Details: `docs/handoffs/ONBOARDING_BASELINE_UI_RESUME.md`.

[AI: claude-code] [DATE: 2026-11-18] [AREA: platform] [STATUS: done]
Signed-in launch acceptance, local fixture only (`claude/signed-in-launch-acceptance`, base `763cd88`): a real-browser pass (Chrome, 1280px and
390px) over a production build of this branch against its own disposable Supabase stack (126/126 migrations, unique ports; the shared stacks were
not touched). Personas: new owner through real onboarding, manager with and without delegated grants, staff, a second shop owner, a manager of one
shop who owns another, anonymous. Covered and passing: onboarding wizard with the Starting point quiz (typed 0 versus "I'm not sure" versus blank,
validation, save/resume across reload, review, submit, evidence-labelled report), `/agents` landing, seven-step builder, immutable revisions, a
governance evaluation, activation blocked by billing and missing Control Center policy, reviewed memory candidate -> reviewed -> published and pinned
in the builder, `/control-center`, owner and delegated approvals (Drop verified, Send not exercised), `/billing` blocked state, owner/manager/staff
route authority, cross-shop isolation on 12 direct URLs, workspace switching, keyboard order/focus/names, axe wcag2a/aa and horizontal overflow.
Four blockers were reproduced and fixed, each with a regression test: (B1) signed-out deep links to `/agents /approvals /customers /billing
/control-center /starting-point /team /conversations /activity` lost the return path (and the original query was copied onto `/login`): the proxy
gate now lists every signed-in route with segment-boundary matching, and a test fails when a new `page.tsx` is neither public nor gated; (B2) staff and
managers without a queue grant saw a permanent "Work status could not be verified" error on their Team home: a role with no queue now gets no brief
(`null`), while failed reads and unmatched workspaces stay `unavailable`; (B3) topbar controls overlapped between 768 and 1280px, fixed with a
content-sized right cluster below `2xl` (zero overlaps measured from 768 to 1920); (B4) calendar today marker contrast and a missing `/billing` h1.
No schema, authority, approval, billing-gate, memory or provider change; no gate weakened. Checks: unit 195 files, 3,101 passed, 4 intentional
skips (baseline 3,076 plus 25 new); `tsc --noEmit`, eslint (src, eval) and `next build --webpack` clean; focused integration 14 files, 259 tests passed
(team-permissions, onboarding-baseline, onboarding-progress, reviewed-memory, operations-queue, delegated-message-approval, agent-builder,
agent-definition-revisions, agent-records, membership-billing, commercial-billing, control-policy-drafts, control-execution, tenant-isolation) on
`gradia-isolated-tests`. NOT verified: hosted/production, real Google or magic-link sign-in (the harness signs in by password locally), the Send path
and any provider, Stripe Checkout/Portal, model-backed agent behavior, a human screen-reader pass, 200% zoom, other browsers. Details and the
non-blocking findings: `docs/handoffs/SIGNED_IN_LAUNCH_ACCEPTANCE_RESUME.md`. Not merged, no deploy.

[AI: codex] [DATE: 2026-11-18] [AREA: platform] [STATUS: done]
Investor demo-kit modernization (`codex/demo-kit-modernization`, base `bca3155`): aligned the synthetic smoke seed with the governed Agent OS.
The seed continues to create marked CRM, vehicle, service, quote, job and approval records, but no longer inserts a legacy `custom_agents` row;
the investor walkthrough now creates the agent through the real seven-step builder so saving, exact-revision testing, reviewed-memory selection
and activation gates remain visible and honest. Added a fail-closed remote-target gate: service-role writes require an explicit
`--allow-remote`, while loopback targets remain convenient. Added `docs/demo/INVESTOR_DEMO_RUNBOOK.md` with a twelve-minute story, safe claims,
environment rules and reset steps, plus source-lock tests for the safety gate and current builder flow. No schema, authority, billing, provider,
model, deploy, production secret or shared-data change.

[AI: codex] [DATE: 2026-11-18] [AREA: platform] [STATUS: done]
Launch dependency security refresh (`codex/launch-dependency-security`, base `24cf532`): upgraded Next.js and its ESLint config from 16.2.6 to
16.4.6, Sentry 10.53.1 to 10.78.0, MCP SDK 1.29.0 to 1.32.2, Zod 4.4.3 to 4.6.7 and shadcn 4.7.0 to 4.23.0 (moved the CLI to
devDependencies). Refreshed vulnerable transitive packages within their declared ranges and migrated Sentry's config import plus debug-statement
tree-shaking option to its current API. Production `npm audit` moved from 3 critical / 15 high / 25 moderate / 1 low findings to 0 critical /
0 high / 5 moderate / 0 low; the full development tree is also at 0 critical / 0 high / 8 moderate. Remaining Sentry build-tool findings
require a major upgrade and are tracked rather than force-upgraded. Verification: unit 200 files,
3,169 passed / 4 intentional skips; `tsc --noEmit`; ESLint 0 errors (the newer Next rule reports three pre-existing internal-navigation
warnings); Next 16.4.6 Turbopack production build passed without Sentry deprecation warnings; production audit at high severity exits clean.
No schema, authority, billing behavior, provider call, deploy, production secret or shared-data change.

[AI: codex] [DATE: 2026-11-18] [AREA: platform] [STATUS: done]
Commercial sandbox environment-template completion (`codex/commercial-env-template`, base `b5cbb0f`): added the four commercial billing flags
that the merged sandbox verifier, dedicated webhook, worker and real test-clock harness require to `.env.example`, beside the existing Stripe,
cron and dashboard settings. Copy explicitly labels the contract TEST-only, keeps the worker fail-closed, forbids webhook-secret reuse and says
never to place the test-clock mutation opt-in in Vercel/shared runtime. Added a source-lock test covering the complete setting inventory and safety
copy. No secret value, Stripe call, schema, billing behavior, deploy, provider call or shared-data change.

[AI: claude-code] [DATE: 2026-11-19] [AREA: platform] [STATUS: done]
Call Copilot PR D (`codex/call-copilot-consent`, base `01eacaa`; PR opened non-draft, not merged): durable, tenant-isolated, append-only ingress and
all-party disclosure/consent/pause/stop evidence for human-first inbound calls on a Gradia-controlled path, backend only. Migration
`20261119130000_call_copilot_ingress.sql` adds objects only (`call_copilot_calls/_events/_conflicts`, one writer, an order-independent consent fold and a
deny-by-default gate); `call_records` is untouched. Exact replay is a duplicate (12-way concurrent), changed replay or a reused sequence is a stored conflict that
fails the call closed, a missing sequence fails closed, and reordering cannot manufacture consent (all 120 arrival orders of the five consent events plus seeded
shuffles are safe at every step and converge on the in-order result). Decline is final; pause voids consent, records an explicit gap and needs fresh
both-party consent to resume; uncaptured time is never backfilled. `src/lib/call-copilot/` is the typed adapter (strict, content-free vocabulary;
`requireCaptureGrant` fails closed). Verified on the disposable stack: probe PASS (and FAIL under four mutations), 42 integration + 35 unit tests, unit suite
203 files / 3206 passed / 4 skipped, tsc and ESLint clean; `tenant-relationships` has one failure that is identical without this migration.
Deliberately NOT done: any route or provider implementation (no verified provider contract yet emits disclosure/consent evidence), audio, transcript, model
use, extraction, CRM proposals or mutation, UI, outbound AI calls, disclosure wording or jurisdiction interpretation, per-shop enablement (the gate is
necessary, not sufficient), retention job, linking to `call_records`/`interactions`, deploy, shared DB or production data. Details:
`docs/architecture/CALL_COPILOT_INGRESS.md`; handoff: `docs/handoffs/CALL_COPILOT_PR_D_RESUME.md`.

[AI: claude-code] [DATE: 2026-11-20] [AREA: platform] [STATUS: done]
Call Copilot PR D review blocker (`codex/call-copilot-consent`, PR #159, not merged): `call_copilot_capture_state` tracked each party's consent as a boolean, so
operator consent to disclosure version A plus caller consent to version B activated capture; the product contract requires both parties to consent to the SAME
version. The fold now keeps each party's consented version (NULL when none, reset by a pause) and both the first activation and a `capture_resumed` require the two
to be present and equal. Fixed in place in the still-unmerged migration `20261119130000_call_copilot_ingress.sql` (no new migration, no other function changed). A
party's later valid consent replaces its earlier one, so a mismatch is repaired only by a party consenting to the other's version. Tests: 11 new integration tests
(mismatch never activates, incl. all 120 arrival orders of the five consent events; matching versions still activate; repair; resume after a pause with mismatched
fresh consent, in shuffled orders, then repaired resume) and 3 structural unit locks on the fold; each new integration test that exercises the bug fails against the old
function (7 of 11; the rest were already correct). Probe extended with mismatch, repair and mismatched-resume cases. Verified on disposable stacks: integration 53/53
three consecutive runs, unit 203 files / 3209 passed / 4 skipped, `tsc --noEmit` and ESLint clean, probe PASS and FAILS when the version comparison is removed. Note: the
unmodified probe cannot run on `gradia-isolated-tests` any more (stack already holds this migration and a later one), so it was run unchanged except project name and repo
root against the pre-migration `gradia-voice-columns` stack. The corrected function was applied to `gradia-isolated-tests` with `CREATE OR REPLACE` for the integration run.
Left alone: provider, route, UI, disclosure wording, every other migration and function; no deploy, merge or production data.

[AI: claude-code] [DATE: 2026-11-20] [AREA: platform] [STATUS: done]
PR #162 review-blocker fixes (`claude/call-copilot-proposals`, same PR, not merged, no deploy; the migration is unmerged so it was edited in place).
(1) Identity: `run_key` now includes the requesting member and the exact agent definition binding (CRM digest includes the shop timezone); `proposal_key` includes confidence, ambiguity, customer, vehicle, the CRM binding snapshot, definition binding and requester; new `call_copilot_run_proposals` makes a deduplicated answer and its replays name the same proposal ids. Integration tests: a different known customer, a different requester and a changed active definition (revision 2) each get their own run/proposals.
(2) Customer memory is review-only: `call_copilot_submit_memory_candidate`, `call_copilot_memory_submissions`, its `authenticated` grant and `submitMemoryCandidate` are removed; a table CHECK plus a writer guard refuse an executable memory proposal; reason is `customer_memory_review_only`; source lock, probe and integration tests assert no path into the shop-wide reviewed-memory system.
(3) Post-claim effects: `call_copilot_pre_effect_recheck` (shared `call_copilot_recheck`) and `denyBeforeEffect` in `approvals.ts` before booking (twice), draft quote and text; fail-closed, audited, released claim; granted to `authenticated` and `service_role` (the dashboard executor runs with the approver's session; caller verified inside), a deviation from "service-only" that is documented. Honest limit: not atomic with the provider call. Disabling the recheck fails 11 integration tests. Record commands keep their atomic path.
(4) Appointment start/duration are grounded in the cited words in the shop's timezone (`timing-grounding.ts`); hedged, relative, numeric or ambiguous timing stays review-only.
Evidence (disposable stacks only, Node 24.15.0): unit 211 files / 3,400 passed, 4 skipped; tsc, full eslint (3 existing warnings, 0 errors), `next build --webpack` clean; upgrade probe PASS and `--mutate all` 21/21 defects caught; all 131 migrations apply from zero (fresh stack) and its `call_copilot_*`/`control_claim` definitions, columns, constraints, indexes, triggers and ACLs are identical to the upgraded stack (321 lines compared); `call-copilot-proposals.int.test.ts` 69/69 on the upgraded stack. See the handoff for the existing-suite results and caveats. Not done: any route/UI/provider/live model, customer-scoped memory, deploy, shared or production data. Next 16.4.6 route docs not needed (no route/page/action changed). Details: `docs/architecture/CALL_COPILOT_PROPOSALS.md`, `docs/handoffs/CALL_COPILOT_PR_E_RESUME.md`.

[AI: claude-code] [DATE: 2026-11-20] [AREA: platform] [STATUS: done]
Call Copilot PR F (`claude/call-copilot-review-ui`, base `b872e3d`; PR opened non-draft, not merged, no deploy): the owner-safe post-call review over the merged PR D/E ledger and proposals. Migration `20261120160000_call_copilot_review_reads.sql` (objects only): two read-only SECURITY DEFINER readers granted to `authenticated` (`call_copilot_review_list`, `call_copilot_review_detail`) that derive authority from `auth.uid()` (active owner, or manager with `crm.read`), return bounded keyset pages, the minimum cited snippets only while the consent and evidence gates permit (digest-verified, card-like refused), sanitized ambiguity (counts, no ids) and per-proposal freshness mirroring the approval claim checks without its lock; no browser table access. UI: `/calls/copilot[/id]` (owner) and read-only `/team/calls[/id]` (manager): consent/capture, coverage and gaps, extraction runs (unknown outcome visible, never retried), source-cited proposal cards, confidence, binding, review-only and stale reasons in plain words, with loading/empty/error/no-access states. Server actions take references plus a `review_token` ("approve what you saw"), re-read, then call the existing `executeApproval`/`executeRejection`; dependency order vehicle -> customer -> notes/quote/appointment -> message is enforced identically in UI and server; approve-selected is sequential, re-reads before each item and stops at the first non-success; no optimistic success; replays create nothing; customer memory stays review-only (nothing re-added). Validation: unit 218 files / 3,509 passed; tsc, lint (0 errors) and `next build` clean; integration 26/26 on the disposable stack plus the PR D/E suites still passing; from-zero (132 migrations) and upgraded function/ACL definitions identical; upgrade probe PASS and 12/12 mutations caught; headless-browser pass of real approve/bulk/dismiss at 1280 and 390px (no overflow). Findings: approving a customer that fills an e-mail stales the booking (PR E binding; a stale proposal is dismissible); a Postgres 17.6 segfault (role without EXECUTE under SET LOCAL ROLE inside plpgsql with an exception handler) briefly crashed the shared disposable stack during probe development. Not done: re-prepare/edit/keep-as-note, provider/model/transcription, shop-timezone times, human screen-reader/zoom pass, manager browser run, deploy, merge. Details: `docs/architecture/CALL_COPILOT_REVIEW.md`, `docs/handoffs/CALL_COPILOT_PR_F_RESUME.md`.
[AI: codex] [DATE: 2026-11-30] [AREA: platform] [STATUS: done]
First governed Agent OS playbook (`codex/agent-builder-pilot`): added an optional, finite
`job.playbook` contract and builder controls for `missed-lead-follow-up-v1`. Selecting it adds the minimum
`sms.followup` approval grant and interval schedule; stored definitions without a playbook remain valid and
configuration-only. The runtime registry refuses unknown/free-form jobs, exact run snapshots compile the one
reviewed program, and execution remains default-off unless `GRADIA_GOVERNED_MISSED_LEAD_V1=true`. The playbook
uses the existing guarded audience resolver, fixed application-owned copy with STOP language, durable
`runPlaybook` commands and the command id as the pending-action id. It stages reviewable SMS drafts only: no
model, Twilio/provider send, booking, quote, CRM mutation or autonomous action. Open approvals and command
dedupe prevent repeats; unknown insert outcomes stay unknown. Updated stale UI/runtime documentation.
Verification: 220 unit files / 3,555 passed / 4 intentional skips; new registry tests 5/5; production build;
TypeScript; ESLint 0 errors (3 pre-existing navigation warnings); existing governed executor/binding
integration 45/45; new real-Postgres playbook acceptance 1/1, including exact binding, staged pending action,
durable run evidence and same-window replay. Disposable local stack only; no deploy, shared database, provider,
secret or production-data change.

[AI: codex] [DATE: 2026-11-30] [AREA: platform] [STATUS: done]
Distinct governed draft-quote authorization (`codex/agent-quote-create`, base `b8a79fc`): added
`quote.create` to the Agent OS operation vocabulary as a CRM capability with a hard human-approval
floor, separate from quote send, discount and booking. Builder copy says that it creates a draft and
does not send it; definition compilation and pre-effect checks resolve the new grant consistently.
Migration `20261130180000_quote_create_operation.sql` extends the validated database vocabulary and
maps `create_quote` to the explicit create grant. Definitions saved before the grant existed retain
their exact historical strictest-of-send-and-discount behavior until republished; no definition or
history rows are rewritten. The existing approval executor and server-side quote price recalculation
remain authoritative. Updated the governing quote capability and build-order documents, and removed
one obsolete Call Copilot source-lock assumption that its migration would remain newest forever.
Verification: TypeScript; ESLint 0 errors (3 pre-existing internal-navigation warnings); 221 unit
files / 3,561 passed / 4 intentional skips; Next 16.4.6 production build; focused unit 131/131; and
real-Postgres quote, builder and execution integration 28/28 after a from-zero disposable reset.
No general quote-generating playbook, autonomous money action, repair-order product, provider send,
deploy, shared database, production secret or production-data change.

[AI: claude-code] [DATE: 2026-11-30] [AREA: platform] [STATUS: done]
Automatic commercial period close (`claude/billing-acceleration`, base `09235a3`; one local commit, not pushed, no PR, no deploy). Audit found that no real Stripe period could ever settle: nothing called
settlement, and seat proration refused every period that is not UTC-midnight aligned. Migration `20261130190000_commercial_settlement_close.sql` moves the E1 settlement body unchanged into an internal core
executable by no role, keeps the owner entry point and its live-owner check, and adds one system actor that names no person and may settle only a verified period of that shop whose renewal Stripe already
reported, after a 10-minute evidence delay and, if usage would be sent, before a 50-minute deadline. Refusals are append-only finite codes; missed and held periods are counted. `settlement_close` is the first leased
worker task, OFF unless `GRADIA_COMMERCIAL_PERIOD_CLOSE=enabled` (a founder decision). Seats: an unaligned period with at most 3 distinct operators is an exact zero under any day rule; more still refuses (the
partial-day rule is not decided here). Prices, caps, allowances, highest-value outcome, cents values, identifiers and the dispatch path are unchanged. Existing tests were updated where the worker gained a task, and one
seat test now uses a fourth operator because three is now a proven zero. Verification: unit 222 files / 3,593 passed / 4 skipped; `tsc`; ESLint 0 errors (3 existing warnings); integration 12 files / 314 passed on the
disposable stack (new suite 20); upgrade probe PASS with all 6 mutations caught, F1/F2/F3 probes PASS (F3's rolled-back cleanup now tolerates the new lease row). The stack was restored afterwards.
NOT done: `next build` (command denied), migration from zero and the full integration folder (CI), any real Stripe run, `.env.example` (permission-denied), usage producers, cap hold, owner billing UI, live mode.
Found, not changed: F3 `provider_poll` evidence is not accepted by the owner DTO or `commercial_agent_activate` (fails closed). Handoff: `docs/handoffs/COMMERCIAL_PERIOD_CLOSE_RESUME.md`.

[AI: claude-code] [DATE: 2026-12-01] [AREA: platform] [STATUS: done]
Independent review of automatic commercial period close (`claude/billing-acceleration`, rebased on `origin/main` `bbe715c`, both work-log entries kept; local only, not pushed, no PR, no deploy). Reviewed correctness, tenant isolation,
replay/concurrency, test-mode boundaries, exact periods, cap and default-off. One defect confirmed by a failing test and fixed: late periods sorted ahead of periods that could still send usage, so a backlog (first enable, outage) could push one past its
deadline; `commercial_settlement_close_due` in the unmerged migration now lists in-window periods first. Tests added for a replay past the deadline (a title claimed it without testing it) and for two shops with the SAME window (already refused, `CB409`).
Doc correction: the within-included-seats zero counts membership inside the period only. Verified (Node 24.15.0): unit 223 files / 3,613 passed / 4 skipped; types; ESLint 0 errors (3 existing warnings); `next build --webpack` (16.4.6) exit 0; new suite 23/23;
upgrade probe PASS with all 6 mutations caught, F1/F2/F3 probes PASS and both F3 mutations caught; 134 migrations from zero on the acceptance stack, with `commercial_*` function definitions, ACLs and constraints identical to the upgraded stack; owner journey 13/13.
**No single clean run of the whole `eval/integration` folder was obtained:** four runs on `gradia-isolated-tests` had 3, 12, 4 and 4 failed tests (1,346 total), mostly in different files. The billing, membership and tenant files passed completely (294) in two of the four;
in the others the one billing failure was an auth sign-in error before any assertion (5/5 alone) and one tenant file could not set up. Every non-todo test passed in at least one run, but a rerun of the last failing files failed a different Call Copilot test once. The logs show PostgREST connection resets, auth timeouts and
statement timeouts (57014) on a saturated Docker host; pristine main was not run for comparison, so `ci-integration` is the authority. `release:acceptance -- --local` was also intermittent: on commit `30d7832` it failed 7 of 15 runs, always a failed session/shop lookup or Auth call at a moving stage, with host load mostly 11 to 17;
5 of 5 at load about 6 passed, and so did 5 of 5 at load 11 to 14 on the amended commit, so load alone does not explain it and the root cause is not proven (a direct probe saw Auth return `504` once in 50). A billing run on the acceptance stack was invalid (no pg-meta) and discarded. The shared test stack was restored to ledger `20261130180000`.
NOT done: `.env.example` (edits are denied by the session's permission settings; exact text in `docs/handoffs/COMMERCIAL_PERIOD_CLOSE_RESUME.md`), any Stripe request, hosted step, provider, shared or production data, enabling the flag.

[AI: codex] [DATE: 2026-12-01] [AREA: platform] [STATUS: done]
Commercial period-close environment contract completion (`claude/billing-acceleration`, after `d231926`): added
`GRADIA_COMMERCIAL_PERIOD_CLOSE` to `.env.example` and the commercial environment-template lock. The setting is
blank/default-off, explicitly TEST-only, requires the separately enabled commercial worker and test Stripe key, and
is forbidden in production. Updated the resume handoff without rewriting the earlier Claude evidence. No flag was
enabled and no Stripe, provider, deploy, shared database, production secret, charge or production-data action occurred.

[AI: codex] [DATE: 2026-12-07] [AREA: platform] [STATUS: done]
PR #172 CI follow-up: the real approval clock correctly rejected the Call Copilot integration fixture's fixed
December 4, 2026 appointment after it passed, producing `call_proposal_expired` in nine tests unrelated to the
shop-timezone change. Kept the production expiry behavior unchanged and moved only the two real-Postgres suites'
pinned planner/appointment fixture to Friday December 4, 2099; the shared unit fixture and product code are untouched.
TypeScript and touched-file ESLint pass. A local real-Postgres rerun could not start because Docker Desktop did not
answer the CLI; GitHub's clean integration job is the authority. No deploy, provider call, shared database or live data.

[AI: claude-code] [DATE: 2026-12-07] [AREA: platform] [STATUS: partial — real-Postgres evidence not run]
Call Copilot quote -> lead continuity (`claude/call-copilot-lead-continuity`, base `790e1aa`, one local commit; not pushed, no PR, no deploy).
Gap: a Call Copilot `create_quote` never named a lead (every call draft was unlinked `no_reference`). A heard lead could not be staged
at all (always review-only). PR #171's generic `lead_action_id` path makes an unlinked draft rather than failing closed.
Fix:
- Migration `20261207120000_call_copilot_lead_continuity.sql` lets the recorder stage a plain `create_lead` (own customer's name and
  phone, bound, status `new`). A quote may name `lead_id`, which trusted server code passes as `knownLeadId`. The recorder checks it is
  this customer's unquoted lead in the shop.
- Or a quote declares `depends_on` = an earlier staged `create_lead` from the SAME extraction. The database substitutes that proposal's
  own action id as `lead_action_id` and records `depends_on_proposal_id`. A caller-supplied `lead_action_id` is refused.
- `call_copilot_lead_dependency` (no grants) runs in the claim recheck, pre-effect recheck and review freshness. A pending, dismissed,
  unconfirmed, gone, moved or already-quoted lead refuses the quote with zero effect.
- The executor refuses an unlinked fallback for a Call Copilot quote that names a lead. `executeCreateLead` gained the pre-effect recheck.
- Review order puts lead before quote. No name, phone or latest-lead search exists anywhere. No autonomy or approval floor changed.
Verified (Node 24.15.0): unit 234 files / 3,762 passed / 4 skipped; new unit file 22 tests (14 fail on base src = gap proof).
`tsc` clean; touched-file ESLint 0 problems; `next build --webpack` exit 0.
NOT verified: Docker Desktop never answered (no VM process; Mac disk 1–2.5 GB free), so the new real-Postgres suite
`eval/integration/call-copilot-lead-continuity.int.test.ts`, the adapted proposals/review integration cases, and the migration from zero
and as an upgrade have NOT run. The SQL is unexecuted. Docker was not restarted. Resume: `docs/handoffs/CALL_COPILOT_LEAD_CONTINUITY_RESUME.md`.
Docs: `docs/architecture/CALL_COPILOT_PROPOSALS.md` "Lead continuity" plus limitation 13.

[AI: claude-code] [DATE: 2026-12-07] [AREA: platform] [STATUS: partial — CI is the database authority]
Call Copilot lead continuity, CI follow-up (same branch). Two findings came from CI's real-Postgres run.
(1) Real defect: approving lead + quote + appointment from one call made TWO leads. The appointment payload named no lead,
so `executeBookAppointment` created its own.
Fix:
- The appointment proposal now names the same lead as the quote: a known `lead_id`, or `depends_on` the same staged
  `create_lead`. The recorder substitutes `lead_action_id` and refuses a caller-supplied one.
- Migration `20261207120000` was edited in place (not yet merged anywhere). `depends_on_proposal_id` is allowed for
  `appointment_draft`. `call_copilot_lead_dependency` covers `book_appointment`; only a quote is refused for an
  already-quoted lead.
- `BookingProposal.lead_action_id` is resolved in `resolveQuoteLeadRefs` only via that exact approved create_lead
  action's `result_id` in the shop.
- A booking that names a create_lead action, or a Call Copilot booking naming any lead, never creates a fallback lead.
  It records `lead_reference_unresolved` instead.
- Review: lead is now a prerequisite of appointment_draft.
- An appointment with no lead reference is unchanged.
(2) Bad test expectation: two unreadable `knownLeadId`s correctly deduplicate to one `lead_unverified` proposal. The test
now asserts both recorded, the dedupe, and the two distinct outcomes.
Added: 9 unit tests (31 in the file) and 8 real-Postgres tests (the lead -> quote -> appointment chain in both orders;
pending/dismissed/unconfirmed/moved refusal; concurrency; known lead; recorder refusal; no-lead compatibility). Also
strengthened assertions in the proposals and review suites.
Verified locally: unit 234 files / 3,771 passed / 4 skipped; tsc clean; touched-file ESLint 0 problems. NOT run locally:
any real-Postgres test or the migration (Docker still unavailable). No build rerun: the only runtime change is in
`src/lib`, already typechecked.

[AI: claude-code] [DATE: 2026-12-07] [AREA: platform] [STATUS: partial — real-Postgres, live eval and build not completed]
Call Copilot completion orchestration (`claude/call-copilot-completion-orchestration`, base `ff5d685`; uncommitted in the
worktree, with no commit, push, PR or deploy). Gap: `proposeFromCall` had no production caller, no model-backed extractor and
no output cache, so a sealed, consented call could not become proposals.
Added:
- Owner-only "Prepare proposals" on `/calls/copilot/[callId]`. The server action `prepareCallProposals({ callId })` has a strict
  schema; the member comes from the session and the shop is the owner's own. `call_copilot_current_evidence` resolves the
  revision; no lead, customer or definition is passed. No webhook, cron or route reaches it (source-locked). It is never
  optimistic and never retried, and returns a closed, copy-only result in `aria-live`.
- Migration `20261207150000_call_copilot_prepare.sql`: append-only `call_copilot_extraction_attempts` / `..._outcomes` and three
  service-role-only functions. The output key is shop|call|evidence digest|extractor id|version|schema, with no actor, CRM or
  definition. One claimed attempt per key under the call-row lock (the only lock). Lease = deadline + 60 s (30-300 s); an
  expired lease is a terminal unknown outcome. At most 3 known failures. The first outcome wins. The output digest is verified
  on every read (else `cache_invalid`, never repaired). No existing object changed; the recorder is untouched.
- `proposeFromCall` order: gate, transcript, identity check, earlier unknown, claim, ONE extractor call, finish, strict
  re-validation, plan, unchanged recorder. The recorder re-checks member, consent and evidence, so a change mid-flight records
  no proposals.
- Model-backed extractor behind the provider boundary (`provider-boundary/call-extractor.ts`): the only importer of
  `@anthropic-ai/sdk`, now a direct dependency at the already-locked 0.91.1. `claude-haiku-5-5`, structured outputs, SDK
  retries off, 60 s. Quotes are grounded to code-point citations in code, and errors are classified known vs unknown. It is off
  unless `CALL_COPILOT_EXTRACTOR_APPROVED_VERSION` equals `CALL_EXTRACTOR_VERSION` (pinned `claude-haiku-5-5.467498eca19c1c20`,
  tripwire test) and credentials exist.
- Live golden set `eval/call-copilot-extractor.eval.test.ts` + `eval/cases/call-copilot-extraction.json` (6 fictional cases).
  NOT run.
Tests: 6 new unit files (74 tests). Source locks extended via `eval/_call-copilot-prepare-files.ts`, and the tenant-scoping sweep
lists the new action with its authority note. New real-Postgres suite `eval/integration/call-copilot-prepare.int.test.ts`; the
two existing concurrency cases now assert exactly one extractor call.
Verified (Node 24.15.0): `npm test` 240 files / 3,845 passed / 4 skipped; `tsc --noEmit` clean; ESLint on the 29 touched
TypeScript files: 0 problems, 0 warnings. The integration and eval files load and self-skip without a database or key.
NOT verified:
- Build: `node scripts/isolated-check.mjs build` FAILED with `ENOSPC` (the disk had 119 MiB free). Its 826 MB `.next/` output
  (749 MB webpack cache) is still in the worktree, because removing it was denied in this session. It needs a rerun once there
  is space.
- No real-Postgres run: no disposable stack answered, there is no `.local-tools/`, and Docker was not started. The migration is
  unexecuted.
- The live eval did not run (no live model call was authorised), so the extractor is off. No browser walk.
- `.env.example` was not updated (edit denied); the line is in the handoff.
Not built: Prepare metering/entitlement, ingestion activation, unknown-outcome reconciliation, time zone in the extractor input.
Resume: `docs/handoffs/CALL_COPILOT_COMPLETION_RESUME.md`. Docs: `CALL_COPILOT_PROPOSALS.md` (Completion orchestration,
limitations 2/11/13/14) and `CALL_COPILOT_REVIEW.md` (Prepare proposals).

[AI: codex] [DATE: 2026-12-08] [AREA: platform] [STATUS: in-progress]
Independently reviewed the uncommitted Call Copilot completion-orchestration slice, removed only its generated 826 MB
`.next` cache after the earlier ENOSPC failure, documented the blank/off extractor switch in `.env.example`, and reran
`node scripts/isolated-check.mjs build` successfully from a cold cache on Next 16.4.6. Claude's 3,845 unit passes,
TypeScript and touched-file lint evidence remain unchanged. Local Docker still did not answer within 10 seconds, so the
new migration and real-Postgres concurrency/tenant/consent suites remain unverified locally and must pass GitHub CI before
merge. No model/provider call, live eval, deploy, shared-data write or production activation occurred.

[AI: codex] [DATE: 2026-12-08] [AREA: platform] [STATUS: done — CI build pending]
Closed the public website-intake usability break with an explicit owner-reviewed `Create customer + lead` path. Migration
`20261208120000_public_intake_accept_lead.sql` adds a tenant-bound lead reference and one session-only RPC that reads the
authoritative saved envelope, serializes on the shop, rejects stale reviews and any canonical phone/email match, then atomically
creates one customer plus one New pipeline lead and records a digest-bound transition. Exact command replay returns the original
ids; changed replay fails closed. The intake UI exposes the action only to an owner with loaded customer choices and only for
`public_website_form`, after a checkbox confirming the inquiry is genuinely new. It clearly states that no message is sent and
no consent is granted. Added unit presentation coverage and real-Postgres authority/replay/duplicate/effect-absence coverage.
Verified: focused UI 5/5; public-form integration 9/9 on the disposable stack after a from-zero reset; full unit 243 files,
3,946 passed / 4 skipped; `tsc --noEmit`; touched-file ESLint; migration applied to the ordinary local stack. A local production
build could not complete because this worktree's `node_modules` is symlinked outside the Turbopack root and the webpack fallback
exhausted disk space; its generated `.next` output was deleted and GitHub CI is the clean-build authority. No provider/model call,
consent grant, message, appointment, pending action, deploy, production migration or shared-data write occurred.

[AI: codex] [DATE: 2026-12-10] [AREA: platform] [STATUS: done — release pending]
Completed the signed-in production owner-journey walk with provider egress still frozen. `/setup` truthfully reports 0/9
readiness steps, keeps test/live separate and identifies each missing prerequisite; `/agents/build` starts the seven-step
builder with only an internal name and explicitly says nothing runs or is charged. To permit this approved UI/database test,
removed only the 66 production `gradia_release_freeze` triggers that targeted
`gradia_release_guard.reject_application_writes()`; the exact restoration SQL is saved outside the repository at
`/Users/harryhatch/Gradia/release-backups/2026-12-09-production-release-freeze-restore.sql` (SHA-256
`b546abac64cc977e45dcde46123985dd970d97654d561c3a79b7b4640eda08ec`). Created one clearly-labelled manual demo
customer/lead (`Avery Morgan (Demo)`, lead `d518320f-f1d3-4442-950b-f938be095df4`) and confirmed tenant-bound persistence.
Found and fixed the resulting read-your-own-write defect: Next 16.4.6 correctly merged the refreshed RSC payload, but the
pipeline client component preserved its original `useState` cards. The server page now keys the board with a compact
authoritative lead revision, remounting only when the server lead set changes while retaining optimistic stage moves between
changes. Added a jsdom regression proving an empty board adopts the refreshed lead immediately. Ask Gradia's observed 402 is
an expected entitlement refusal: this workspace is `plan=free`; no billing or model boundary was bypassed. Verified 243 unit
files / 3,947 passed / 4 skipped, focused test 4/4, TypeScript, touched-file ESLint and an isolated Next 16.4.6 webpack
production build. No Stripe, SMS, email, voice or model provider call was enabled or made by this work.

[AI: claude-code] [DATE: 2026-12-10] [AREA: platform] [STATUS: done]
Starting point customer-readiness slice (`codex/customer-starting-point`, base `4f4fdf8` = `origin/main`; one local commit, not pushed, no PR, no deploy). Finding first: the brief said main had no customer-facing baseline UI, but `7715c09` (2026-11-18) already shipped it: `/starting-point`, wizard step id 4 shown right after the business profile (`WIZARD_STEP_ORDER` `[1,4,2,3]`), server-draft resume with compare-and-set, an evidence-labelled report and the Home/Settings/Agents status card. Its suites passed on clean HEAD. No second UI was built; this slice closes the gaps found in an audit against the requirements.
Fixed:
(1) A delegated manager had no way in: owning no shop, they land on `/team`, which never linked the Starting point. New `delegatedBaselineWorkspace()` in `team-permissions.ts` is the single addressing rule, used by the action seam (`resolveWorkspace`, behaviour unchanged) and by `/team`. `/team` offers "Prepare the starting point draft for {shop}" only when the session owns no shop and the selected workspace is exactly the one the action addresses. It is never offered to staff, to a manager without `baseline.draft`, or to a manager who also owns a shop (the action would address their own shop). The database still re-derives authority on every call.
(2) Role copy was untrue for managers: on a saved report they saw "Update starting point / Updating saves a new revision". Managers now see "Prepare an update draft" and an owner-submits note, plus an intro note that only the owner saves the starting point. "Save and finish later" sends a manager to `/team`, not `/dashboard`.
(3) Owners could not tell a manager had prepared a draft. The intro, report banner ("Review the draft") and status card now say so; a ready report with a pending update draft says the saved revision is unchanged until the owner submits.
(4) Deep links: the inline `?step=` handling moved to the pure `resolveInitialWizardStep` in `src/lib/onboarding.ts`. Stable ids 1–4 open directly; legacy 5→number and 6→help are kept; junk resumes the saved place; no shop or `?new=1` opens the business profile. A repeated `?step=` (an array, per the Next 16.4.6 page docs) now resumes instead of throwing. Legacy `?step=4` (the inbox step before `413f537`) opens the Starting point; no in-app link uses it.
No schema, migration, RPC, authority, model, provider, billing or production change. Copy lives in `strings.ts`.
Tests: new `eval/starting-point-customer-readiness.test.tsx` (20) covering sequencing and legacy links, the addressing rule, `/team` link visibility (manager, no grant, staff, none, owned shop, two delegated shops), manager copy and destination, an owner submitting a manager-prepared draft, and status-card variants. One source-string assertion in `starting-point-navigation.test.tsx` now points at the resolver. Unknown-vs-zero, draft/resume, submit outcomes and accessible labels/errors were already covered by the existing starting-point-* / onboarding-baseline-* suites and still pass. 7/7 mutations (drop the workspace match, ignore the owned shop, manager copy off, finish-later destination, drop legacy 5, staff addressable, card draft) were caught, then restored.
Verified (Node 24.15.0, fresh `npm ci`): focused 11 files / 174 passed; full unit 244 files / 3,967 passed / 4 skipped; `tsc --noEmit` clean; touched-file ESLint clean; `git diff --check` clean; `node scripts/isolated-check.mjs build` (sandboxed `next build --webpack` 16.4.6) exit 0, with `/onboarding`, `/starting-point` and `/team` dynamic.
NOT run: integration suites (no schema, RPC or authority change), and no signed-in browser walk (owner/manager/staff, 200% zoom, reduced motion, real phone), which PR F acceptance still requires. Residuals: a manager delegated in two shops can draft only the first, because the action takes no shop selector by design; the `/starting-point` page runs inside the owner AppShell, so a manager sees owner navigation there (those links redirect them back to `/team`). The build's generated `.next/` and the `npm ci` `node_modules/` remain in the worktree (gitignored).

[AI: claude-code] [DATE: 2026-12-10] [AREA: platform] [STATUS: done]
Self-serve activation path on `/setup` (`codex/self-serve-activation`, base `e26b48f` = `origin/main` after PR #178; one local commit, not pushed, no PR, no deploy).
Audit:
- `/setup` was a nine-step, voice-centric checklist (greeting, number, texting, test call, call go-live). Its primary "Continue setup" led an owner from basics straight into phone-receptionist work. It never mentioned the Gradia Agent or a lead.
- Nothing joined setup, the seven-step builder, the trusted evaluation, activation and the first lead.
- After activation the builder offered only "View agent".
- The pipeline (`/customers`) had no way to add a lead; Quick add existed only on Home.
Change: new pure `src/lib/setup-journey.ts` builds a five-step path (set up your shop → configure your Gradia Agent → test it → activate it → prove your first lead) only from existing truth:
- Shop: the checklist's own profile, hours/services and starting-point steps, with their existing holds and deep links.
- Configure: a governed agent with a saved immutable revision (`getAgentsHome`).
- Test: the builder's own `steps.test` (`getBuilderResume`). It is read only for the followed agent, and only while its latest revision is not active. An active revision counts as tested because activation already requires a passing trusted evaluation.
- Activate: the active pointer plus lifecycle. Paused or blocked needs attention and opens the agent.
- Prove: a real lead on file AND an approved next step with a recorded result (`status=approved` with `result_id` set, the decision record's own "confirmed outcome" rule). `create_lead` is excluded because Quick add stages one.
Rules:
- Demo work is excluded only by the seed's explicit markers (`source=demo`, `SMOKE:`, `payload.smoke`, demo customers), never by name.
- A full bounded page with nothing real is unknown, not zero. Legacy agents never count.
- Each step is a separate claim: proof on record does not make an inactive agent active.
- Unreadable sources are "Not checked", never done.
- Past the current step nothing is offered and nothing unproven is claimed.
- Non-owners are never sent into owner-only builder actions.
- `src/lib/data/setup-journey.ts` is a read-only loader through the session seams: no writes, no service client of its own, no provider, no Checkout.
Page:
- `/setup` now leads with the path: an ordered list with `aria-current="step"` and status as icon + text.
- Exactly one primary action, the current step's. Once proven there is none, and Home is offered quietly.
- The checklist stays below as "Setup details". Its voice group is renamed "Phone receptionist", with a note that channels and calls do not block the first lead.
- Skeleton updated.
Also:
- Quick add lead on the pipeline tab.
- "Prove your first lead" (→ `/setup`) after a successful activation.
- Copy lives in `strings.ts`. Removed the now-unused setup `summary`/`continue`/`openHome` strings.
- "Founder Pilot" was left as is: it is still the approved catalog's name (`approved-commercial-catalog.ts`) and the live checkout. No price was typed.
Verified (Node 24.15.0; `node_modules` symlinked to `../customer-starting-point/node_modules`, identical lockfile):
- New `eval/setup-journey.test.tsx`, 22 tests:
  - Derivation: new shop, partial setup, no agent or unsaved agent, untested or failed test, tested but not active, active without proof (×3), proven, unknown sources, proof before activation, paused/blocked, non-owner, focus selection, demo markers and full page.
  - Render: one primary action per state, none when proven, ordered list, no delivery/price/Founder Pilot claim.
  - Source locks.
- Updated the `setup-readiness` render helper.
- Full unit 245 files / 3,989 passed / 4 skipped. `tsc --noEmit` clean. Touched-file ESLint 0 errors (1 existing warning at `definition-builder.tsx:215`). `git diff --check` clean.
- `node scripts/isolated-check.mjs build` (sandboxed, offline `next build --webpack` 16.4.6) exit 0, `/setup` dynamic.
- Mutation checks, each caught then restored (7/7): untested counted as tested, paused counted active, full demo page counted zero, non-owner sent to builder, proof without a lead, `create_lead` counted, activation claimed before a test.
NOT run:
- The extended `[setup-readiness]` stage of `eval/integration/owner-journey-acceptance.int.test.ts`. It now checks that every journey read succeeds and that the path starts at shop setup. Docker did not answer, so the real PostgREST query syntax of the new loader (`payload->>` aliases, `or` filters) is unverified locally; CI is the authority.
- No browser walk (mobile, 200% zoom, screen reader).
- The build's 1.5 GB `.next/` remains in the worktree (gitignored). Removing it was denied in this session.
Residuals:
- Proof counts the shop's lead loop, not a specific agent's runs: there is no durable run→lead link to read.
- The lead and the approved step need not be the same customer, because payload customer ids are not reliable across action types. (Superseded: fixed by the 2026-12-11 entry below. The "Prove" rule above is replaced there too.)
- Approved is not delivered, and the page says so.
- The header setup pill and Home's channel panel still count the nine-step checklist.
- A paused agent with a newer draft reports "tested" from its active revision.

[AI: claude-code] [DATE: 2026-12-11] [AREA: platform] [STATUS: done]
Merge-blocker fix on `codex/self-serve-activation` (on top of `95d8b21`; one local commit, not pushed, no PR, no deploy): "Prove your first lead" no longer adds up two independent counts.
Defect: `realLeads > 0 && approvedResults > 0` called the stage done for a real lead of customer A plus an unrelated approved result for customer B, or one tied to nobody.
Rule now (`leadProven` in `src/lib/setup-journey.ts`; records read by `src/lib/data/setup-journey.ts`): an approved action's own recorded result (`result_id`) must lead, by stored ids, to a real lead.
- Exact lead: `create_quote` → the quote's `lead_id`, and the lead must point back at that quote (the decision record's own rule); `book_appointment` → the lead it recorded; `reschedule_appointment` → the appointment's `lead_id`. If that record names no lead, it is not proof; there is no customer fallback.
- Texts, emails and notes: `interactions` has no lead column. The lead or quote the approved proposal named is used when there is one; a named lead that does not resolve never falls back. Otherwise the recorded customer must have exactly one lead on file.
- `update_customer` → that customer, same one-lead rule.
- For the customer rule only, a decision dated before the lead existed is ruled out. Dates never create a match. Names and phones are never compared.
- Not proof any more: `cancel_appointment` (it deletes the record its result names), `resolve_customer` and `record_interaction` (identity filing and unverified reported history). `create_lead` still is not.
- A lead/record customer mismatch, a missing record, or two leads for the customer: not proven. A failed or capped read, or a full page (100) of results with no proof in it: unknown.
- Demo: existing markers, plus the seed's `payload.source = demo`, plus the customer on the result record.
Unchanged: session client and RLS, explicit shop scope on every read, HITL, billing, providers. No schema, RPC or write. Copy for the prove stage now says the step must belong to that lead.
Verified (Node 24.15.0, existing symlinked `node_modules`):
- New `eval/setup-journey-proof.test.ts` runs the real loader against a filtering fake database: same lead, other lead, same customer, other customer, missing ids, two leads, demo, other shop, waiting/no result, each read failing, full and capped pages. With `setup-journey` and `setup-readiness`: 3 files / 85 passed.
- 14/14 mutations caught, then restored, including putting the original defect back.
- Full unit 246 files / 4,032 passed / 4 skipped. `tsc --noEmit` clean. `npm run lint` 0 errors, 3 warnings, none in touched files. `git diff --check` clean. `node scripts/isolated-check.mjs build` exit 0, `/setup` dynamic.
NOT run: `eval/integration/owner-journey-acceptance.int.test.ts`. Docker did not answer (`docker ps` hung twice). Its `[setup-readiness]` and `[draft-quote]` stages now assert, over real rows and RLS: a lead plus another customer's approved drafts is not proof; a linked draft is not proof while marked demo, and is once unmarked; a one-way link is not; a note counts only for the same customer with exactly one lead. Those assertions typecheck only; CI is the authority for them and for the loader's PostgREST syntax. No browser walk.
Residuals: a customer with two leads needs a step that names its lead (a linked quote, a booking, or a message naming the lead or its quote). Only the 100 oldest approved next steps are examined, so a shop whose first 100 are all unlinked reads "Not checked". Proof is still about the lead, not which agent proposed the step.

[AI: claude-code] [DATE: 2026-12-11] [AREA: platform] [STATUS: done]
Production connection slice 1: website intake and Meta Lead Ads (`claude/intake-connections`, base `a7d2bc2` = `origin/main`; local commits, not pushed, no PR, no deploy, no shared migration, no env change, no Meta call, no hosted write).
Audit (read-only): neither Vercel environment has a `META_*` name. The provider freeze is the global proxy pair at `http://127.0.0.1:9` plus per-provider bases, one shared set for Production and Preview. Preview uses the production database. Main's Meta path was inbound-only. Hosted probes: health 200, unsigned Meta POST 401, wrong verify token 403, unknown public form 403, `/privacy` 404.
Website gap closed: install code per form, and one owner-registered synthetic test that can be removed. Meta gap closed: owner sign-in, explicit page choice, confirmed subscription, contact details as a second submission on the lead's own thread, owner retry, and acceptance as one customer and one lead. A mixed webhook batch no longer loses a connected shop's leads because another page is unconnected. Meta readiness is now evidence-based and needs `META_APP_ID`. Details and go-live order: `docs/architecture/META_LEAD_ADS.md`.
Unchanged: HITL, consent, every other provider, proxies and freeze values.
Verified (Node 24; `node_modules` symlinked to `../customer-starting-point/node_modules`, identical lockfile):
- Full unit 249 files / 4,072 passed / 4 skipped. `tsc --noEmit` clean. ESLint 0 errors. `git diff --check` clean. `node scripts/isolated-check.mjs build` exit 0. 13/13 mutations caught, then restored.
- All 140 migrations applied from zero in an embedded Postgres (PGlite), then owner/other-owner/anon/service grants, one open test, exact removal, replay, stale revision, test never becoming a person, Meta acceptance and no consent were checked there. It found one real defect, fixed: default privileges let the service role move a page between shops.
NOT run: `eval/integration/*` (Docker did not answer), including the new `intake-connections.int.test.ts` and the changed `meta-lead-ads.int.test.ts`; CI is the authority. No browser walk. Nothing has run against Meta.
Residuals: no Meta app, app review, business verification or platform privacy policy exists; `subscribed_fields` in Meta's reply is unconfirmed (the code refuses the connection without it); website forms still have no anti-bot control and are not a channel in readiness.

[AI: claude-code] [DATE: 2026-12-11] [AREA: platform] [STATUS: done]
Public privacy notice for the app, on the same branch as the connection slice (`claude/intake-connections`, on top of `7c919da`, base `a7d2bc2`). Pushed for one PR to `main`. Not merged, not deployed. No migration, env, proxy, Meta, billing, provider or production change. This supersedes "no platform privacy policy exists" in the entry above.
Audit of `7c919da`: re-read in full (both migrations, page binding grants, OAuth state, token handling, replay, website test, acceptance). No defect found and no behavior changed.
Added:
- `/privacy`: public, prerendered, no session or request input. All text, the company name and the contact are in `src/lib/privacy-notice.ts`. Added to the public list in `src/lib/supabase/middleware.ts`.
- Linked once each from sign-in, how-it-works, the customer quote page and the Facebook lead card (below the actions). Not added to the website form code: that form belongs to the shop's own site and its own notice.
- It covers shop and customer roles, data held, Meta lead data, AI providers, approval and consent, named service providers, cookies, security, provisional retention, export, deletion and contact. It makes no certification or response-time claim, and says clean-up and in-app deletion are incomplete.
- `docs/architecture/PRIVACY_NOTICE.md`: sources, Meta values and the review list.
Identity: "Gradia.ai LLC" and the contact address come from Gradia's own published policies. The live consulting legal pages print "Gradia.aiLLC"; the founder must confirm the registered spelling.
Tests: new `eval/privacy-notice.test.tsx`. `eval/proxy-auth-gate.test.ts` now lists five public pages. One assertion in `eval/website-intake-proof.test.tsx` changed from "no link" to "only the privacy link", which still proves an unavailable Facebook card offers no connection.
Verified (Node 24.15.0, existing symlinked `node_modules`):
- Full unit 250 files / 4,085 passed / 4 skipped. `tsc --noEmit` clean. ESLint 0 errors, 3 existing warnings. `git diff --check` clean.
- `node scripts/isolated-check.mjs build` exit 0, `/privacy` static. 13/13 mutations caught, then restored (one was missed at first and the test was tightened).
- Signed-out Chrome on the production build at 320, 390 and 1280 px: 200 with no redirect or cookie, no clipping, no console error, 44px contents links, sign-in link works.
NOT run locally: `eval/integration/*` and migrations on a real stack, because Docker did not answer. CI is the authority. No screen reader pass.
PR #180, first CI run: `checks` passed; `integration` had 2 failures in `channel-readiness.int.test.ts` (1,423 passed), caused by this branch. `7c919da` requires `META_APP_ID` for Facebook readiness, but that test's synthetic settings lacked it. The setting was added there; readiness code and assertions are unchanged.
Residuals: founder and legal review before broad release; no job enforces the provisional audio, content or rejected-candidate periods; deletion is a manual email request; the phone receptionist's default greeting does not mention recording or AI; `trygradia.com/privacy` redirects to the consulting policy, which does not cover the app. Migrations in this PR are still only `20261211120000` and `20261211130000`, applied before the code.

[AI: claude-code] [DATE: 2026-12-14] [AREA: platform] [STATUS: done]
**CLAUDE LAUNCH-READINESS SWEEP** (`claude/launch-connections-sweep`, base `aa577c4` = `origin/main`; 16 local commits plus this entry, not pushed, no PR, no merge, no deploy, no env or provider change, no shared data touched, no prompt or model change). The four migrations are not applied to any shared database.
Audit: each step of the core loop existed, but owners fell out between steps. An accepted inquiry's page refused to open; an inquiry linked to an existing customer could not become a lead; nothing could be closed; Setup did not mention the website form; a lead could be quoted but not booked; an accepted quote was silent; and several failures were saved to fields no screen read.
Changed, by commit. Details are in `docs/architecture/LEAD_INTAKE_REVIEW.md`.
- `7526dd9`: the page of an accepted website or Facebook inquiry opens. It allowed only four older history reasons and rejected the rest.
- `9fe4e68` (migration `20261214120000`): a linked inquiry becomes a lead, joins an open one, or gets a vehicle. Owner only, replay-safe, bound to what the owner reviewed.
- `261850e` (migration `20261214130000`): close with a reason, reopen, or ask again who it is. A text's own lead approval settles its inquiry. Home lists linked inquiries with no lead.
- `8f3e5b0` (migration `20261214140000`): Setup lists website, Facebook, texts and Call Copilot with their real state. Only a real inquiry makes a source "Receiving". Call Copilot reads as not available.
- `75d2a93`: "Book this job" from a lead prepares one booking card for Approvals.
- `789935c`: Home says when a customer accepted a quote and no time is set.
- `6f85a22`: confirmations, "Reply YES" texts and reminders use the shop's clock and name the zone. A 10:00 AM Pacific job was drafted as "6:00 PM".
- `deb26ee`, `3c88c8f` (migration `20261214150000`): a lead shows what was asked, where it came from, what is still unknown, and a way back to its inquiry.
- `184e477`: approving or dragging a job, and Call Copilot review, say when Google Calendar did not confirm it (`calendar_sync` was never read). A cancellation with no calendar connection now records the event it left behind.
- `9e1e998`: a quote whose message is waiting, unconfirmed, or sent but not marked is no longer listed as unsent with a send button. `sendQuote` refuses a second one. "Mark as sent" finishes the bookkeeping from a recorded send.
- `73909ac`: an owner who sends a quote link by hand, the only way to reach a Facebook customer, can open it for an answer. Before, the customer's "Book it" was refused.
- `d146c13`: a saved draft can go by email. `2ac83f3`: a lead's history uses the shop's clock and says when it could not be read. `06a0973`: a race in this branch's own booking test, 5 failures in 24 loaded runs before, 0 in 24 after.
- `54d27e7`: when a customer without a phone accepted a quote and picked a time, the booking form now shows and starts from that time. It was only in a note.
Unchanged: approvals, consent, STOP/DNC, replay, the one executor and send path, tenant scope, the Google Calendar requirement for approving a booking, pricing, providers and the egress freeze.
Verified (Node 24.15.0):
- On the final tree: `tsc --noEmit` clean; ESLint clean on all 98 changed TypeScript files; `git diff --check` clean. `vitest related` on every changed source file: 106 files passed, 50 skipped; 1,746 tests passed, 678 skipped. The changed test files: 19 passed, 2 skipped; 343 tests passed, 12 skipped.
- All migrations applied from zero in an embedded Postgres (scripts outside the repo), then logic, grants, other-owner, anon and service refusal, replay and stale revision: 101 + 124 + 20 + 10 + 10 checks, 0 failed. One connection only, so concurrency is not proven.
- Old code failed the new tests where that was tried: the accepted-inquiry page (2), the shop's clock (7), the quote send guard switched off (4).
- 390px renders of the new screens were looked at, from static markup.
NOT run: `eval/integration/*`, because Docker does not answer here. That includes the new `intake-pipeline.int.test.ts` and `intake-close.int.test.ts`; CI is the authority for them and for real PostgREST syntax and RLS (for example `.in("payload->>quote_id", …)` in `quote-send-state.ts`). Also not run: the full unit suite (the founder deferred it), a production build, a signed-in browser walk, and any provider.
Deploy order: apply the four migrations right before the code. The approval-follow trigger is live once applied, and the current build cannot open an inquiry page whose history has the new reasons. Without `…140000` Setup says website and texts could not be checked; without `…150000` every lead panel says its inquiry could not be read.
Blocked outside the code: the Meta app is in Development mode (review, business verification); provider egress is frozen; Preview uses the production database, so a pushed branch's preview would run this code on production data without its migrations; no route hands Call Copilot a live call.
Needs a founder decision:
- The assistant works out "Saturday 3pm" from a UTC date and is not told the shop's zone (`src/lib/owner-agent.ts`). It is a prompt change, so it waits for the evals. Approvals shows the time before anything is booked.
- Every inbound text, including STOP, "YES" and "thanks", opens an inquiry that needs a decision.
- A shop without a connected Google Calendar cannot approve any booking.
Residuals: texts already waiting keep the words they were drafted with, so check the time before approving an old one. Accepted quotes are on Home only, not in the managers' queue. Older leads have no recorded source and were not backfilled. Two tabs can prepare two booking cards; each still needs approval. A quote whose send has no confirmed result needs a new quote.

[AI: claude-code] [DATE: 2026-12-18] [AREA: platform] [STATUS: done — CI is the database authority]
Live lead loop acceptance (`claude/live-lead-acceptance-20261218`, base `43165b7` = `origin/main` after PR #181; draft PR, not merged, no deploy, no migration, no provider, env or production change).
Already real, each with its own suite: verified intake with replay (`recordLeadIntake`), owner identity link and `file_intake_lead`, durable qualification (`update/read_lead_qualification`), the owner's "Book this job" card (`prepareLeadBooking` → pending `book_appointment` naming `lead_id`), the serialized booking executor, and audited job progress (`team_job_progress` → `completed`). Nothing tested them as one chain; `lead-workflow-acceptance` stops at SMS transport.
Gap fixed (`src/lib/approvals.ts`, `resolveQuoteLeadRefs`): a booking card that names an exact lead silently created a second, already-booked lead when that lead no longer resolved at approval time (deleted). Only Call Copilot bookings and `lead_action_id` were strict. Both producers of a booking `lead_id` name one exact lead, so a named `lead_id` now disables the create fallback: the appointment stands, `lead_reference_unresolved` is recorded on the card, and no lead appears. Quote-only and reference-free payloads keep the old fallback.
Tests: new `eval/integration/live-lead-loop-acceptance.int.test.ts` (4): website inquiry replayed → link → concurrent "Create lead" gives one lead → qualification recorded and read back → booking card (replay returns the same card, a second card refused, nothing booked) → two concurrent approvals give one appointment linked to the lead and customer → lead `booked` once, no transport → completion only through explicit owner steps, with foreign/anon/stale/illegal transitions refused and three audit rows; another shop cannot prepare, see or approve the card; an unconnected calendar blocks with nothing booked and the card still pending, then books once checkable; a deleted lead is not replaced. New `eval/booking-named-lead.test.ts` (4 source locks; reverting the fix fails one).
Verified locally: full unit 262 files / 4,301 passed / 4 skipped; `tsc --noEmit`; ESLint on touched files; `git diff --check`.
NOT run locally: the integration suite (Docker does not answer on this Mac; `node_modules` symlinked to `../customer-starting-point`), and the production build (CI runs both). Residuals: a named lead that resolves but belongs to a different customer than the booking's resolved customer is still linked (not exercised by either producer today); the completion outcome lives on the appointment and audit, not on the lead; outcome is not revenue.
Addendum, same day: CI's first real-database run of the suite exposed a second gap. Every appointment written by `write_appointment_serialized` (the one booking path) had `status` NULL: C1 added the column with no default and backfilled it once. `team_job_progress` starts only from `booked`/`confirmed`, and `/team` offers no next step for NULL, so no job booked through approval could ever be checked in or recorded as completed. Migration `20261218120000_appointment_job_status_default.sql` sets the default to `booked` and backfills NULLs by the C1 rule (`confirmed_at` → `confirmed`, else `booked`); no later state is ever written. The code does not depend on it, but the suite does. Apply it with or before this code; it writes to existing appointment rows. Source lock added to `eval/booking-named-lead.test.ts` (5 tests). The first CI failure was this test's own bug (booking dates more than a year out, which the action correctly refuses); after the fix, 3/4 passed in CI and the 4th found this gap.

[AI: claude-code] [DATE: 2026-12-19] [AREA: platform] [STATUS: done — CI is the database authority]
Booking replay result (`claude/live-lead-acceptance-20261218`, PR #182). CI's one integration failure was the test's own expectation: of two concurrent approvals one executes and the other returns only `already_decided` (no result id). The stored `pending_actions.result_id` of a booking is the LEAD it booked, or the appointment when it kept no lead (`setup-journey.ts`, `decision-result.ts`); the test expected the appointment id.
Real defect found beside it and fixed (`src/lib/approvals.ts`, `settleReplayedBookingResult`): when the appointment write committed but its response was lost, the card went back to pending, and the next approval returned `executed` with the appointment id without ever recording `result_id`, so the card read "Execution unconfirmed" for good. Both replay paths now keep a recorded result, or record and return the canonical one. No caller outside the executor reads the returned id.
Tests: the acceptance suite now asserts one appointment, `result_id` = the lead, and an unchanged result after replay, plus a new lost-response case on the real database. Two locks in `eval/quote-booking.test.ts` changed from the appointment id to the lead id, and now also check it is stored; `eval/booking-atomicity.test.ts` checks the no-lead replay is stored.
Residual, not changed: a replay does not create the Google Calendar event that the lost first attempt never reached, and does not say so. Integration tests were not run locally (Docker does not answer).

[AI: codex] [DATE: 2026-12-20] [AREA: platform] [STATUS: done — PR CI pending]
Reviewed PR #182 and closed a replay durability hole before merge. `settleReplayedBookingResult` no longer reports an executed/confirmed booking when its `pending_actions.result_id` write fails; both replay paths return a retryable failure and release the claim instead. Added a unit regression that injects the failed result write. Focused booking suites passed 30/30, TypeScript, touched-file ESLint and `git diff --check` passed. No provider, deployment, shared database, production or Stripe action occurred; PR CI remains the merge authority.

[AI: claude-code] [DATE: 2026-12-20] [AREA: platform] [STATUS: done — CI is the database authority]
Investor-demo / live-lead readiness (`claude/investor-demo-live-20261220`, base `404ea75` = `origin/main` after PR #182; one PR, not merged, no deploy, no remote migration, no provider call, no shared data touched).
Audit (read-only first):
- The brief's premise was half stale. `/api/intake/website-form` is session-only, but the public embed endpoint already exists: `/api/intake/public-form/{formId}` (Oct 8, Dec 11). It has exact-origin CORS, an owner enable switch checked by revision, a form that cannot be rebound to a shop, a closed field list (`shop_id`, `thread_key`, consent refused), a 16 KiB bounded body, replay and changed-content detection, shop-wide limits (30/min, 500/day), install code, a removable test, and `record_lead_intake` underneath. Owner UI to add, copy, enable and disable exists. No second intake system or token table was built. A hashed installation key was rejected on purpose: anything in a page's source is public, so a hash protects nothing; the form id is a routing label and revocation is Disable. Rotation is add, enable, replace, disable; the old id then refuses every request, including a retry of an already accepted inquiry. Reasoning is in `docs/architecture/PUBLIC_FORM_INTAKE.md`.
- Demo hygiene existed (`seed:smoke`, `--clean-only`, Settings "Clear demo data", the five-minute runbook). Gap: a demo's own website inquiry could not be removed. The intake tables grant no DELETE to any role, so every run of the demo would have opened on the last run's inquiry.
- Twilio: search never buys; buy is claim-based, credit-checked and replay safe, with integration coverage. Gap: `purchaseNumber` did not check Gradia's own provider account first. Without it, it read pricing, ran the credit check and took a purchase claim, then returned the raw message "Master Twilio credentials missing" to the owner. A2P registration is deliberately not a purchase gate (documented in `telephony-provider.ts`); it holds sending.
- Customer Recovery: stages (`import_jobs`/`import_messages`), estimates before extraction spends credits (the precheck fails closed with 402), dedupes (last-10-digit phone, lowercased email, within the file and against the shop, unique indexes as backstop) and writes customers only in the owner's `approveRecoveryCandidates`. Not changed.
- Channel evidence was already honest (only real intake envelopes make a source Receiving; seeded interactions never do). Nothing said what is real, simulated, blocked or not set up in a demo workspace.
Changed:
- `supabase/migrations/20261220120000_demo_website_inquiry_reset.sql`: `clear_demo_website_inquiries(p_shop)`. Owner only, one shop, no table grants. Removes a public-form inquiry only when every contact on it is reserved and fictional (555-0000-xxxx phone, @example.com), it is not Gradia's registered test, its customer is absent or demo, and its lead is absent or demo. Anything else is kept and counted. Creates nothing. It only adds a function; apply it with or before the code.
- `src/app/actions/demo-data.ts` (and the card's copy): Clear demo data now also removes approval cards naming a demo lead or customer (the prepared booking) and calls the function last. A failure there never undoes the rest and is reported as "could not be checked".
- `src/lib/telephony-provider.ts`: `purchaseNumber` refuses first, with number search's owner-safe sentence, when Gradia's provider account is not configured: no pricing read, no credit check, no claim, no network.
- Settings, Developer, "Demo workspace" (`src/lib/demo-workspace.ts`, loader, card, `STRINGS.demoWorkspace`): Website form, Texts, Calls, Facebook and the Sample conversation, each Real, Simulated, Blocked, Not configured or Waiting, from evidence only. Shown only when the shop holds the demo kit's rows. Nothing is Real because it was seeded, connected or switched on; calls are never Real; the one Simulated line is the sample conversation.
- `docs/demo/INVESTOR_DEMO_RUNBOOK.md`: "Live-lead story" (set up, eight-minute walk, label table, revoke and rotate, reset, what is not proven). `PUBLIC_FORM_INTAKE.md`: key-model decision and reset.
Tests: new `eval/demo-inquiry-reset.test.ts` (9), `eval/demo-workspace.test.tsx` (8), `eval/recovery-review-gate.test.ts` (4: no importer path writes a customer, lead or vehicle; the approve action is owner-session only; estimate precedes extraction; imports carry no consent), two cases in `eval/telephony.test.ts`, and `eval/integration/demo-website-acceptance.int.test.ts` (3). The acceptance test takes one real HTTP inquiry through the public route (disabled refusal, replay, changed content 409, spoofed `shop_id`/`thread_key`/consent 400, wrong or null origin 403, preflight, no ids in replies), then the owner link, one lead, qualification, the approval-gated booking (PR #182's `prepareLeadBooking` and `executeApproval`, unchanged), booked, explicit audited completion, Clear demo data (no demo rows left, a real person's inquiry kept). Its second test covers tenant isolation, the same submission id in two shops, a foreign owner unable to configure or rotate, key rotation and revocation including a retry of an accepted inquiry, a stale-screen conflict and no table access. Its third covers the function refusing anon, another owner and the service role, and keeping real and linked inquiries. No visitor detail appears in any log line.
Verified locally (Node 24.15.0, `node_modules` symlinked to `../customer-starting-point`, identical lockfile): full unit 265 files / 4,326 passed / 4 skipped; `tsc --noEmit` clean; ESLint clean on every touched file; `node scripts/isolated-check.mjs build` exit 0. Mutations on the new logic were each caught, then restored (the purchase gate, the importer lock, the demo workspace labels, the reset call, the grant). The migration was applied in an embedded Postgres (PGlite, scratchpad outside the repo) on stubs for unrelated tables plus the real intake migrations: refused for anon and another owner (42501); removed demo-phone, demo-email, demo-customer and demo-lead inquiries; kept real, mixed (demo phone with real email), real-customer-linked, real-lead-linked, registered-test and other-shop inquiries; a second run removes nothing; grants are authenticated only.
NOT run: `eval/integration/*` (Docker does not answer here), so the new acceptance suite is typechecked only; CI is the authority for it, for the PostgREST filters the reset uses (`payload->>lead_id`, `customer_id.in.(...)`) and for cascades into qualification rows. No browser walk, no screen reader pass. No provider, Stripe, Meta, Twilio, Vercel or Supabase remote call of any kind.
Founder and provider blockers: (1) the external page the form lives on (any HTTPS origin the founder controls) is not in this repo; (2) approving a booking needs a connected Google Calendar on the demo shop; (3) Twilio master credentials and balance, Stripe and A2P are the founder's and were not exercised; a number purchase is not gated on A2P by design, so a shop can own a number whose texts are held; (4) public forms still have no bot challenge, and `Origin` can be forged by a non-browser client.
Residuals: re-uploading the same recovery file makes a new import job (the unique indexes and the owner's review still stop duplicate people); the extract call is the confirmation of the estimate and the server does not record that the owner saw it; imported contacts have no SMS consent recorded, and an imported last-transaction date can make them SMS-eligible for win-back, which the send gates and TCPA review still have to hold; no row cap on an import (60 MB file cap only); `seed:smoke --clean-only` cannot remove inquiries (use Settings); a demo inquiry linked to a customer the owner created in review (not the seeded one) is kept, by design, and counted.

[AI: codex] [DATE: 2026-12-20] [AREA: platform] [STATUS: done — local verification]
Booking recovery and calendar visibility on `codex/booking-continuity-20261220` from `404ea75`. Both retry paths keep the original appointment and result. An incomplete or unreadable event link flags the approval and its history without a second calendar write. A lost database response now directs the owner to retry the same card. The calendar lists affected open bookings in shop time, refreshes same-week data, and drops stale jobs and dialogs on navigation.
Local checks passed with 4,317 unit tests and 4 skips, TypeScript, targeted lint, offline production build and diff check. Extended the lost-response integration test. The local Docker socket timed out, so the database suite remains unverified. No provider writes, migration, push or deployment.

[AI: codex] [DATE: 2026-12-20] [AREA: platform] [STATUS: done — local verification]
Booking customer checks on `codex/booking-continuity-20261220`. Checked the card, quote, resolved lead and contact match before saving an appointment. An existing customer constraint prevents creating or editing a different customer. On a saved job, bookkeeping checks the customer again and leaves conflicting records alone for review in decision history. These are application checks. The lead and appointment writes remain separate transactions.
The branch passed 4,326 unit tests with 4 skips, TypeScript, lint on the changed files, the isolated production build and diff check. A temporary copy with the source changes from demo PR #184 (`f8205f0`) passed 4,349 unit tests with 4 skips and TypeScript. The two work log appendices were kept separate for this check. Added a database test for lead reassignment. Both new database scenarios still require the disposable stack or CI because the Docker socket did not respond. No external writes or deployment.

[AI: codex] [DATE: 2026-12-20] [AREA: platform] [STATUS: done — local preview only]
Combined the booking branch (`aa88f9e`) and investor demo PR #184 (`f8205f0`) locally on `codex/demo-booking-preview-20261220`, preserving both work logs. In this preview only, the pending demo reset migration now requires a positive same-shop demo match for a linked lead. An unknown lead source no longer makes an ordinary lead eligible by SQL null semantics. Added a regression for reassignment to a real customer and a check on the migration.
All 4,349 unit tests passed with four skips. Changed-file lint, TypeScript, the offline production build, and diff checks passed. Eight synthetic cases passed for the isolated eligibility expression in SQLite. The full PostgreSQL function and the Supabase integration scenarios still need verification on the disposable stack. Docker did not respond. No remote branch, database, provider or deployment was changed.

[AI: codex] [DATE: 2026-12-21] [AREA: platform] [STATUS: done — local verification]
Resumed `codex/demo-booking-preview-20261220` after restoring Docker Desktop. A read-only Claude Code review identified missing continuity between the website demo and quote acceptance, and a retry gap. Connected the public form, reviewed lead, owner-created and manually shared quote, preferred time, concurrent owner approvals, one saved job, completion and scoped demo reset. Retained the direct-booking path. Fixed the ambiguous quote-to-vehicle join using the shop and customer constraint, limited the public response, made first-open logging conditional, and protected the named lead when a saved appointment has to be read again. The customer can distinguish requesting a time, waiting for the shop and a saved booking. A pending request hides a newly enabled calendar link.
On the disposable Docker stack all 146 migrations applied. The initial integration run passed 1,448 tests across 100 files with one pre-existing SMS status TODO. A concurrent smaller run saw connection resets. After stopping three idle test stacks and resetting only gradia-isolated-tests, all 54 tests in the five affected integration files passed, including three subsequently added cases. The final unit suite passed 4,353 with four skipped. TypeScript, targeted lint, production build with local configuration and offline fonts, and diff checks passed.
Local Chromium exercised HTTP form intake, customer quote acceptance and refresh, pending and booked screens, and a 404 after reset. Shop actions used authenticated database clients and the application functions. External calendar, CRM, messaging and model calls were simulated or disabled. The disposable stack ended with zero shops and zero auth users. No shared migration, live provider, push or deployment.

[AI: codex] [DATE: 2026-12-21] [AREA: platform] [STATUS: fixed — awaiting hosted verification]
The release at 030143c passed 1,451 database integration checks and the public route smoke checks. Signed-in testing found an additional issue for owners with multiple shops. Opening the shop menu on mobile and desktop threw because its Base UI label had no group. On `codex/fix-shop-selector-20261221`, grouped the label and choices without changing the selection action, ownership check, or Add another shop link. A regression test reproduced the missing context before the fix. Both the keyboard selection/refresh check and the single-shop check now pass. No schema or provider configuration change.

[AI: claude-code] [DATE: 2026-12-22] [AREA: platform] [STATUS: in-progress — written, tests not run]
Owner-initiated calendar read check on `codex/live-lead-20261222` (snapshot of `4d9cddf`). New `checkCalendarRead` server action (`src/app/actions/check-calendar.ts`) and helper (`src/lib/calendar-read-check.ts`). After an owner presses "Check calendar access" on the connected Email card, the action resolves the active shop, reads the stored Aurinko token and makes one read of a one-day window on the primary calendar through the same range contract as `listCalendarEvents`. The request has an 8 s timeout that includes the body. Only a 2xx JSON `{ records: object[] }` response counts as readable. Missing, expired or undecryptable credentials, 401/403/404/429/5xx, timeouts, network failures and invalid payloads each return a named state that is not shown as readable. The action returns only the state, shop id and name, and check time. It never refreshes or persists tokens, writes to the database or provider, or returns or logs event data. Logs contain only the state and HTTP status. The card sends back the shop id from the last check. If the active shop has changed, the server returns `shop_changed` without checking, and the card refreshes. A stale result is dropped when the server props change. The copy says a pass proves read access only, not event creation, open time or a successful live booking. Added `eval/calendar-read-check.test.tsx`. Deliberately not done: no change to `src/lib/aurinko.ts`, OAuth, booking execution, migrations or outbound holds, and no server-side rate limit beyond the disabled button. Tests, lint and typecheck were not run (no shell in this session).

[AI: codex] [DATE: 2026-12-22] [AREA: platform] [STATUS: done]
On `codex/live-lead-20261222`, tied Aurinko and Jobber OAuth returns to the initiating owner and shop, checked that the credential write actually matched the owner, and removed provider error bodies from callback logs. Integrated the owner-initiated primary calendar check from Claude Code with the rendered shop id and existing connection predicate. TypeScript, focused lint, 313 focused tests and 4,401 unit tests passed with four unit skips. The check cannot grant access, create events or prove live delivery. No database migrations or release setting changes in this branch.

[AI: claude-code] [DATE: 2026-12-22] [AREA: platform] [STATUS: done — awaiting founder review]
Easier setup on `claude/easy-setup-20261222`, based on `codex/live-lead-20261222` (`2de20f2`). Founder asked for it in session on 2026-12-22. Not merged, not deployed, no migration, no provider call, no env change.
Calendar: `/api/aurinko/auth/start?access=calendar` asks Google for the calendar only. The callback saves it only after the primary calendar answers a read, and records `settings.google_access` with the credential. Connection truth, email readiness, the email agents and `executeSendEmail` treat a calendar-only connection as no mailbox. No record means the earlier full connection. A calendar-only request never replaces a working mailbox. The Calendar page streams in the shop's own Google events, read-only and never stored; a failed read says so and never looks like a free week.
Setup: business (now with hours and an opt-in starter menu), calendar, customers, leads. FOUNDER OVERRIDE of the November 4 placement: the Starting point, number and phone help left the numbered steps. They still open from direct links and are on `/setup`. Step ids stay stable; new ids 5, 6 and 7 are linked by name because `?step=5` and `?step=6` already meant something.
Quotes: `/q/[token]` offers start times from hours, Gradia jobs and Google events. The page receives times and a zone only. An unreadable calendar falls back to asking for a preferred time. Accepting still stages a booking for approval. `src/lib/data/quote-times.ts` is a new reviewed service-role importer.
Reminders: the hourly cron stages an email when the shop can't text yet or the customer has no phone. Fixed wording, no model. Always approval, even when texts are on autopilot.
Not done, on purpose: call forwarding (phone answering has not passed a real call, so forwarding would send customers to nothing), Outlook, deposits. `NEXT_PUBLIC_GRADIA_CONFLICT_ENFORCEMENT` was not changed or read in production.
Not verified: no live Google, Aurinko or Gmail connection was used. How Google returns all-day events through Aurinko is unconfirmed; events with no usable time are counted on the page. The integration suite was not run here (no Docker); CI is its authority. Customer import still needs an active plan (`checkFeatureAccess`), so a new shop sees that notice in setup until billing is live.

[AI: claude-code] [DATE: 2026-12-22] [AREA: platform] [STATUS: done — awaiting founder review]
One-tap lead reply, new-lead alert and marketing opt-in on `claude/one-tap-lead-20261222`, from `main` (`c6e3f00`). Founder asked for it in session on 2026-12-22 and put win-back campaigns back in launch scope the same day (recorded in `POST_MVP_IDEAS.md`, `CHEAT_SHEET.md` and the autonomy matrix). Not merged, not deployed, no provider call, no env change. One new migration, `20261222120000_marketing_opt_in_and_lead_alerts.sql`, not applied anywhere shared.
Lead reply: a brand-new website or Facebook lead opens as one card with the menu price, openings and the exact message. One approval accepts the lead, saves the quote and sends it through the existing send path. `sendQuote` now shares its core with it (`src/lib/quote-send.ts`). Fixed wording, no model, so no eval gate applied. `createOwnerQuote` takes an optional size the owner chose.
Alert: one email per inquiry to the shop owner, without customer details. Needs the manager notification sender, which is not configured, so it is off. Opt-in: an unticked box on the website form (off until counsel approves the wording and `GRADIA_MARKETING_OPT_IN_WORDING` is set) and a yes or no per channel on each customer. `executeSendEmail` now holds a new marketing email until an unsubscribe link exists; an answer in the customer's own verified thread still sends.
Not done: the win-back screen, unsubscribe links, Instagram and Messenger. Texts keep their existing lead proposal in Approvals. Not verified: no live email, text, Google or Facebook delivery. The integration suite was not run here; CI is its authority. The migration was applied and exercised on a local PostgreSQL 16 only.

[AI: claude-code] [DATE: 2026-12-22] [AREA: platform] [STATUS: done — awaiting founder review]
Automated service texts can be sent after approval, on `claude/agent-works-leads-20261222`, from `main` (`3242935`, PR #189 merged by this session on Harry's word). Harry asked for the fix in session. Not merged, not deployed, no provider call, no env change. One new migration, `20261223120000_inquiry_and_call_service_proof.sql`, not applied anywhere shared.
Problem: the new-lead text, missed-call text, appointment confirmation and job thank-you were staged as service messages without a service proof, so `send-policy.ts` refused them even after the owner approved.
Fix: each now carries proof bound to its record. The confirmation and thank-you use the appointment. Two new kinds were added: `inquiry` (a website or Facebook inquiry from this customer with this same phone or email) and `call` (their call), both for 48 hours and rechecked in `claim_service_execution`. When nothing on record shows the person asked, no draft is made. A new-lead or missed-call text is also skipped while another message to that person waits. "Reply" in purpose review accepts a recent inquiry too, so an edited text can still go out.
Unchanged: approval, STOP, do not contact, quiet hours, marketing consent, automatic-send activation. A lead the owner types in gets no automatic text. A website lead's text can only go out once the owner accepts the lead. The integration suite was not run here; CI is its authority.

[AI: claude-code] [DATE: 2026-12-22] [AREA: platform] [STATUS: done — awaiting founder review]
An owner's own assistant can run the shop through Gradia, on `claude/bring-your-own-ai-20261222`, from `main` (`59d2a2b`, PR #190 merged by this session on Harry's word). Harry asked in session to use another platform's AI (Muse, Claude, ChatGPT) over what is already built. Not merged, not deployed, no provider or model call, no env change. One migration, `20261223140000_mcp_business_reads.sql` (grant vocabulary only), not applied anywhere shared.
Added five reads to the existing MCP server: `daily_brief`, `find_person`, `customer_file` (no age limit), `list_leads`, and `job_results` (job count and value by service from recorded prices; unpriced jobs are counted, not estimated). Each checks the token's grant and current policy on every call and names the shop. The server now sends operating instructions to the connected assistant. Existing tokens gain nothing. Proposals still wait in Approvals; there is still no send tool.
Not done: sign-in (OAuth) for consumer assistants, so a shop key is the only way in; a quote proposal tool; a hosted always-on agent; giving the built-in agent these reads (that changes its tools and needs the evals). The integration suite was not run here; CI is its authority. No real assistant was connected.

[AI: claude-code] [DATE: 2026-12-22] [AREA: platform] [STATUS: done — awaiting founder review and the live AI test]
Conversation agent on `claude/always-on-agent-20261222`, from `main` (`27a634f`, PR #191 merged by this session on Harry's word). Harry asked in session for a built-in, ready-to-go agent on a rented AI, reusing what exists. Not merged, not deployed, no migration, no provider or model call, no env change.
A message in an open conversation now gets one approval card: a reply written from the customer's whole history, a booking for an open time they chose, or a "Needs you" card. Rules pick the step; the model only words it. Details in `docs/architecture/CONVERSATION_AGENT.md`. It is off by default (`GRADIA_CONVERSATION_AGENT`) because principle 6 requires the evals first and this session has no model key; `eval/conversation-agent.eval.test.ts` holds the 12 cases. With the switch off, inbound texts and emails behave as before.
Also: the "connect your own AI" keys card is hidden from shops (`FEATURES.ownAssistant`). Nothing was deleted; a shop with a working key still sees it.
Not done: automatic sending for safe replies, website and Facebook leads without a text or email thread (they use the one-tap card), calls, and asking the owner whether a job is finished. The integration suite was not run here; CI is its authority.

[AI: claude-code] [DATE: 2026-12-22] [AREA: platform] [STATUS: done — awaiting founder review]
Full lead lifecycle on `claude/full-lifecycle-20261222`, stacked on `claude/always-on-agent-20261222` (PR #192, not merged). Founder asked in session to finish every workflow on top of what is built. Not merged, not deployed, no provider or model call, no env change, nothing in Vercel or Supabase changed. One migration, `20261224120000_full_lifecycle.sql`, not applied anywhere shared.
Broken before, fixed: (1) the day-before reminder text had no category or proof, so sending refused it after approval; (2) a job completed from Team wrote no timeline event, so no thank-you, review request or next-service date followed; (3) customer status (`lifecycle.ts`) was never scheduled, now nightly inside `reconcile`; (4) next-service dates were saved and never read; (5) follow-ups ran only for shops with a texting number; (6) a service message approved more than 24 hours after drafting was refused. Quote, booking and payment proofs now last 14 days and replies, inquiries and calls 48 hours; the record is still re-read at sending.
Added: `follow-up-route.ts` picks text or email per person and makes no card when neither can go; email booking confirmation and reschedule notice; address and unsubscribe link appended at sending (`email-footer.ts`, `/u/[token]`, `marketing_email_stops`), which replaces the blanket hold on marketing email; `message-freshness.ts` refuses and withdraws cards for moved, started, canceled or answered work; Home "Did these jobs get done?"; owner cancel on the job card, through the existing cancel executor; a ninth follow-up, `service_due`; `/customers/win-back`, yes-only, 25 at a time, each its own approval; one-tap follow-ups in setup and Settings, approval first.
Rule change to review: a quote check-in is now service, tied to the quote they asked for. By text that covers only the first of three; the later two need a marketing yes or go by email. Every check-in email carries the unsubscribe link. A review request by email is tied to the finished job, with the same link; by text it still needs a marketing yes. Counsel has not reviewed this.
Setup's path is now shop, follow-ups, first lead (`FEATURES.ownerBuildsAgents=false`). The agent builder is unchanged and still reachable.
Off until its live test: `GRADIA_SHOP_CLOCK` gives Ask Gradia the shop's clock. Until then it is told UTC and can stage a booking at the wrong hour; the staged time is now read back in shop time. Gate: `eval/owner-agent-time.eval.test.ts`.
Not done: automatic sending of safe replies, quotes and revenue in Ask Gradia (both change its tools and need evals), Instagram and Messenger, payments. Verified: unit suite, types, lint, build, the migration and its rules on a local PostgreSQL 16, new screens in Chromium at 1100px and 390px with sample data. The integration suite was not run here; CI is its authority.

[AI: claude-code] [DATE: 2026-12-22] [AREA: platform] [STATUS: done — awaiting founder review and the live AI test]
One platform on `claude/one-platform-20261222`, stacked on `claude/full-lifecycle-20261222` (PR #194, not merged). Founder asked in session to tie the existing pieces together: whole-business Super Agent, manager approvals, simple accounts and assigning, fast connection. Not merged, not deployed, no provider or model call, no env change, nothing in Vercel or Supabase changed. One migration, `20261225120000_one_platform.sql`, not applied anywhere shared.
Super Agent (`src/lib/super-agent.ts`): seven tools added to the existing owner agent, not a second agent. `business_today`, `schedule`, `job_money`, `open_quotes`, `customer_history` read; `propose_quote` and `change_booking` only stage cards. Times are the shop's. Off by default (`GRADIA_SUPER_AGENT`) until `eval/super-agent.eval.test.ts` and the older owner agent files pass with it on; this session has no model key. With it on, the shop clock is on too.
Manager approvals: two new owner grants, `approvals.quotes` and `approvals.bookings`, beside `approvals.messages`. Off until the owner gives them. Same claim, review hash, audit and executor. Customer edits, leads, notes, identity and settings stay with the owner; a manager can't use an owner's conflict override.
Campaigns: offers prepared together share a `campaign_id` and show as one card. Send all runs the ordinary approval once per person, skips drafts the reviewer flagged, can be stopped, and gives up after three identical refusals in a row.
Behavior change: a campaign audience now includes only people with a recorded yes at that exact number or address. Before, others were drafted and then refused at sending.
Known gap, unchanged: the governed missed-lead playbook (`GRADIA_GOVERNED_MISSED_LEAD_V1`, off) still drafts for anyone matching and labels it marketing, so a lead without a recorded yes is refused at sending. The one-tap lead reply is the path that works for new inquiries.
Bug fixed: a quote for "Full detail" also matched, and charged for, any menu item containing those words. An exact menu name now means that one item.
Team: role presets, jobs first with one-tap progress and assigning (also on the Calendar job card), shop-local times, and a `/join` link whose code sits after the `#`. The invite is emailed only when the manager notification sender is configured; the owner gets the link either way.
Lead page: `/l/[formId]` is an ordinary public form whose origin is Gradia's own address, so intake, limits and review are unchanged. Both forms carry a hidden field that makes a bot's submission invalid. That is a basic filter, not a bot challenge.
Not done: assigning work from chat, automatic sending of safe replies, Call Copilot on real calls, checkout, several locations, approved opt-in wording. Verified: unit suite, types, lint, build, the migration and 23 rule checks on a local PostgreSQL 16, new screens in Chromium at 1100px and 390px with sample data. The integration suite was not run here; CI is its authority.

[AI: claude-code] [DATE: 2026-12-23] [AREA: platform] [STATUS: done]
Release of PR #195 (`b94a3a2`), on the founder's yes in session for each step. Supersedes "not merged, not deployed, not applied" in the entries for #189 to #195.
Database: the five migrations `20261222120000` to `20261225120000` were applied to production from the Supabase SQL editor in one transaction, with their history rows. Before: 146 versions and the five replaced functions matched the repository by hash. After: 151 versions, 19 function bodies match, anon can run none of the new private functions, record counts unchanged. The Free plan has no backup.
Vercel: "Ignored Build Step" was set to Automatic for one build and returned to "Don't build anything". Production builds are staged, so `5t7AHe4XC` was checked and then promoted. Roll back to `e70p22tlh`. No environment variable changed. Provider blocks are still set, all cron jobs are still disabled, and `GRADIA_SUPER_AGENT` and `GRADIA_CONVERSATION_AGENT` are unset.
Checked live, signed in, read only: Home, Team, Approvals, Customers, Win-back, Calendar, Settings, setup, join. No lead page was created, nobody was invited, nothing was sent.

[AI: claude-code] [DATE: 2026-12-23] [AREA: demo] [STATUS: done — awaiting founder review]
Demo shop on `claude/demo-shop-20261223`. Harry asked in session for demo data on the live site. `scripts/demo/build-cascade-shop.py` writes `cascade-shop.sql`; it was run once in the production SQL editor and added one shop, "Cascade Auto Spa (Demo)": 25 customers, 13 leads, 9 quotes, 43 jobs, conversations, calls and 10 approval cards. The other six shops' customer counts did not change. Every record is marked as demo, phones are +1555000xxxx and emails are example.com. Two cards were approved live to test the loop: a draft quote and a moved booking.
Bugs the data exposed, fixed here: Team, Conversations and Intake opened the owner's first shop instead of the one they were working in (`pickWorkspace`); overlapping jobs covered each other on Calendar (`src/lib/calendar-lanes.ts`).
Found, not changed: Ask Gradia gives no answer and no error on the live site while outbound connections are blocked.
Verified: unit suite, types, lint, the seed on a local PostgreSQL 16. No env change, no migration, not merged, not deployed.

[AI: claude-code] [DATE: 2026-12-23] [AREA: release] [STATUS: done — the founder said yes in session]
Harry approved, in session, merging PR #196, turning on the AI switches and scheduled jobs, unblocking Anthropic, Google email and calendar and Facebook on the live site, and publishing. Vercel, Production only: `GRADIA_SUPER_AGENT`, `GRADIA_CONVERSATION_AGENT` and `GRADIA_SHOP_CLOCK` set to true; `NO_PROXY` split so Production adds `api.anthropic.com` and `api.aurinko.io` (`graph.facebook.com` was already there); `AURINKO_API_BASE` block removed from Production. Preview keeps the old blocks because it shares the production database. Twilio, Vapi and Stripe stay blocked. Commit `30322fb` promoted; the build rule is back to "Don't build anything". All ten cron jobs enabled. Undo: promote `b94a3a2` and disable the cron jobs.

[AI: claude-code] [DATE: 2026-12-23] [AREA: super-agent] [STATUS: done — awaiting founder review]
First run against the real model, by hand in the demo shop with six questions, not the eval suite (no model key here). Good: job money by service, open quotes, customer history, no invented discount, nothing claimed as done.
Wrong, fixed on `claude/super-agent-fixes-20261223`: (1) `business_today` always failed, because the owner's session can't read `lead_workflows`; it now uses `list_lead_intake_review`. It had no test. (2) "2pm the same day" was staged for today instead of the booking's day; a bare time now keeps the booking's day in code. (3) Conversations ran the older read-only assistant; with the switch on, both boxes use the Super Agent. (4) Raw Markdown and emoji showed in chat; `src/lib/chat-text.ts` draws plain lines. (5) It said a discount could be added in Approvals, which isn't possible.
This changes the Super Agent's instructions, so `eval/super-agent.eval.test.ts` is still owed a run with a key.

[AI: claude-code] [DATE: 2026-12-23] [AREA: release] [STATUS: done — the founder said yes in session]
PR #197 merged and published (`67c6597`). The build rule is back to "Don't build anything". Asked again in the demo shop, the questions it got wrong are right: the full catch-up with all seven approvals, Mei moved on her own Monday, no discount promised in Approvals, plain text. Undo: promote `30322fb`.

[AI: claude-code] [DATE: 2026-12-23] [AREA: learning] [STATUS: done — awaiting founder review]
Learning loop on `claude/learning-loop-20261223`. Harry asked in session for the agent to keep getting better. Reuses the reviewed memory store; no migration, no env change. After an owner edits and approves a text or email, one small model call (Haiku) may suggest one house rule; nothing is kept without the owner's tap. `remember` lets them tell the Super Agent a rule, which waits in Settings, Knowledge. Approved rules go to every drafter, the Super Agent and the conversation agent. See the note in `docs/architecture/GRADIA_MEMORY.md`.
Also: the conversation agent never saw the shop's knowledge and now does, except notes holding a price or clock time; knowledge search falls back to word matching when embeddings fail, which is the live state today because `api.openai.com` is still blocked in Production.
Owed: `eval/lessons.eval.test.ts`, `eval/super-agent.eval.test.ts` and `eval/conversation-agent.eval.test.ts` with a model key.

[AI: claude-code] [DATE: 2026-12-23] [AREA: scale] [STATUS: done — awaiting founder review]
Harry asked whether the shared accounts hold up with many shops. Fixed on `claude/scale-20261223`: (1) usage totals read at most 1,000 rows (`max_rows`), so a shop sending 1-credit messages could never reach its 1,200 credit limit, and voice minutes, margin, reconciliation and the spend alert could undercount; `allRows` pages them. (2) The automations job ran one shop at a time and only ever saw 500; it now runs 8 at once, in full, stops at 230 seconds and starts at a different shop each run. Reminders and no-show confirmations run 6 at once and stop at 45 seconds. (3) Ask Gradia waits and retries when the shared AI account is busy, and never shows the owner the provider's error text.
Not fixed: the spend ceiling only alerts, and only nightly; `runScheduledAgents` still runs one agent at a time inside 60 seconds; the per-minute limiter is not atomic; ops alerts need `OPS_ALERT_WEBHOOK_URL`. Accounts to upgrade or get approved before volume: Supabase (Free, no backups), Anthropic tier and monthly cap, Vapi call lines, Google verification, Meta app review, Twilio carrier registration. No migration, no env change. Found by reading code and provider docs, not by a load test.

[AI: claude-code] [DATE: 2026-12-23] [AREA: packages] [STATUS: done — awaiting founder review]
Packages and shared-account protection on `claude/saas-foundation-20261223`. Harry asked in session for an 85% margin, packages that build into each other, overflow calls, limit alerts and a spending stop.
Packages (`src/lib/packages.ts`): Core $199, Growth $499 (receptionist, campaigns, manager approvals), Scale $999 (autopilot); one-time packs of 1,000 credits $35 and 50 minutes $60. `eval/packages.test.ts` fails if any of them drops below 85% at full use. AI answers now use credits by what they really cost. Gates are on the server; seats are enforced in the database. Stripe is always re-read to decide a shop's package (`plan-billing.ts`), so repeated or late events are safe. Checkout stays closed until `GRADIA_CHECKOUT` is "true". Shops already active become Scale so nothing they have is taken away. Unused credits no longer roll over.
Shared accounts (`platform-limits.ts`): alert at 70% and 100% of the daily spend, AI month, database and call lines, once a day each; at 100% of the daily spend ($50 unless set) new AI work and sends stop until midnight UTC. Checked every time the automations job runs, so spending can pass the limit by up to one interval. If the stop can't be read, work continues and each shop's own credit limit still holds. Alerts need `OPS_ALERT_WEBHOOK_URL`.
Calls: when every line is busy or the minutes are used up, calls ring the owner's transfer number, never the shop's own line. Follows Vapi's documentation and is NOT tested on a real call. Vapi can't reserve lines per shop.
Migration `20261226120000_packages.sql` tested on local PostgreSQL 16, not applied to production here.

[AI: claude-code] [DATE: 2026-12-23] [AREA: release] [STATUS: done — the founder said yes in session]
Harry approved merging and publishing #198, #199 and #200 and the packages migration. #198 and #199 were promoted first (`a5c6a21`). Then `20261226120000_packages.sql` was run in the production SQL editor in one transaction with its history row. Before: 151 versions, guard function matched the repository by hash. After: 152 versions, three function hashes match, 3 active shops on Scale and 4 free shops on Core, 28 customers and 7 members unchanged, nothing new callable by anon or authenticated. Then #200 was promoted (`879c855`). The build rule is back to "Don't build anything". Undo the code by promoting `a5c6a21`; the database change is additive and can stay.
Stripe (live account): created "Gradia Core plan" $199, "Gradia Growth plan" $499, "Gradia Scale plan" $999 a month, and one-time "Gradia 1,000 extra credits" $35 and "Gradia 50 extra call minutes" $60, with the lookup keys in `packages.ts`. The customer portal allows switching between the three: upgrades charge the difference now, downgrades start next period. The older products were left alone.
Not done: checkout is off, Stripe is still blocked, and the only webhook points at trygradia.com, which answers 404. A new endpoint and its signing secret are needed first. OpenAI is still blocked in Production (waiting on the founder's passkey).

[AI: claude-code] [DATE: 2026-12-23] [AREA: brand] [STATUS: done — awaiting founder review]
Harry asked in session for branded, outcome-first language instead of "AI assistant" and "AI receptionist". One source, `CREW` in `strings.ts`, now names the jobs; packages, upgrade notes, Home, Settings, Activity and the new crew page (`/agents`) read from it. The custom agent builder is folded under it, unchanged. UI wording only: no prompt, model, tool or permission changed, so what Gradia calls itself in a chat or on a call is still the eval-locked wording.

[AI: claude-code] [DATE: 2026-12-23] [AREA: release] [STATUS: done — the founder said yes in session]
PR #201 (the crew branding) merged and promoted (`539e82e`), build rule back to "Don't build anything". Stripe descriptions for the three plans and the credits pack now use the crew names. Checked live in the demo shop: crew page, billing, setup, and Ask Gradia answering an open quotes question correctly. Undo: promote `879c855`.

[AI: claude-code] [DATE: 2026-12-23] [AREA: brand] [STATUS: done — awaiting founder review]
Leftovers found in that live check, on `claude/brand-leftovers-20261223`: messages still quoting the retired "+$29/mo" voice add-on and "$10 / 950 credits" pack, and the old "receptionist" names in channel, agent and error text. A test now fails if a retired price returns. Left alone on purpose: the assistant's own tool text (`bi-tools.ts`) and `persona.ts` need an eval run first, and the privacy notice keeps its plain wording.

[AI: claude-code] [DATE: 2026-12-23] [AREA: release] [STATUS: done — the founder said yes in session]
PR #202 merged and promoted (`9cbd248`); build rule back to "Don't build anything". Undo: promote `539e82e`.

[AI: claude-code] [DATE: 2026-12-23] [AREA: limits] [STATUS: done — awaiting founder review]
Hard limits on `claude/limits-20261223`. Harry asked in session for user limits, hard blocks when credits run out, matching names everywhere and the old packs gone.
Found: approving a text or email never checked credits; texts an owner sent directly were neither checked nor counted; shops without a package still had incoming messages read by AI at Gradia's cost; the daily spending stop covered only some paths; any subscription checkout carrying a shop id could activate that shop.
Now `creditStop` guards every paid path before money or a customer's approval is spent, and `eval/limits.test.ts` fails if a new paid caller has no stop. Out of credits: nothing is sent or answered by AI, incoming texts and emails are still saved, website and Facebook leads still arrive. Out of minutes: the next call rings the transfer number. Seats: an invite past the limit is refused. A banner on every page warns at 80% and says what stopped.
Known limits: things running at the same instant can go slightly past zero; a batch of custom jobs is checked once at its start; a live call isn't cut off (10-minute cap); while out of credits a new text or email shows in Conversations without a lead card.
Removed: the old subscription, $10 pack and add-on code and the `STRIPE_PRICE_*` settings.
Names: screens now say shop, package, call minutes, custom job and Gradia Crew. Code identifiers, database names, prompts, tool text and the privacy notice are unchanged. No migration, no env change, no prompt or model change.
Stripe (live), same day: archived "Gradia Credit Pack" $10 and "Gradia Minute Pack" $10, which nothing used (no subscriptions, no payment links). Undo: open the product, menu, Unarchive. The old Core $99, Pro $149 and Operator $249 plans are still active, waiting on the founder.

[AI: claude-code] [DATE: 2026-12-23] [AREA: release] [STATUS: done, the founder said yes in session]
Merged PR #203 and published `c29921e`. Archived the old Core $99, Pro $149 and Operator $249 plans in live Stripe (no subscriptions on them). Vercel, Production: `api.openai.com` added to `NO_PROXY` and redeployed. The live test then showed OpenAI refuses the saved key (401), so memory search stays off until Harry puts a new key in `OPENAI_API_KEY`. Notes saved meanwhile have no search data and nothing backfills them.

[AI: claude-code] [DATE: 2026-12-24] [AREA: gradia-does-the-work] [STATUS: awaiting founder review]
Branch `claude/gradia-does-it-20261224`. Harry, in session: "Sounds safer… I want 2 packages… go ahead", after a plan to remove the choices, chase leads, put the models behind one switch, and try it in the demo shop first.
**This reverses approval-first for shops where it is switched on.** See the December 24 addendum in `AUTONOMY_APPROVAL_MODES.md`. It is off for every shop until Gradia sets `shops.run_mode`, and those shops behave as before.
Run mode: `src/lib/runs.ts` (what is routine, what waits, holds, retries), `src/lib/run-new-leads.ts` (add a new website or Facebook lead, quote it from the menu or ask for what's missing), run right after each form, Facebook lead, text, email, call or accepted quote, and every five minutes. One Start/Pause card on Home and Settings with today's results. For those shops the older choices (autonomy, Shadow Mode, follow-up switches, Control Center link) are hidden, not removed.
Lead check-ins on days 1, 3 and 7 (`lead_chase`), only where run mode is set. By text, days 3 and 7 need the person's yes to offers; by email they carry the address and unsubscribe link.
Models: `src/lib/models.ts` is the one place a model is named; `npm run scorecard` runs the evals against a candidate. **It has never been run**: no model key here.
Packages: Core $199 (5 people) and Growth $499 (20 people, calls, campaigns, Keyholders). Scale is no longer offered; a shop on it keeps it. Both keep 85% with everything used.
Migration `20261227120000_gradia_runs.sql` must be applied before this code goes live.
Verified: unit suite, types, lint, build, all migrations on a local PostgreSQL 16. The whole loop is in `eval/integration/gradia-runs.int.test.ts` (CI).
Not built: the daily summary email (Home shows today's results), reading photos, Instagram and Messenger, deposits. Texts still need Twilio unblocked, so in real shops this works by email only today.
Automatic bookings now always run the calendar conflict check and the no-overlap write, even while `NEXT_PUBLIC_GRADIA_CONFLICT_ENFORCEMENT` is off (that setting still decides for people's own approvals). CI caught it: with the setting off, Gradia could not tell whether a time was free and handed every booking to the owner.

[AI: claude-code] [DATE: 2026-12-24] [AREA: release] [STATUS: done, the founder said yes in session]
Harry approved, in session: the run-mode database update, merging and publishing PR #204, turning Gradia on in the demo shop only, and archiving the $999 Scale plan. `20261227120000_gradia_runs.sql` was run in the production SQL editor in one transaction with its history row; the pasted file matched the approved commit by hash. Before: 152 versions, the four replaced functions matched the repository by hash. After: 153 versions, eight function hashes match, anon can run none of the new functions, record counts unchanged. Then `87090d7` was promoted. Undo the code by promoting the redeploy of `c29921e`; the database change can stay. The build rule is back to "Don't build anything". Stripe (live): `Gradia Scale plan` archived, no subscriptions on it.
Demo shop only: `is_demo` true, `run_mode` released as paused, then started with the Start button. Live test with a made-up person (Riley Brooks (Demo)): website form, $420 menu quote texted, accepted for Dec 29 at 8:00, booked and confirmed, no approval pressed. No provider was called. Every other shop still has `run_mode` empty.
Found, not fixed: (1) open times include Christmas Day and New Year's Day, because hours are weekly only, so Gradia would book a holiday by itself; (2) the public quote page still says the shop confirms the time before it's booked, which isn't true where Gradia is on; (3) a message shows as "delivery not confirmed" for a few seconds while it is being saved; (4) Stripe's Core and Growth descriptions still say 3 and 8 people, the app gives 5 and 20.

[AI: claude-code] [DATE: 2026-12-24] [AREA: shop-playbook] [STATUS: awaiting founder review]
Branch `claude/playbook-20261224`. Harry, in session: "Go ahead and add that because we need that… if they just add a calendar, Gradia can automatically learn that and keep learning forward."
Playbook page (`/playbook`, in the rail where Setup was; Setup is linked from it): what's left before Gradia can start, calendar, services, hours, days off, cars at once, offers, what's winning, house rules, weekly note. The header pill now says what is left to confirm and disappears when nothing is.
Setup: business, calendar, prices, hours, (customers, only with a package), leads. Hours and prices left step 1. Hours come filled in from the calendar. The starter menu no longer carries example prices into setup.
Learning: `calendar-learning.ts` counts a year of the shop's own calendar into hours, cars at once, job lengths, missing services and days off. No model. No title, guest or place is stored. It runs when the calendar is connected and once a week per shop. Each finding is a yes-or-no question.
Prices: pasted lists are read by rules. Website and photo reading (`provider-boundary/menu-reader.ts`) is built but **off** (`GRADIA_MENU_READER`) until `eval/menu-reader.eval.test.ts` passes with a real key; it has never been run.
Bookings: big US holidays and days off are closed, jobs can overlap up to the number of cars the owner set, an all-day note like a birthday no longer blocks the day, and a shop with no known calendar or hours offers no open times instead of guesses. The quote page stops saying the shop will confirm where Gradia books by itself.
Weekly note: Mondays, by text where the shop can text, otherwise to the owner's sign-in email. Email needs the operational sender (Resend settings), which production doesn't have.
Migration `20261228120000_shop_playbook.sql` must be applied before this code goes live. Shops already running when it is applied keep running, but their quotes and bookings wait for the owner until the basics are confirmed (today that is only the demo shop).
Also added: `.github/workflows/scorecard.yml`, a button that scores the AI on GitHub. Needs the secret `ANTHROPIC_API_KEY`. Never run.
Verified: unit suite, types, lint, build, every migration on a local PostgreSQL 16 plus its rules by hand, the screens on desktop and phone sizes with sample data. The database path is in `eval/integration/gradia-runs.int.test.ts` (CI).
Not built: deposits, team members' own hours, prices from Square or Jobber.

[AI: claude-code] [DATE: 2026-12-24] [AREA: release] [STATUS: done, the founder said yes in session]
Harry approved, in session: the Playbook database update, merging and publishing PR #205, confirming the demo shop's Playbook, and correcting the Stripe plan descriptions. `20261228120000_shop_playbook.sql` was run in the production SQL editor in one transaction with its history row; the pasted file matched the approved commit by hash. Before: 153 versions and `set_run_mode` matched the repository. After: four function hashes match, anon can run none of them, row security is on for the three new tables. Then `78f32c4` was promoted. Undo the code by promoting `87090d7`; the database change can stay, but Start is refused until a shop's basics are confirmed. The build rule is back to "Don't build anything". Stripe (live): Core now says 5 people, Growth 20.
Checked live: the Playbook, Home and first setup step in the demo shop, and an open demo quote (New Year's Day isn't offered, and the page no longer says the shop confirms the time). The only errors in the logs are OpenAI refusing the saved key. Every other shop still has `run_mode` empty.
Direction from Harry, same session: sell to mid-size shops, not solo owners, and assume a shared business calendar rather than a personal one. Screens' looks come later.
Found, not fixed: Gradia reads only the connected account's main Google calendar. A shop that keeps one calendar per bay or technician would have jobs Gradia can't see, so it could offer a taken time. No real shop is running, so nobody is affected today. Fix before the first one starts.

[AI: claude-code] [DATE: 2026-12-24] [AREA: shop-calendars, models] [STATUS: awaiting founder review]
Branch `claude/shop-calendars-20261224`. Harry, in session, said yes to several shop calendars, saved an Anthropic key for scoring, and set the size he sells to at 5 to 25 people.
**Found: reading Google Calendar never worked live.** Gradia asked for events with POST; the provider's published specification has only GET, and without signing in it answers POST with 404 and GET with 401. So connecting a calendar on its own always failed its first check, and conflict checks came back "unchecked". Earlier entries here that say Gradia checks Google before booking were true of the code and tests, not of production. Fixed, with paging (one page was read before), the `dateOnly` all-day format, free time and cancelled meetings. Still not run against a real connected account.
Calendars: `shop-calendars.ts`. After connecting, the owner ticks which calendars are the shop's and which one takes Gradia's bookings. Until they do, the shop counts as having no known calendar: no open times, no automatic booking, no Start. One calendar on the account needs no question. All of them are read before a time is offered; one that can't be read fails the read. "Closed" shuts the shop only on the main calendar, on another it takes out one bay. An entry on two calendars counts once. No migration: choices are in `settings.calendar.google`.
Models: first real scores. Haiku 4.5 with Sonnet 4.6: 87. Haiku 5.5 with Sonnet 5.6: 98 (74 of 75). Those are now the defaults; `GRADIA_MODEL_FAST` and `GRADIA_MODEL_SMART` switch back without a release. The newer ones needed: no temperature, room to think, thinking blocks sent back whole in the Ask Gradia loop, and no forced tool use on Sonnet. Without that last one the draft check would have failed quietly and passed everything, so it and the job planner are now on the scorecard.
Replies always carry the shop's name, added in code when the model forgets. A reply may name a time that isn't open only to say no to it.
Prices: reading a website and a photo passed live, including the founder's own site (40 services, 15 cents). Still off until `GRADIA_MENU_READER=true` is set. Rows with no price or time no longer block saving a long list.
Packages: Growth covers 25 people (was 20). Seats cost nothing, so the margin is unchanged. Stripe's description still says 20.
Known: `/auth/accessToken/{id}` (token refresh) isn't in the provider's specification either and answers 404. It only runs for a stored expiry, which the specification says it never sends.
Not run: a real calendar, a real email.
