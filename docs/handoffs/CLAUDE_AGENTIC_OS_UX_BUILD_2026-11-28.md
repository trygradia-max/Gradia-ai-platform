# Claude Code handoff — Gradia Agentic OS UX

Use the latest available **Opus** model with maximum reasoning. Work in an isolated
worktree based on current `origin/main`. Do not work from an older Stripe, memory,
Cursor or experimental Agent branch.

## Required reading

1. `AGENTS.md`
2. `docs/AI_WORK_LOG.md`
3. The five governing documents in the order required by `AGENTS.md`
4. `docs/product/AGENTIC_OS_UX_FOUNDATION_2026-11-28.md`
5. Relevant Next.js 16 documentation in `node_modules/next/dist/docs/`

## Objective

Make Gradia feel like one coherent agentic operating system for service shops. Keep
all current capabilities and routes. Reorganize the customer experience around
outcomes, work and human decisions; progressively disclose agent internals.

## Hard boundaries

- Do not activate providers, automatic customer sends, billing, production data or
  the production runtime.
- Do not lift or weaken production guards, tenant isolation, consent checks,
  approval policy, replay protection, role authority or execution evidence.
- Do not add fake buttons, placeholder metrics, invented ROI, fake availability or
  unsupported calendar/team filters.
- Do not copy proprietary code, product branding or exact layouts from references.
- Do not create a second CRM, policy engine, agent executor or memory system.
- Preserve existing user changes and stop if overlapping dirty files cannot be
  separated safely.

## Delivery sequence

### Slice 1 — UI inventory and component contract

- Map every current route and component to Today, Conversations, Customers & Work,
  Calendar, Gradia or Settings.
- Identify duplicates, dead-end screens, technical copy and unsupported controls.
- Add no navigation change until role-based and deep-link behavior is covered.

### Slice 2 — Calendar and dispatch usability

- Improve existing scheduling controls using lawful public Jobber/Housecall Pro
  patterns and current data/actions only.
- Preserve conflict, capacity, reschedule and notification-approval behavior.
- Add responsive, keyboard and focused regression coverage.

### Slice 3 — Today command center

- Lead with Gradia outcomes, opportunities at risk and decisions needing a human.
- Collapse channel readiness into a compact actionable status.
- Preserve full approvals/activity routes and honest empty/error states.

### Slice 4 — Gradia configure/test/deploy lifecycle

- Present responsibilities, knowledge, permissions, test and performance before
  revisions/tools/traces.
- Keep versioned definition activation and reviewed memory semantics unchanged.
- Borrow Intercom Fin's configure → test → deploy → analyze mental model without
  copying its UI.

### Slice 5 — First-value onboarding

- Guide a founder through one test inquiry and approval-backed outcome.
- Keep test/live state explicit and external sends disabled until their existing
  readiness gates pass.

## Engineering quality

- Use existing design tokens and shared components before adding new primitives.
- Add Storybook/visual regression only as a separate reviewed infrastructure slice.
- Add Playwright only with isolated synthetic data and no provider effects.
- Run focused tests, unit suite, typecheck, touched-file lint, `git diff --check` and
  a production build in proportion to the slice.
- Append the required `docs/AI_WORK_LOG.md` entry.
- Commit, push and open a PR only when explicitly requested; never merge or deploy
  without a separate review.

## Completion report

Report the exact branch/commit, files, tests and remaining limitations. Clearly
separate implemented behavior from Figma design, planned behavior and provider or
production activation.

