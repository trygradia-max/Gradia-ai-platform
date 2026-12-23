# From a website inquiry to a reviewed lead

Use this playbook for a founder-assisted setup. The first deliverable is a correctly routed inquiry that a named shop employee can review. A completed import, a connected account and a booked job each require different evidence.

## Send this to the shop before kickoff

> Please bring the person who manages new inquiries and the person who can edit your website. We'll need your website address, business hours, service list, service area, time zone and a name for whoever approves replies and scheduling. Bring an example of a typical inquiry with any customer information removed. You can keep using your current calendar and shop software. Please keep passwords, API keys and customer lists out of email and chat.

## On the call

Walk through Your business → Your calendar → Your customers → Your leads. Choose **Do this later** on the two middle steps when starting with lead review. Calendar access is required to approve a booking in Gradia. Contact imports require an active plan. The owner can still finish without a website. Afterward, use Setup for the Starting Point baseline, agent readiness, phone and texting. Skipping a step leaves that capability unverified.

| Owner or manager | Gradia team | Ready when |
| --- | --- | --- |
| Sign in as the workspace owner and confirm the right shop. | Complete Your business together. Confirm hours and replace any example prices and durations in the starter menu before quoting. Use only authorized workspace access. | The owner recognizes the local time, services and escalation contact. |
| Choose one website form and introduce the person who can edit it. | On Your leads, paste the page address, check the exact domain and select Turn on website leads. Use Copy message for your web person to hand off the installation code. The separate Settings → Website inquiries route creates a disabled form that needs explicit enabling. Preserve the site's existing delivery path until the test passes. | One labeled test appears in the intended workspace without a duplicate. Verify a submission from the site itself as well as the built-in test. |
| Confirm who reviews the inquiry and how they want to follow up. | Show the review queue. Verify or match identity, move the example into the pipeline and assign follow-up. A form submission alone does not establish identity or permission to text. | The reviewer can find the customer, service, original message and next step. Record who will follow up. |
| Approve the agent's boundaries. | Configure a draft, test that exact revision, review failures and ask the authorized owner to activate only the agreed behavior. Keep customer sends and automated scheduling off until separately verified. | The team knows which decisions wait in Approvals, who handles exceptions and how to pause. |

If the shop cannot edit its site today, rehearse with a synthetic lead in an isolated workspace. Mark website intake as pending. If calendar access is unavailable, the shop schedules in its usual software. A proposed time in Gradia remains unconfirmed.

## Optional history

Choose the shop software on Your customers during onboarding, or use Setup → View tools later. The read-only Urable API preview is available only from the separate import page when enabled. This path uses the existing customer import, subject to workspace feature and credit checks. Confirm the destination shop, upload a customer CSV, review the column mapping, check any cost estimate, then inspect duplicates and approve only the intended records. Importing contacts never authorizes outreach. Keep the original file in the shop's custody.

- [Jobber client export](https://help.getjobber.com/en/articles/export-client-information/) may repeat clients with multiple properties. Check household names and shared phone numbers.
- [Housecall Pro customer export](https://help.housecallpro.com/en/articles/6797101-how-to-import-export-jobs-and-customers) should contain customers. A jobs report can duplicate people.
- For Urable, start with a customer CSV if available. The optional API preview below reads contact details only.

A CSV is a snapshot. Do not promise ongoing updates, historic quotes or invoices, automatic calendar availability, or a two-way CRM connection.

## Gradia-owned provider setup

### 1. Jobber

Register once through the [Jobber Developer Center](https://developer.getjobber.com/docs/getting_started/). Use a Gradia-controlled login and a separate tester business.

| App setting | Proposed value |
| --- | --- |
| Name | Gradia |
| Description | Review website inquiries, match clients and pass approved service requests to a shop's Jobber account. |
| Callback | For the current production hostname, `https://gradia-ai-platform.vercel.app/api/jobber/auth/callback`. Register the exact isolated test host first, with the same path. Verify the canonical host again before release. |
| Permissions | Start with account identity for the connection check. Confirm the minimum client read/create and request creation permissions against the tester schema before enabling writes. Omit quotes, billing and unrelated data. |
| Secrets | In the server's private environment, set `JOBBER_CLIENT_ID` and `JOBBER_CLIENT_SECRET`. Never paste values in a ticket or chat. |

The shop's Jobber admin starts [authorization](https://developer.getjobber.com/docs/building_your_app/app_authorization/) from Gradia. The callback verifies the initiating owner, workspace, state and PKCE. After consent, check that the linked account is correct and use **Check Jobber connection**. The check reads account identity only. It does not exercise writes.

Before enabling a real shop, use a tester account to validate versioned GraphQL fields, exact customer identity matching, ambiguous results, token refresh, disconnect, one approved client and a single approved request. Confirm job creation is still up to the shop. The existing outbound mirror is best effort. A stored request ID prevents normal repeats, but ambiguous timeouts and concurrent submissions need reconciliation before retry. Verify remotely before repeating a write. Reconcile external IDs before switching Jobber businesses.

### 2. Housecall Pro

The former outbound connector remains retired under D-052. The new CSV guidance uses the existing generic import. It adds no Housecall Pro SDK, provider keys or write access. [Housecall Pro developer guidance](https://docs.housecallpro.com/) distinguishes custom integrations from verified partner access. Pursue partner authorization for a reusable sign-in flow. Confirm bracketed details before sending.

**Unsent draft for apideveloper@housecallpro.com**

**Subject — Gradia integration partner inquiry**

Hi Housecall Pro team,

I'm Harry Hatch, founder of Gradia. We're building software that helps service shops review new inquiries, identify customers and follow up on open work. We'd like to let a shop authorize Gradia while keeping Housecall Pro as its scheduling and job system.

We'd start with read access to customer identifiers and contact details for matching. For a later phase, we'd like to discuss creating a service request after a shop employee approves it and reading its status to avoid duplicate follow-up. Could you advise on partner eligibility, the available test environment, scopes and review process?

Gradia was founded in [year]. We have [employees], [customers] and [verified shared Housecall Pro customers]. Our current commercial offer is [approved pricing and terms].

Thanks,
Harry Hatch

### 3. Urable

Keep `GRADIA_URABLE_IMPORT_ENABLED=false` by default. For an approved isolated test, enable it only in that environment. A test shop admin creates a temporary key in Settings → Developer → API Keys with [customers:read only](https://app.urable.com/docs/). The admin enters it directly in the Urable preview and revokes it after the read. Never ask for a key in a support message. Check that no unrelated permissions are granted.

The preview is limited to 500 recent records. It maps names, phones, emails and source. A preview does not add customers. Review the mapping and duplicates before confirming the import. There is no background sync or write-back. Use a CSV for more history.

## Proof required before broadening the offer

- **Website** — submit one test through the actual site. Confirm one inquiry in the correct shop, one reviewed customer and a visible follow-up. Roll back by disabling the form if routing is wrong.
- **Calendar** — use the calendar-only Google option through Aurinko. Gmail access is optional. Confirm delegated access to the correct calendar, check availability, approve a labeled test once and verify both the Gradia appointment and provider event. Until then, use manual scheduling.
- **Messages, Meta and calls** — each needs its own provider authorization, policy checks and end-to-end test. Receiving a form submission never turns on another channel.
- **Shop software** — verify the action in both systems before describing the integration as live. Keep failures visible and avoid resubmitting ambiguous writes. A passing local test only verifies handling of the simulated provider response.
