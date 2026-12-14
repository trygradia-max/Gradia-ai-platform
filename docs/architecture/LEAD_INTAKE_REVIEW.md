# Intake review visibility — October 2, 2026

This bounded slice exposes unresolved intake to humans; it does not resolve an
identity or activate a channel. It continues MVP implementation sequence step 3.

The Chief of Staff dashboard shows five recent unresolved workflows inside its
existing needs-you section. Its heading stays unresolved when intake exists or
cannot be loaded. A separate `/intake` view provides pages of 20 workflows and a
workspace selector. Owners reach it from Home; managers reach it through the
existing team workspace link. It uses the same intake records, not a second inbox
or a second settings screen.

`list_lead_intake_review` accepts only a shop selector and bounded page parameters.
Its fixed-search-path database function checks the authenticated user's current
active membership: the actual shop owner, or a manager explicitly granted
`crm.read`. Staff, revoked members, other-shop owners, anonymous callers and a
service client without a user session are denied. Clients still have no direct
read/write grant on intake tables. The function explicitly scopes and joins both
workflow and latest envelope to the selected shop and returns only presentation
fields, never internal evidence references. Reads grant no command authority.

Cards show source, received time in UTC, event revision and safely escaped submitted
fields. Meta cards explicitly say contact details have not been retrieved. Payload
strings are evidence supplied by the sender, not instructions, resolved identities,
or consent. Viewing has no write side effects. The full view does not cache queue
results across requests. Stable received-time/UUID ordering bounds each page;
concurrent arrivals may shift offset pages and can require a refresh.

## Current limits and next dependency

- Read-only: no resolve, dismiss, assignment or acknowledgement action yet.
- Only the latest envelope appears per workflow; a full evidence timeline remains
  future work. Event count/revision is visible so multiple submissions are not
  represented as one original event.
- The existing SMS path can already have created a separate customer/lead; this
  queue never assumes a contact-text match is identity confirmation.
- Website-form intake remains owner-authenticated. Meta contact retrieval and
  shop connection setup are not implemented by this slice.
- A manager needs an explicit CRM-read grant; assignment-only staff cannot see
  unassigned inbound contact details.
- Existing localhost preview runs on another worktree/schema. It was preserved,
  not claimed as a browser-tested preview of this change. Static rendered-component
  tests cover escaping, truthful errors and Meta explanations; live browser and
  accessibility acceptance are still required before release.
- Next: reviewed identity/customer/vehicle linking with stale-review protection,
  durable actor attribution and an atomic workflow transition. No automatic
  identity or consent inference, and no second approval executor.

## Verification

Node 22.23.2: 1,128 unit tests passed (four intentional live skips; 99 files),
278 integration tests passed (zero skips; 28 files). New coverage includes session
RPC boundaries, failed/malformed reads, safe rendered content, tenant separation,
manager grant removal/revocation, staff denial, direct-table mutation denial,
stable pagination and no business/communication writes on viewing.

All 79 migrations applied from zero to the unlinked `gradia-record-fresh` stack;
its ledger exactly matched disk. The existing merge-failure fixture was installed.
All 26 tenant relationship definitions, tenant/photo inconsistent-data refusal
probes and the atomic-record rollback/ACL probe passed. No shared database touched.

Commands use the existing outbound-denying Node runner:
`node scripts/isolated-check.mjs unit`, `integration --fresh`, `lint`, `build`,
then `types`. Fresh initialization:
`supabase --workdir .local-tools/record-fresh db reset --local --no-seed`;
`python3 scripts/verify-agent-record-migration.py --fresh`. Existing tenant/photo
probes were run with their fixed target/config names substituted in memory for the
same disposable stack. No real provider, auth email or model call was made.

Final lint, offline production build and post-build typecheck passed on the final
UI. Whitespace and changed-file credential/runtime-artifact scans passed. Original
founder checkout and CONTEXT.md hash were preserved. This slice is committed locally;
no push, merge, deployment or production migration is included.


## Owner-reviewed customer linking — October 2, 2026

This follow-on supersedes the read-only limitation above. The existing `/intake`
queue now lets the actual active shop owner search up to 20 same-shop customers,
explicitly select one and confirm the identity. CRM-read managers retain read-only
access. This does not infer consent, create a customer, link a vehicle, qualify a
lead, dismiss an intake or send a communication. New customers still use the
existing CRM. No additional settings screen or execution engine is introduced.

