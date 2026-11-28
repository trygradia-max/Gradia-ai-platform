# Gradia Agentic OS UX foundation

**Status:** founder-directed UX foundation, 2026-11-28  
**Scope:** product organization and presentation only. This document does not activate providers, relax approval or consent policy, change pricing, lift production guards, deploy, or authorize shared-data writes.

## Product lens

Gradia is an agentic operating system applied first to automotive detailing,
automotive service and adjacent service shops. The customer should experience one
coherent Gradia operating layer even when specialized agents or skills perform the
work underneath it.

The simplest customer promise is:

> Gradia watches every opportunity, determines the next safe action, carries the
> work through the shop's existing operating tools, and brings the owner only the
> decisions that require a human.

The UI must lead with completed work, revenue opportunity and decisions. Agent
definitions, revisions, memory publication, tools, execution traces and policies
remain available, but they are progressively disclosed instead of becoming the
first mental model a shop owner must learn.

## Foundation architecture shown by the product

```text
Calls / SMS / email / website / Meta
                  |
                  v
       Customer + vehicle + work graph
                  |
                  v
       Gradia Agent planning and skills
                  |
                  v
      Consent + policy + approval boundary
                  |
                  v
 CRM / quote / schedule / follow-up execution
                  |
                  v
      Evidence + outcomes + reviewed memory
```

The interface must never imply that model prose outranks canonical shop data,
consent, policy, role authority or execution evidence.

## Inspiration map

Borrow product patterns, not source code, brand assets or exact screen layouts.

| Reference | Gradia application |
| --- | --- |
| Linear | Calm visual hierarchy, fast navigation, restrained surfaces and progressive disclosure |
| Ramp | A Today surface organized around money impact and work waiting on a person |
| Stripe | Guided setup, readiness checks, explicit test/live state and actionable errors |
| Intercom Fin | Configure, test, deploy and analyze lifecycle for the Gradia Agent |
| Rippling | Multiple operational modules on one shared identity and data spine |
| ServiceTitan | Revenue-oriented service workflow and accountable next actions |
| Shopmonkey / Tekmetric | Customer, vehicle, estimate, repair-order and shop-status language |
| Housecall Pro / Jobber | Scan-friendly calendar, team availability, unscheduled work and low-friction scheduling |
| Sierra / Decagon | Outcome review, traces, handoff, quality and agent governance |

Public sources used for the scheduling foundation:

- Housecall Pro scheduling: <https://www.housecallpro.com/features/scheduling-software/>
- Housecall Pro calendar guide: <https://help.housecallpro.com/en/articles/6367496-how-to-use-the-schedule-tab-calendar>
- Jobber features: <https://www.getjobber.com/features/>
- Jobber schedule guide: <https://help.getjobber.com/en/articles/new-schedule/>
- Intercom Fin deploy and test lifecycle: <https://www.intercom.com/help/en/articles/8286630-deploy-fin-ai-agent-over-chat>

Authenticated screenshots are useful for visual detail, but they are not required
to establish the information architecture. Any screenshots supplied later must be
anonymized and contain no credentials, customer PII or proprietary exports.

## Customer-facing information architecture

This pass preserves every current route and capability. It first reorganizes
attention within the existing product. Navigation changes require focused acceptance
and must not strand role-specific routes.

### Today

Answers four questions in this order:

1. What did Gradia accomplish?
2. What opportunity is at risk or ready to advance?
3. What decision needs a human?
4. What is happening next?

Approvals and activity remain complete routes, but Today summarizes both. Channel
readiness appears as one compact status instead of dominating the page.

### Conversations

One place for SMS, email and call context. Show who owns the conversation, current
purpose/consent truth, delivery state and the next action. Call Copilot proposals
enter the same review model instead of creating a second inbox.

### Customers and work

Pipeline, customers, vehicles, quotes, appointments and work history share one
identity spine. The default view emphasizes accountable next action; detailed
records progressively disclose history and operational evidence.

### Calendar

The schedule is operational, not decorative. It needs:

- obvious Today, previous and next controls;
- day/week views only when both are real;
- scan-friendly status, owner/assignee, time, customer and service;
- capacity and conflict warnings before a move is committed;
- existing approval language when a move stages a customer notification;
- unscheduled work only when backed by real records;
- keyboard, touch and mobile day-list support.

### Gradia

The first view describes responsibilities and health, not revision internals:

- active/paused status;
- responsibilities and enabled channels;
- what Gradia may read, propose and execute;
- decisions requiring approval;
- knowledge and reviewed memory;
- test with a realistic scenario;
- recent outcomes and exceptions.

Definitions, revisions, tool contracts, execution traces and memory publication
belong under an Advanced area. Specialized agents/skills can be visible there while
the owner still experiences one operating system.

### Settings

Group by the customer's setup job: Business, Connections, Team, Agent permissions,
Billing and Security/data. Every connection has a truthful Not connected, Needs
setup, Test, Ready or Live state.

## First-value onboarding

The target is a useful internal test in one sitting:

1. Identify the business and import/review public business information.
2. Confirm services, service area, hours and team.
3. Choose the first outcome: respond to and qualify a new inquiry.
4. Connect one channel in test mode.
5. Send a synthetic inquiry.
6. Watch Gradia create the evidence-bound customer/lead proposal.
7. Review the proposed response and operational change.
8. Approve and see the outcome reflected in Pipeline and Today.
9. Activate only the reviewed capability/channel for the intended audience.

Unknown configuration is never displayed as complete. Test data is visibly marked
and must not contact real customers.

## Design-system foundation

The Figma file and code should share:

- semantic color tokens for surface, text, border, accent and status;
- spacing, radius and elevation tokens;
- Geist typography matching the product source;
- reusable navigation, button, field, status, job card, approval card, empty state,
  setup step and agent-state components;
- variants for default, hover, focus, disabled, loading, error and restricted states;
- mobile, tablet and desktop responsive examples;
- accessible focus, contrast and non-color status indicators.

## Figma file structure

1. `00 Foundations` — type, color, spacing, status and interaction tokens.
2. `01 Components` — reusable Gradia components and variants.
3. `02 Journeys` — onboarding and first-value flow.
4. `03 Today` — owner command center.
5. `04 Conversations` — inbox, thread and Call Copilot review.
6. `05 Customers & Work` — pipeline, record, quote and job views.
7. `06 Calendar` — desktop dispatch and mobile day schedule.
8. `07 Gradia` — responsibilities, knowledge, permissions, test and performance.
9. `08 Settings` — connection and readiness flows.
10. `99 Reference captures` — temporary public/product references, never shipped UI.

## Acceptance

- A new shop owner can explain what Gradia does after viewing Today for 30 seconds.
- The owner can reach any daily operation without understanding model, tool or
  revision terminology.
- Every agent action visibly distinguishes proposed, awaiting approval, executing,
  completed, delivered, held and failed/unknown.
- No control implies a capability that the backend does not support.
- Existing authority, consent, replay, tenant and approval guarantees remain locked.
- The complete first-value flow passes Playwright at desktop and mobile widths.
- Figma screens are editable components and tokens, not flattened screenshots.

