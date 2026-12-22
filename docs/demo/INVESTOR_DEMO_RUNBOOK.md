# Gradia investor demo runbook

Use this for a protected preview or local environment. Do not use a real customer shop, real phone numbers, or production provider credentials. Readiness evidence for the current story: [DEMO_READINESS_2026-12-01.md](DEMO_READINESS_2026-12-01.md).

## Prepare once

0. Run `npm run release:acceptance -- --local` on the exact commit being shown ([runbook](../release/RELEASE_CANDIDATE_ACCEPTANCE.md)). Do not demo a step it does not pass. A local pass is not proof that a hosted preview works: probe that preview too.
1. Create or select a clearly labeled demo shop through normal onboarding, for example `Cascade Auto Spa (Demo)`. Onboarding asks for the shop's time zone (it suggests this device's zone; saving the step confirms it). For an existing demo shop, confirm or change it in **Settings → Time zone**.
2. Point `.env.local` at local Supabase. For a protected hosted preview, verify the project and shop ID twice.
3. Seed the synthetic shop:

   ```bash
   npm run seed:smoke -- --shop <SHOP_ID>
   ```

   Home, Calendar, the job card and booking times all use the shop's time zone, and say which one ("Times in Pacific Time"). The seed places its jobs in that zone and never changes it, so `--clean-only` removes everything it wrote. The old zone flag is refused: set the zone in Settings first. A hosted preview also requires the deliberate `--allow-remote` flag. The script refuses remote writes without it.
4. Sign in as the demo-shop owner and keep the app in a private browser window. Never expose keys, provider dashboards, or internal logs on screen.

Everything seeded is synthetic and labelled: people and services end in `(Demo)`, phones are `555-000-01xx`, emails are `example.com`, and the shop name says `(Demo)`. The two proposals carry `source: demo` and their "why" lines are seeded decision-log rows. They stand in for the shapes the voice and Call Copilot paths stage; they did not arrive on a live channel.

## The story in five minutes

One returning customer, Ada Rivera (Demo), texted about ceramic coating. The story is: new lead → operating context → what Gradia proposes → human approval → draft quote → outcome recorded.

### 1. What needs attention — 60 seconds