Migration `20261002140000_intake_identity_link.sql` is migration 80. A session-only,
fixed-search-path RPC serializes on the shop and workflow, verifies active ownership,
the reviewed workflow revision and the exact current customer snapshot, then writes
the customer link, revision and actor-attributed decision in one transaction. A
unique command identity makes exact retries idempotent; changed bindings and stale
reviews fail closed. Concurrent distinct decisions have one winner. No direct
client table-write grant is added. Auth-user deletion can null historical actor IDs.

Additional evidence, including late arrivals, reopens identity review. Duplicate
provider events do not reopen it. Event count now counts envelopes, separately from
the workflow revision which also includes human decisions. Customer deletion retains
the workflow with a nullable link; future qualification must require a live owned
customer rather than trusting state alone. The existing atomic customer merge now
moves the workflow link to the surviving customer. Historical decision snapshots
retain the original reviewed identity; consent-preservation logic is unchanged.

### Verification and limitations

Node 22.23.2, final implementation:
- 1,134 unit tests passed in 100 files; four intentional live-provider skips.
- 287 integration tests passed in 29 files; zero skips, synthetic data only.
- Lint, offline production build and post-build typecheck passed.
- All 80 migrations applied from zero and exactly matched the disposable ledger.
- All 26 existing tenant relationship definitions and tenant/photo refusal probes
  passed. The atomic-record rollback/ACL probe passed.
- Nine new database cases cover concurrent retries, competing decisions, unauthorized
  and foreign references, stale/forged snapshots, evidence reopening, immutable
  command bindings, injected rollback, scoped search, and merge success/rollback.
- Six new action tests cover validation, success/retry, failed or malformed replies
  and uncertain outcomes. No automatic retry is attempted.

The first integration run found one obsolete assertion that workflows had no
`customer_id` column. It now asserts that intake leaves the new column null, retaining
the no-automatic-identity guarantee. The final full suite passed after this correction.

Exact commands (using the isolated Node 22 runtime):

```sh
supabase --workdir .local-tools/record-fresh db reset --local --no-seed
node scripts/isolated-check.mjs unit
node scripts/isolated-check.mjs integration --fresh
node scripts/isolated-check.mjs lint
node scripts/isolated-check.mjs build
node scripts/isolated-check.mjs types
python3 scripts/verify-agent-record-migration.py --fresh
git diff --check
```

The test-stack setup installs `tests/sql/merge-failure.sql` and
`tests/sql/intake-link-failure.sql` only in the disposable database; neither fixture
is a production migration. Existing tenant/photo probes were executed with only
the fixed target/config names substituted in memory to `gradia-record-fresh`.
The workflow link uses a same-shop composite foreign key with nullable deletion.

The queue still displays only the latest envelope, not a complete evidence timeline.
An owner must check the existing customer/conversation separately; multiple or
late submissions are not yet fully reviewable here. Linked workflows disappear
from the unresolved queue, with success feedback, but a completed-decision history
screen and qualification continuation are not implemented. Interactive browser and
accessibility acceptance remain required. These limitations prevent treating this
slice as a complete sellable intake workflow.

The prior read-only slice (`81d086f`) is now pushed. This customer-linking slice is
committed locally separately. Shared Supabase, providers, deployment settings and
the protected founder checkout were untouched. This is not pilot activation.


## Evidence and decision history — October 2, 2026

The customer-linking slice at `adcfdf9` is now pushed. This next local slice adds
`/intake/[workflowId]?shop=...`, reached from each existing queue card. It supersedes
the latest-envelope-only visibility limitation: the separate read-only history
shows all submissions and owner identity decisions in bounded pages of 20, ordered
by durable workflow revision. Received and recorded times are shown independently,
so late evidence remains visible in its actual recording order. Queue previews are
explicitly labelled as the latest submission.

Migration `20261002150000_intake_history.sql` adds one fixed-search-path, stable,
session-only read function. It authorizes the actual active owner or an active
manager with `crm.read`, then scopes workflow, transitions and envelopes to the
shop. Anonymous callers, service clients without a user session, staff, foreign
workflows and revoked membership/grants are denied. No table grants or relationships
change. Returned evidence is restricted to customer-facing submission fields;
provider identifiers, internal evidence references and command IDs are omitted.

