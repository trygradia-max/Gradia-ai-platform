# Demo readiness: one-customer story, 2026-12-01

Branch `claude/investor-demo-readiness`, base `479daa7` (origin/main). Local evidence only: nothing here is hosted, deployed or provider-backed. Presenter steps: [INVESTOR_DEMO_RUNBOOK.md](INVESTOR_DEMO_RUNBOOK.md).

## How it was checked

- **App:** production build (`next build --webpack`, Next 16.4.6) served by `next start` on `127.0.0.1:3140`, with the macOS sandbox denying every outbound connection except the local database. No provider credentials were present.
- **Data:** the disposable `gradia-release-acceptance` Supabase stack (134/134 migrations, this tree's exact ledger, found empty and idle). One synthetic owner and shop, `Cascade Auto Spa (Demo)`, created through the real onboarding UI. Sign-in used the release acceptance's one-time-link exchange (not the mailbox step), then `npm run seed:smoke`.
- **Browser:** Chrome (headless), 1280×900 and 390×844, dark theme, `en-US`, `America/Los_Angeles`. Every outside request was refused and logged (none were attempted). Checks per page: horizontal overflow, content clipped past the right edge, axe `wcag2a`/`wcag2aa`, console errors and failed requests.
- **Same walk twice:** before on `479daa7` with its seed, after on this branch with the new seed.

## The journey

| | Before (`479daa7`) | After |
| --- | --- | --- |
| Home | Two items for two different people. No reason, no proposal. Recent activity said "Handled SMOKE: Ada Ceramic" for a quote nobody had decided | Two items for one returning customer. Each says **Why** (decision log), **Gradia proposes** (the change, "Nothing is sent"), and needs approval |
| Context | Customer record had no vehicle and no quotes. Its lead said "hasn't booked" beside a confirmed booking for the same service | Record shows **Waiting on you**, the vehicle with its size (Truck / SUV), her past job and her message |
| Next action | **Review** on the draft quote opened an empty note editor. Both buttons failed ("Note can't be empty", "Edit type doesn't match the pending action") | Draft quote reviewed as shown: services, today's menu price ($700 for her saved size), why, what approving does |
| Approval | The quote's button said **Send it**. Approving a quote or a lead toasted **"Sent — it's on its way."** Nothing had been sent | **Create draft quote** → "Draft quote created. Nothing was sent." **Save the lead** → "Lead saved. Nothing was sent." Each toast has **View result** |
| Outcome | "This one's been approved — nothing more for us to do here." No result, no link. The draft appeared only under Customers → Quotes, labelled "drafted from a call" (there was no call) | Decision record: "$700 · Draft, not sent", with **Open customer record** and **Open Quotes**. Record, Activity and Home show the draft and the reason |
| Clicks | Story could not be finished from Home | **7 clicks** from Home to the result on the customer record, at 1280 and at 390 (automated walk, about 10 s) |

Screenshots (synthetic data): [before Home](evidence/2026-12-01/before-home-desktop.jpg) · [after Home](evidence/2026-12-01/after-home-desktop.jpg) · [before queue](evidence/2026-12-01/before-approvals-desktop.jpg) · [after queue](evidence/2026-12-01/after-approvals-desktop.jpg) · [before quote review](evidence/2026-12-01/before-quote-review-dead-end.jpg) · [after result](evidence/2026-12-01/after-quote-result-record.jpg) · [before record at 390](evidence/2026-12-01/before-customer-390.jpg) · [after record at 390](evidence/2026-12-01/after-customer-390.jpg).

## Confirmed blockers and fixes

Each was observed in the browser on `479daa7` before any change.

1. **False "sent" after approval.** Every approval toasted "Sent — it's on its way.", including a lead and a draft quote. Now each action type has its own result message; only a text or email says sent.
2. **Draft-quote card.** The button read "Send it" (also on reschedule and cancellation), and the card showed no service or price. It now reads "Create draft quote", lists the services with a menu-price preview, and states what approving does. The preview is computed by the executor's own matching (`matchMenuServices`, `matchCustomerVehicle`, now shared with it). It is labelled "Priced again when you approve", and is omitted rather than guessed when it can't be computed.
3. **Dead-end review.** A draft quote, reschedule or cancellation opened a note editor that could never save. These are now reviewed as shown, with Approve and Drop through the same approval engine.
4. **Wrong queue heading.** "2 replies need your review" for a lead and a quote. Now "2 items need your review".
5. **Activity narrated undecided or dropped work as done.** "Handled …" for a waiting quote, "Logged a lead" for a waiting lead, "Texted …" for a dropped text. Titles now follow the recorded outcome. A handled record change links to its decision record, and a created quote shows its status and total.
6. **No result after a decision.** The decided record shows what was produced and links it. A drop says nothing was created or sent. An approval without a recorded result says "result not confirmed".
7. **Record lacked context.** Added the vehicle with its size, quotes, and open proposals for the person ("Waiting on you").
8. **Invisible content with Reduce motion.** With the OS setting on, the Approvals queue (a 470 px block), customer timelines, the Ask Gradia chips and 36 blocks of `/how-it-works` stayed at opacity 0. The server renders the hidden start state, and the client never animated to "show". Fixed in the three shared wrappers.
9. **Broken widths.**
   - At 390: the customer record ran to 461 px and Activity to 414 px of 358, with the overflow clipped out of reach.
   - At 1280: Calendar used 560 of 984 px ("10:00 A", "SMOKE…"), Approvals 592, Activity 685, and the Customers tabs jumped between 687 and 984.
   - Cause: `mx-auto` pages without `w-full` inside the flex shell, plus auto-sized grids. Fixed with `w-full` and `minmax(0, …)` columns.
10. **Raw values in selects.** "quote_sent" on mobile pipeline cards, "new" in two lead-status selects, record UUIDs in the New quote customer and vehicle selects. They now show labels, and the stage picker has an accessible name.
11. **Demo data did not tell a story.** The lead and the quote were for different people. The quoted customer was already booked. "SMOKE:" names and "[smoke-seed]" text appeared on cards, notes and the job card. There was no conversation and no reasons. The seed is now one coherent, labelled story; see the runbook. `Clear demo data` and `--clean-only` also remove what approving created.
12. **Unproven "from a call".** The timeline note and the quotes list said a draft came from a call when no call existed. The note now says so only for proposals the receptionist staged from a call, and the list says "drafted by Gradia".

Also fixed on the path:

- The pipeline card's panel now links to the customer record.
- The Call review pointer moved below the queue it was pushing down.
- The editor button "Save & save the lead" now reads "Save the lead".
- Timeline role labels now use the AA-safe muted token.

Not changed: approval authority, executors (apart from the shared matching helpers and that one note), tenancy, RLS, consent, billing, providers and schema. Approval stays approval-first; nothing new can send, book or price.

## After, measured

- 13 story pages × 2 sizes: no overflow, no clipped content, no console errors, no failed or outside requests.
- 23 owner routes at 390: no clipped content.
- Axe: clean except one existing item on mobile pipeline cards: `nested-interactive` (a stage select inside a card that is itself a button).
- Reduced motion: every checked route visible (Home, Approvals with items, a customer timeline, Activity, Conversations, Settings, Receptionist, `/how-it-works`).
- Settings → Clear demo data after both approvals: removed 20 rows, 0 demo rows left (including the created lead and draft quote).

## Checks

Listed in the work log entry for this commit.

## Not proven here

- Anything hosted: sign-in by real email or Google, a deployed build, hosted data.
- Providers: sending, delivery, voice, Meta, email reply, Stripe.
- Model quality: the proposals and their reasons are seeded stand-ins.
- Safari, Firefox, a screen reader, and 200% zoom.

## Residual risks

- ~~**Shop time zone.**~~ Resolved on 2026-12-02 (`claude/shop-timezone`). Onboarding now requires the owner to confirm a named IANA zone, Settings can change it safely, and Home, Calendar, job details, rescheduling, Block time, working hours, and demo seeding use the same shop clock without changing stored appointment instants.
- ~~**Quote not linked to the lead.**~~ Resolved on 2026-12-02 (`claude/quote-lead-continuity`, see the update below). Drafts from voice and Call Copilot proposals are still not linked: those paths do not name a lead yet.
- **Price preview can change.** The preview and the draft can differ if the menu or the vehicle's size changes between reading and approving. The card says so.
- **Outside script on Settings.** `/settings` and `/control-center` try to load an outside payments script.
- **Hydration warning.** Onboarding logs a hydration warning with reduced motion on.
- **Animation flag.** Axe flags contrast on a card while it fades out.

## Update, 2026-12-02: the draft quote is linked to Ada's lead

Branch `claude/quote-lead-continuity`, base `f0bc492`. Same method as above: production build in the sandbox, the disposable acceptance stack (135/135 migrations, reset from this branch), a new synthetic owner and shop `Lead Link Auto Spa (Demo)` made through the onboarding UI, the seed, then an automated click-through at 1280 and 390. The synthetic owner and shop were removed afterwards.

| | Before (`f0bc492`) | After |
| --- | --- | --- |
| Approving the quote before the lead | Created an unlinked draft | Refused: "Save or drop the lead first. Nothing was created." No customer, lead or quote is written; the card stays |
| Decision record | "$700 · Draft, not sent" | "$700 · Draft, not sent · Linked to the lead for Ada Rivera (Demo)", plus **Open pipeline** |
| Pipeline card | No amount: the lead had no quote | "Draft $700", still in New |
| Card panel | **Quote this** (a second quote) | "Draft quote, not sent · $700 · Review it, then send it from Quotes." and **Open Quotes**; no "Quote this" |
| Database | `quotes.lead_id` and `leads.quote_id` empty | Point at each other, same shop, same customer; one draft; nothing sent or booked; lead stage unchanged |

Both sizes: every check passed (8 clicks from Home to her pipeline panel, plus one deliberate early **Create draft quote** to show the refusal), no overflow, no console errors, no failed or outside requests. Axe: the two existing items only (the fading toast's contrast after "Lead saved", and `nested-interactive` on mobile pipeline cards).

Cleanup with the link in place: after approving the seeded lead and then its quote, both **Clear demo data** and `npm run seed:smoke -- --shop <SHOP_ID> --clean-only` removed the linked lead and draft with the rest of the demo, and kept a real lead and its linked draft in the same shop (integration suite `eval/integration/demo-lead-quote-cleanup.int.test.ts`). Both links are `ON DELETE SET NULL`, so neither side can block a delete.

Found and fixed on the way: **Drop it** on a draft-quote proposal showed "Unsupported action_type: create_quote" although the drop had been saved. It now drops cleanly.

Still open: a draft from a voice call or Call Copilot is not linked (the proposal names no lead, and Gradia does not guess one). If the confirmation of an approval is lost after the database saved the draft, the proposal returns to the queue: approving it again shows the same draft, dropping it leaves the linked draft in place.