Open Home. "2 items need you", both for Ada. Each row in **Needs your attention** says why it exists (the decision log's sentence), what Gradia proposes, and the panel says nothing is sent or booked until the owner approves. Point at the row of numbers: one job on the bay today, booked value this week, one quote awaiting a reply.

### 2. Context — 60 seconds

Press **Review** on "New lead ready for approval". The proposal states why, what approving does, and links **Open customer record**. Open it: her Model Y is on file as Truck / SUV, her interior job from the summer is in the history, and her message from two hours ago is in the timeline. **Waiting on you** lists both proposals for her.

### 3. Human approval — 60 seconds

From **Waiting on you**, review the lead and press **Save the lead**. The confirmation says "Lead saved. Nothing was sent." The lead now exists in the CRM; before approval it did not.

Save the lead first. The quote proposal names the lead proposal it came from, so **Create draft quote** before the lead is saved is refused with "Save or drop the lead first. Nothing was created." and nothing changes. That refusal is safe to show: Gradia does not guess which lead a quote belongs to.

### 4. Draft quote — 60 seconds

On Approvals, the **Draft quote** card shows Ceramic Coating (Demo) at $700, labelled as today's menu price for her saved size, and says approving creates a draft and sends nothing. Press **Create draft quote**. The confirmation says "Draft quote created. Nothing was sent."

### 5. Outcome recorded — 60 seconds

Press **View result**. The decision record shows "$700 · Draft, not sent · Linked to the lead for Ada Rivera (Demo)" with **Open customer record**, **Open pipeline** and **Open Quotes**. In the pipeline her card shows "Draft $700" and stays in New: a draft is not a sent quote. Her card's panel says "Draft quote, not sent", "Review it, then send it from Quotes." and offers **Open Quotes** instead of "Quote this". On her record, Quotes shows the $700 draft "drafted by Gradia" and the timeline says "Draft quote created — 1 item." Activity and Home now list what was created, with the result and the reason. Sending is a separate owner action: do not press Send in a demo.

## Twelve-minute story

Run the five minutes above, then:

### CRM through completed work — 2 minutes

Open Customers. The pipeline shows Ada's new lead with its $700 draft, Cy's quote waiting on a reply and Eli booked. Today's job (Dee, a mobile interior job in progress) is on Home and Calendar. Eli's job tomorrow came from an accepted quote. Cy was quoted and then texted STOP.

### Build a governed agent — 4 minutes

Open `/agents/build` and create **Ceramic quote recovery** through the actual seven steps:

- Job: recover quoted ceramic-coating leads who never booked.
- Schedule: daily during shop hours.
- Tools: CRM read plus draft SMS; do not grant unrestricted sending.
- Knowledge: select only owner-reviewed shop knowledge.
- Limits: small recipient cap, cooldown, monthly budget, approval required.
- Test: run the deterministic governance checks against the exact saved revision. Point out that these checks validate policy, limits, tools, and stop-condition structure; they do not inspect a live audience or score model writing quality.
- Activate: explain that activation is bound to the immutable revision, evaluation evidence, memory pins, connector state, and commercial entitlement.

Open Cy's recorded `STOP` interaction separately as the business evidence behind the stop condition. Do not claim that the Test screen itself queried or excluded Cy.

Do not imply that a blocked activation is a failure. The block is the product proving it will not run without its required evidence.

### Close the loop — 1 minute

Show the revision history, reviewed memory, activity evidence, and billing/usage surfaces. Explain the loop: observe work, reason over approved context, propose or execute within policy, record the outcome, and improve the next workflow without losing human control.

## Live-lead story: one real website inquiry (about eight minutes)

This is the same synthetic shop and the same governed path, entered from outside. A real browser request reaches the shop's public form; everything after it is the existing review, approval and booking machinery. The content of the inquiry is the presenter's, so it is real transport carrying demo content, and the product says so.

### Set up once (founder, outside this repo)

1. Seed the shop as above. Sign in as its owner.
2. Pick an HTTPS page you control for the form to live on, for example one static page on a throwaway domain. Its exact origin (scheme and host, no path) is the form's only allowed origin. Nothing in this repo is deployed for it.
3. **Settings → Website → New form origin**: enter that origin and press **Add form (starts disabled)**. Press **Enable**. The form's install code is on the form's card: **Copy**, paste it into the page, publish the page.
4. Press **Send a test inquiry** on the card. It proves Gradia's side only (a labelled synthetic inquiry through the same handler, removable). It does not prove the page: the next step does.
5. A shop without a connected Google Calendar cannot approve a booking: approving shows "Connect Google Calendar in Settings, then approve this booking. Nothing was booked." Connect a calendar for the demo shop first, or show that refusal as the safe state. This repo cannot connect one.

### The story

1. On the external page, send one inquiry with the seeded person's details: name `Ada Rivera (Demo)`, phone `+1 555 000 0101`, any vehicle and message. The page says the inquiry was received. Home and **Setup → Where inquiries come from** now say the website form last received an inquiry; that is real evidence, not a setting.
2. **Intake** lists it as unverified text waiting for you. Arriving created no customer, lead, consent, approval or message.
3. Confirm it is Ada Rivera (Demo), then add it to the pipeline. One lead appears, sourced "website form". Pressing twice or from two tabs still makes one.
4. Record what she asked for (service, timing). **Book this job** prepares one card in **Approvals**; nothing is booked yet. A second card for the same lead is refused while it waits.
5. **Approve**. The one executor books the job and the lead moves to Booked. No text is sent: a confirmation, if any, waits for its own approval.
6. In **Team**, check in, start, and complete the job. Completion is an explicit, audited step by a person. It is never inferred from the booking, and it is an outcome, not revenue.

### What is real, simulated, blocked or not set up

**Settings → Developer → Demo workspace** lists this for the workspace you are showing, from evidence only:

| Line | Real when | Otherwise |
| --- | --- | --- |
| Website form | A real request reached the form since it last changed | Not configured, Blocked (switched off) or Waiting |
| Texts | A real text arrived on the business number | Not configured, Blocked (no provider account, or carrier registration) or Waiting |
| Calls | Never in a demo workspace | Not configured, Blocked or Waiting |
| Facebook lead ads | A connected page delivered a lead | Not configured, Blocked or Waiting |
| Sample conversation | Never: this is the one Simulated line | Ada's seeded text did not arrive on any channel |

Do not call a Waiting, Blocked or Simulated line live. Ada's seeded text and the seeded proposals stand in for channels this environment does not have.

### Revoke and rotate the install code

- **Revoke**: **Disable** on the form's card. The page's next submit is refused and shows "That didn't go through". A retry of an inquiry the form had already accepted is refused too. Evidence already received is kept.
- **Rotate**: add a second form with the same origin, **Enable** it, replace the code on the page, then **Disable** the old form. The form id is a routing label that sits in public page source, not a secret: what limits a visitor is the exact origin, the owner's switch, the shop-wide limits (30 a minute, 500 a day), and review before anything becomes a person. Gradia stores no key to hash.
- A leaked or abused form: Disable it. Nothing else needs to change.

### Reset for the next run

**Settings → Developer → Clear demo data**, then re-run the seed. Clear removes the seed's rows, the lead, job and booking card the walk created for the demo customer, and the demo inquiry itself. It removes an inquiry only if every contact on it is reserved and fictional (a 555-0000-xxxx phone or an @example.com address) and nothing real hangs off it. A demo-looking inquiry linked to a real customer or lead is kept, and the confirmation says how many. `seed:smoke --clean-only` does not remove inquiries: that table is not reachable from a script, only from the owner's session.

### Not proven by this story

Any provider: no text, call, email, payment or Facebook lead was sent or received through a live provider. The Twilio and Stripe business credentials are the founder's and are not used here. The external page's own browser, network path and CORS are proven only by sending from it. Model quality is not exercised: the proposals are seeded.

## Demo claims that are safe to make

- Gradia has tenant-scoped CRM, quoting, scheduling, approvals, reviewed memory, immutable agent revisions, evaluation gates, and usage-led commercial controls in the product architecture.
- The demo uses synthetic records and real product paths. The proposals and their reasons are seeded stand-ins, labelled as demo.
- Approving runs the real approval executor. The draft quote is priced from the shop's menu at approval; the price on the card beforehand is a preview of the same rule.
- The current Test step is an offline governance-contract evaluation, not an answer-quality score or live-audience simulation.
- The one runnable agent playbook stages approval drafts and never sends. It is off unless the server switch is set for that environment. Every other saved agent is configuration only.
- No agent yet chooses and stages a quote by itself. Quote proposals come from the voice and Call Copilot paths; the seeded one stands in for them.
- An approved draft is linked to a lead only when its proposal names that lead (the lead itself, or the lead proposal that saved it), in the same shop and for the same customer. It is never matched by name or phone. Voice and Call Copilot quote proposals do not name a lead yet, so their drafts are not linked, and the decision record says so.
- A vehicle with no saved size is quoted at the service's base price until the owner sets the size. The card says which applies.
- Billing is test mode and activation is disabled. “Contact Gradia to activate” is the honest state, not a checkout.
- Channels read "Unavailable" in a demo environment with no provider credentials. That is the honest state, not a fault.
- Provider delivery and payments should be described as live only after their sandbox acceptance has passed in the environment being shown.
- Never claim an integration, autonomous action, or production deployment that has not been verified in that environment.

## Reset

Run the same seed command to replace prior demo rows (it removes the lead and draft quote that approving created), or remove them with:

```bash
npm run seed:smoke -- --shop <SHOP_ID> --clean-only
```

For a hosted preview, include `--allow-remote`. Settings → Developer → **Clear demo data** removes the same rows.