History also remains readable for completed links. Decisions display the original
customer snapshot and owner user ID, explicitly separated from current customer
state; deleted actors have a truthful fallback. A missing current customer shows a
hold warning. Reading cannot qualify a lead, restore a customer, grant consent,
change a workflow or send a communication.

Continuation pages carry the workflow revision. A changed revision fails with an
explicit refresh-required state rather than mixing versions across pages. Each
request independently checks current permissions. No cross-request cache is used.
Database/read failures remain errors, never an empty-history claim.

### Verification

Node 22.23.2 final checks passed:
- 1,144 units in 101 files; four intentional live-test skips.
- 293 integrations in 30 files; zero skips.
- Lint, offline production build and post-build typecheck.
- Fresh initialization applied all 81 migrations; the ledger exactly matched disk.
- All 26 reviewed tenant relationship definitions, tenant/photo inconsistent-data
  refusal probes and the atomic-record rollback/ACL probe.
- Whitespace and changed-file credential, runtime-artifact and machine-path scans.

Commands: `node scripts/isolated-check.mjs unit`, `integration --fresh`, `lint`,
`build`, then `types`; `supabase --workdir .local-tools/record-fresh db reset --local
--no-seed`; `python3 scripts/verify-agent-record-migration.py --fresh`; `git diff
--check`. Both existing synthetic failure fixtures were installed after reset.
Tenant/photo probes used the same in-memory disposable-target substitutions
previously documented. No shared stack or provider credentials were used.

Ten new unit cases cover validation, response binding, stale/failed reads, escaped
presentation, historical versus current identity, omitted provider IDs and missing
actors/customers. Six new integration cases cover late evidence and pagination,
cross-tenant/role denial, grant removal and revocation, stale pages, completed
historical snapshots after customer edits, and zero mutation across workflow,
evidence, decisions, customers and business/communication tables.

Limitations: interactive browser/a11y acceptance remains pending; this read view
does not prove the human read every page. Identity confirmation remains in the
existing owner queue. A completed history is accessible by its scoped URL, but a
workspace-wide completed-history search/list is not implemented. Vehicle linking,
qualification and channel activation remain separate next dependencies. No second
settings screen, automatic identity resolution or communication executor was added.

GitHub reported no deployment for pushed commit `adcfdf9`; its exact branch Preview
exclusion remains present. The new history slice is local only. The protected
founder checkout remains on its original main commit, with the founder CONTEXT.md
hash unchanged. No production/shared Supabase, merge or deployment operations occurred.


## Reviewed vehicle linking — October 4, 2026

Owners can now explicitly select an existing vehicle on intake history after
confirming a customer. Customer confirmation opens that history page. The choices
are limited to the current shop and customer (at most 50); no match is inferred
from submitted text. The owner must confirm their selection. Missing vehicles
remain unresolved and use the existing CRM creation flow. Changed choice data
resets the form confirmation instead of carrying an old checkbox forward.

Migration `20261004120000_intake_vehicle_link.sql` is migration 82. It adds a
nullable vehicle reference and reviewed snapshot to the existing workflow, not a
second vehicle/workflow table. The new composite relationship is:

`lead_workflows(shop_id, customer_id, vehicle_id)` →
`vehicles(shop_id, customer_id, id)`.

It preserves nullable deletion with `ON DELETE SET NULL (vehicle_id)` and is
initially deferred so an existing atomic customer merge can move parent records
within its transaction. A trigger clears current vehicle confirmation when the
workflow customer changes or new evidence reopens identity review. Historical
vehicle decisions remain in the existing transition history. The old merge
function is unchanged in this slice; successful merges require vehicle re-review,
and injected merge failures restore both the original customer and vehicle link.

The owner-only session RPC locks the shop, workflow, customer and vehicle; verifies
current ownership/membership, workflow revision, customer update timestamp and exact
vehicle snapshot; then commits the link, revision and actor-attributed decision
together. Unique command IDs make exact retries idempotent and changed bindings
fail closed. Read grants do not grant write authority. Anonymous and sessionless
service callers cannot execute either vehicle RPC.

Current vehicle status is independently checked against the live owned vehicle:
- New evidence or a changed customer clears the confirmation.
- Edited vehicle details show `needs_review`; the old decision stays historical.
- Vehicle deletion nulls its reference; customer deletion retains the workflow
  with null customer/vehicle references and historical decisions.
