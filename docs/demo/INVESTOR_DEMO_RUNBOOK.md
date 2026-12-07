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