- Direct reassignment of a linked vehicle to another customer is rejected by the
  composite constraint. This is an intentional restriction, not a silent repair.
  No general reassignment/unlink UI is added in this slice.

Future qualification must require a current confirmed vehicle where vehicle
information is needed. A non-null ID or `identity_linked` state alone is not proof
of current vehicle confirmation. This slice does not start qualification, update
consent, create a quote/booking, or send any communication.

### Verification

Node 22.23.2 final verification:
- 1,153 unit passes in 102 files; four intentional live-test skips.
- 305 integration passes in 31 files; zero skips.
- Lint, offline production build and post-build typecheck passed.
- All 82 migrations applied from zero to unlinked `gradia-record-fresh`; exact ledger
  verified. Both intake customer/vehicle relationship definitions and vehicle RPC
  grants passed the new checked-in catalog verifier.
- All 26 original tenant relationship definitions, tenant/photo inconsistent-data
  refusal probes and atomic-record rollback/ACL probe passed.
- Whitespace and changed-file credential/runtime/machine-path scans passed.

Commands: `node scripts/isolated-check.mjs unit`, `integration --fresh`, `lint`,
`build`, then `types`; `supabase --workdir .local-tools/record-fresh db reset --local
--no-seed`; `python3 scripts/verify-intake-vehicle-migration.py --fresh`;
`python3 scripts/verify-agent-record-migration.py --fresh`; `git diff --check`.
Both existing disposable failure fixtures were installed after reset. The intake
fixture now supports an injected final vehicle update failure. It is not shipped
as an application migration. Existing tenant/photo probes used the previously
documented in-memory substitutions for the same disposable target.

Twelve new integration cases cover competing decisions/retries, ownership and
role denial, stale snapshots, new versus duplicate evidence, edits/deletion,
constraint-enforced reassignment refusal, merge success/rollback, customer deletion
and atomic failure with no business effects. Nine additional unit cases cover the
action boundary, failed/uncertain replies, empty choices and historical rendering.
Initial checks caught a JSX escaping issue, a synthetic fixture parameter type,
and a test expecting FK denial where direct-table permissions deny earlier. Those
were corrected without weakening permissions, constraints or tests.

Interactive browser/a11y acceptance remains pending. Vehicle choices are bounded
at 50 with no search/paging yet. Completed-workflow discovery and general vehicle
reassignment recovery are still limited; history URLs remain usable. Next is intake
usability/acceptance and the approved Whisper operational-handoff milestone, before
bounded qualification. The history commit and this vehicle slice remain local;
no additional push, merge, deployment or provider activation occurred. Founder
checkout and CONTEXT.md remained unchanged; no shared database was modified.


## Qualification continuation — October 9, 2026

The "qualification has not started" boundary above now has a backend to continue
into. A linked workflow can carry one durable, human-reviewed qualification record;
see `docs/architecture/LEAD_QUALIFICATION.md`. Intake review itself is unchanged:
no function, state, transition reason or screen in this ledger was modified, and a
workflow in identity review still cannot be qualified. New evidence, a changed
customer or a changed vehicle link marks an existing qualification as needing
review; it is never carried forward silently.

## From a linked inquiry to the pipeline — December 14, 2026

Migration `20261214120000_intake_to_pipeline.sql`. This closes three dead ends in
the ledger above: an accepted inquiry could not open its own page, a customer with
no vehicle on file could not finish the vehicle step, and an inquiry linked to an
existing customer never became a pipeline lead.

The inquiry page (`/intake/[workflowId]`) now answers "where does this go next?"
before it shows the evidence. `read_intake_pipeline` returns the lead this inquiry
became, the customer's open leads, and the lead approval staged by the same text.
A failed read is shown as a failure, never as "not in your pipeline".

| Owner decision | RPC | History reason |
| --- | --- | --- |
| File a new lead for a linked customer | `file_intake_lead` with no lead | `lead_created` |
| Connect a lead the customer already has | `file_intake_lead` with a lead | `lead_linked` |
| Add a vehicle that is not on file and confirm it | `add_intake_vehicle` | `vehicle_confirmed` |

Rules the database enforces:

- Owner only, under the shop lock, bound to the reviewed revision and customer. An
  exact retry returns the recorded result. A changed request under the same command
  id is refused.
- The set of open leads the owner saw is part of the command. A lead that appeared
  since then stops the command, so the owner never creates a duplicate by racing.
- One text never becomes two leads. The text channel stages its own `create_lead`
  approval with the provider message id, which is also the intake event id. While
  that approval waits, filing is refused and the page links to it. Once approved,
  only that lead can be connected.
- A lead counts as this inquiry's lead only while it belongs to the inquiry's
  current customer. Correcting the customer makes the inquiry unfiled again and
  leaves the first lead where it was.
- Connecting a lead does not change its stage, notes, source or timer. Filing writes
  no consent, message, quote or booking. A `synthetic` inquiry is refused.
- The number already on the customer's file is used before an unverified submitted
  number.
- Once an inquiry has both a lead and a confirmed vehicle, the lead names that
  vehicle (`carry_intake_vehicle_to_lead`). A vehicle set on the lead some other way
  is kept.

`leads.vehicle_id` was written before this slice but nothing read it. The board, the
lead panel and the quote builder all showed the customer's oldest vehicle. They now
use `leadVehicle()`: the vehicle the lead names, then the one its words match, and
no vehicle at all when its car is not on file.

Managers with `crm.read` see the status without controls. Texts are still not
threaded or matched by phone number.

## Closing, reopening and following a text's approval — December 14, 2026

Migration `20261214130000_intake_close_and_follow_up.sql`. Apply it with
`20261214120000` before deploying the code that uses it. Intake could only grow: a
thank-you or spam text stayed in the queue for good, a wrong link could not be
undone, and approving a text's lead left the same text waiting as a second item.

The inquiry page now asks "Who is this from?" itself. Customers with the submitted
phone or email are listed first and never selected. The new-customer form appears only
when the database would accept it, and shows the exact contact details it will save.

| Owner decision | RPC | Result | History reason |
| --- | --- | --- | --- |
| No lead needed | `close_intake` | Leaves the queue, reason kept | `closed_by_owner` |
| Undo a close | `reopen_intake` | Back where it was | `reopened_by_owner` |
| Wrong or deleted customer | `reopen_intake` | Link cleared, asked again | `reopened_by_owner` |

- `closed` is a workflow state, not a deletion. The evidence and history stay, the
  last 20 are listed on `/intake`, and a later submission on the same inquiry reopens
  review.
- Closing is refused for an inquiry whose lead is on the board, for a text whose lead
  approval is waiting, and for the owner's website test (removed in Settings).
- A text's `create_lead` approval and its inquiry are one question. A trigger on
  `pending_actions` lets the inquiry follow the answer: approved links it to the
  customer and lead that approval created (`lead_approved`), dismissed by the owner
  closes it, and undoing that dismissal brings it back. It matches only the same shop
  and the same provider message id. It never replaces an owner's own link or an
  existing lead, and a failure here never undoes the approval.
- A new person's text can become a customer and lead from intake when Gradia staged no
  lead for it, or the owner dismissed that lead.
- `list_operations_queue` takes `p_unfiled`. With it, a linked inquiry that has no lead
  stays listed, marked `pipeline`. Without it, rows are the same as before, so the
  previous build keeps working while the new one deploys. While a text's own approval
  waits, only the approval is listed for the owner.

Phone numbers: the website form stores what the visitor typed. Intake only read numbers
with a leading `+`, so "(503) 555-0141" without an email could never be accepted, and
with an email the number was dropped and the existing customer was missed.
`intake_contact_phone` reads ten digits, or eleven starting with 1, as +1. Any other
number needs its country code. The evidence keeps the original text, and the strict
`canonical_contact_destination` used for consent is unchanged.

Open question for the founder: every inbound text, including "thanks" and STOP, still
becomes an inquiry that needs a decision. Closing is one at a time. Letting some texts
skip review would be a product decision and was not made here.

## From a lead to a booking — December 14, 2026

A lead on the board could be quoted but not booked. A booking card could come from a
phone call, a connected tool, Call Copilot, a typed request to Whisper, or a customer
who accepted a quote **and** picked a time. A customer who accepted without a time
(the time is optional) left the owner with no button to book the job.

The lead panel now has **Book this job**, at `/customers/bookings/new?lead=<id>`.

- It prepares one `book_appointment` card in Approvals. It books nothing and messages
  no one. Approval is unchanged: the same claim, conflict check, menu and calendar
  requirements apply.
- The card names the lead, so approval books that lead instead of adding a second one.
  It names the lead's quote only when the customer has seen it (sent, opened or
  accepted) and it belongs to the same lead and customer.
- Customer, contact, quote and car are read from the lead on the server. The browser
  sends only the job, the time, the length and a note.
- Times are wall time in the shop's zone. A time that does not exist, has passed, or is
  more than a year away is refused.
- The length is filled in from the menu, and left blank when it depends on a vehicle
  size that is not on file. The owner sees and submits it, so it is recorded as theirs.
- The car is handed over as text only when that text reads back to the same car.
  Otherwise it goes in the notes, so approval never attaches a different car.
- One booking at a time: a waiting card or a job on the calendar is shown instead of the
  button. A read that fails counts as unknown, never as free.
- The card's id is the request's id, so a second click or a retry cannot prepare two.
  Two browser tabs can still race past the waiting check. Each card still needs its own
  approval.

**Still required:** a connected calendar before any booking can be approved. That gate is
deliberate until the native calendar is verified (`GRADIA_AGENT_ARCHITECTURE.md`). The
form says so before the owner starts, and the refusal no longer names a vendor.

### A customer said yes, and no time was set

Accepting a quote moved nothing the owner watches: the board card's timer turned due and
a note joined the customer's timeline. Home stayed silent, and the Quotes tab said "get
them scheduled" with no button.

- Home's **Needs your attention** lists "Quote accepted, not booked yet" with the
  customer, amount and work, above ordinary approvals. Its one action is **Book this
  job**. The Quotes tab has the same button on accepted quotes.
- The link names the quote (`/customers/bookings/new?quote=<id>`), so a quote made
  without a lead can be booked too. Approving that booking adds the lead, as before.
- It leaves the list when a booking card is waiting, a job exists for the quote or its
  lead, or the owner moved that lead to Booked or Lost. A dismissed card does not count.
- Answers older than 30 days (`ACCEPTED_WINDOW_DAYS`) stay in Quotes only, so a quote
  settled outside Gradia does not sit on Home forever.
- If any of those reads fails, Home says accepted quotes could not be checked. It never
  shows an all-clear.
- Home only. The shared operations queue, and so a manager's queue, does not carry it yet.

### Whose clock a booking is told on

A booking made from an accepted quote, by the assistant or by Call Copilot stores no time
zone. The texts built from it used the server's clock and named no zone, so a 10:00 AM
Pacific job was drafted as "6:00 PM".

- No zone on a booking means the shop's clock, read when the message is written
  (`bookingZone` in `src/lib/shop-day.ts`). Nothing is copied onto the appointment, so a
  corrected shop time zone also corrects messages not yet drafted.
- The confirmation, the "Reply YES" text, the text and email reminders and the
  after-booking email name the zone ("10:00 AM PST"). The drafters no longer accept a
  missing zone, so a new caller has to choose one.
- The customer's file and the call record show the shop's clock, like Home.
- When an accepted quote's preferred time could not be turned into a booking card, the
  note gives that time on the shop's clock instead of a raw timestamp.
- Texts already waiting in Approvals keep the words they were drafted with. Read the time
  before approving one drafted earlier.
- Not changed: the assistant works out "Saturday 3pm" from a UTC date and is not told the
  shop's zone (`src/lib/owner-agent.ts`). That is a prompt change, so it waits for the
  evals. Approvals shows the resulting time before anything is booked.

### What the pipeline says about where a lead came from

A website or Facebook lead showed a phone icon on its card and `website_form` in the list.
An approved text, call or email lead lost its source. The panel never showed what the
person asked for, although the lead held it.

- The panel opens with **Request and notes**: the words first recorded, then "Came from:
  Website form".
- `src/lib/lead-source.ts` names every source. An unknown code is shown as words. An
  imported lead keeps what the owner's own file said. Nothing recorded shows nothing, so no
  lead reads as a phone call by default.
- Approving a proposal from a text, call, email, the assistant, Whisper or a connected app
  records that source on the lead it creates. Other values are ignored. Leads approved
  earlier keep no source; they were not backfilled.
- **Open their inquiry** leads from the panel back to the original request
  (`lead_inquiry`, migration `20261214150000_lead_inquiry.sql`, owner only). Until the job is
  booked, the panel also says what the qualification record still has as unknown, or that
  nobody has gone over the details. It reads that record and never changes it.
- A lead with no inquiry shows no link. A read that fails says so.

### When Google Calendar does not follow

A job is written to Gradia first and mirrored to Google Calendar second. When the mirror
failed, the job stood and the failure was saved on the action as `calendar_sync`, which no
screen read. The owner saw "Booked" and nothing on their own calendar.

- Approving a booking, a move or a cancellation now says when Google Calendar did not
  confirm it, and what to check by hand. The notice stays up for 20 seconds. Dragging a
  job on the calendar and approving from Call Copilot review say the same.
- The decision's own page keeps saying it, read from the saved `calendar_sync` record.
- A cancellation with no working calendar connection used to remove the job and leave its
  Google Calendar event without a word. It still removes the job, and now records and says so.
- A calendar that answers without an event counts as not confirmed. A job that was never on
  Google Calendar is not reported as missing from it.
- Nothing is sent to Google Calendar a second time. The wording asks the owner to look
  first, because an unconfirmed write may have arrived.
- The customer's file records moves and cancellations on the shop's clock, not as raw
  timestamps.

### A draft quote is not always "not sent"

A quote's text or email runs through Approvals. If it was held (quiet hours, registration,
provider trouble), the quote stayed a draft and the Quotes tab kept saying "Priced but not
sent" with **Send by text**. A second press staged a second message. If the message went out
but the quote could not be marked, the failure was saved as `quote_sent_reconciliation`,
which no screen read, and the customer held a link that refuses an answer.

- `src/lib/quote-send-state.ts` reads the truth from the quote's own approval cards: waiting,
  no confirmed result, or went out but not marked. An approval without a recorded result is
  never called sent.
- The Quotes tab lists those under **Check before sending**, with one useful action each:
  **Open in Approvals**, **See what is recorded** or **Mark as sent**. None of them sends.
- `sendQuote` refuses a draft whose message on that channel was already started, so an old
  tab cannot stage a second one. If that cannot be checked, nothing is sent. A dismissed card
  does not count. A quote already marked as sent can still be sent again on purpose.
- **Mark as sent** needs a recorded result. It repeats only the guarded bookkeeping of the
  send (channel, the time it went out, the lead's stage) and is done only when the quote
  reads back as no longer a draft.
- With no confirmed result, the way forward is to ask the customer, then make a new quote.
  Gradia does not guess and does not send again.
- Quotes that could not be read are no longer shown as "No quotes yet".

### A quote the owner sends by hand

Gradia does not send into Facebook or Instagram, so **Copy link** is how a quote reaches
those customers. A copied draft link showed "Book it", and pressing it answered "This quote
can't be responded to anymore". The owner was not told.

- After copying a draft's link, the Quotes tab asks whether the owner is sending it
  themselves. **Mark as sent** opens the quote for an answer. Copying alone changes nothing.
- It is recorded as the owner's word: no channel is stored, nothing is sent, the lead moves
  to Quote sent unless it is already further along, and the customer's history says the owner
  shared the link. A quote that was answered or sent first is left alone.
- The customer's page offers no button for a draft and says the quote is not open yet.
- Copying the link of a quote whose message is waiting in Approvals says it cannot be
  answered until that message goes out.

### A saved draft can be sent by email

The Quotes tab offered a saved draft only by text. A customer with just an email got "No
phone on file — try email", with no such button. Quotes drafted by Gradia can only be sent
from this tab.

- A draft offers **Send by text** when a phone is on file and **Send by email** when an email
  is. With neither, it says so and leads to the customer's record.
- Being on file is not permission to send. Consent, opt-out, quiet hours and the connected
  inbox are still checked by the one send path, and a held message waits in Approvals.

### The history in a lead's panel

The panel printed `sms` and `voice`, told times on the viewer's device clock without naming
a zone, and showed "Nothing logged yet" when the history could not be read. It now names the
channel in words, uses the shop's clock like the customer's file, and says when the read failed.

### The time a customer asked for

A customer with no phone on file who accepted a quote and picked a time got no booking card.
The time went into a note on their file, and **Book this job** opened a blank form. The note
now also keeps the time itself, and the booking page shows "They asked for …" on the shop's
clock and starts the form with it. The owner can change it. A time that has passed is shown
but not filled in. If the note cannot be read, the page says the job could not be read.
Notes written earlier hold the time in words only, so they are not carried over.
