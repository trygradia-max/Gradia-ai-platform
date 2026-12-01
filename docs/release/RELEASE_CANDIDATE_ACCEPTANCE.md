# Release-candidate acceptance

_Added 2026-11-30. Applies to one exact commit. Nothing here deploys, lifts a hold, activates a
provider or authorizes a launch._

## Commands

```
node scripts/test-stack.mjs start --acceptance          # once; about 30 s; own project and ports (596xx)
node scripts/test-stack.mjs credentials --acceptance    # writes .local-tools/acceptance-db.json (ignored, mode 600)
npm run release:acceptance -- --local                   # the owner journey; exit 0 iff it passes on a clean commit
npm run release:acceptance                              # the report alone: runs and sends nothing
npm run release:acceptance -- --hosted <origin>         # anonymous GET probes of a private candidate
node scripts/test-stack.mjs stop --acceptance           # removes the disposable stack and its data
```

`--local` uses the macOS sandbox runner (`scripts/isolated-check.mjs`). On other platforms the same
journey runs in `ci-integration` with every other integration test.

The report prints `READY` only when the local journey, the release holds, the hosted probes and every
hosted step are all satisfied for one clean commit. Uncommitted changes make it `NOT_READY`. `--local`
alone can exit 0, but it still prints `NOT_READY`, because a local pass is not hosted acceptance.

## What the local journey proves

`eval/integration/owner-journey-acceptance.int.test.ts` takes one new owner through the product's own
code on a disposable database. Each stage depends on the one before; after a failure the rest report
`NOT_RUN`.

| Stage | Proven |
| --- | --- |
| `auth-gate` | Every signed-in route sends a signed-out visitor to sign-in with the exact return path. A failed callback never leaves the origin |
| `signup` | A first one-time link becomes a cookie session with no workspace; the app routes it to onboarding |
| `onboarding` | One owned workspace and one owner membership; saving again edits it |
| `starting-point` | Incomplete is refused; unknown stays unknown; nothing is labelled observed. Finishing opens the app |
| `setup-readiness` | Nothing unconfigured reads as connected, tested or live. The owner's own session cannot write carrier approval |
| `agent-build` | Seven-step builder output saves one immutable revision; a replay adds nothing; a new agent is off |
| `agent-test` | The trusted evaluator records evidence for this exact revision. A saved policy draft is not authority |
| `billing-blocked` | Not configured, not paid or a live-shaped key: no Checkout, no activation. CRM work continues |
| `billing-ready` | Only a correctly signed test-mode event for this workspace makes billing ready; a forged one does not, a replay adds nothing |
| `agent-activate` | The exact tested revision activates; another hash or another shop's owner cannot |
| `staged-approval` | The real cron route with the real pre-effect checks: off by default, then one draft, no duplicates, a rejection is final, nothing sent |
| `draft-quote` | Approval creates one menu-priced draft and ignores numbers in the proposal; no send, no booking |
| `stop-controls` | A billing lapse and an owner pause each stop new work in a fresh window; agent and history stay |

Synthetic in this run: the people and shop, the provider-owned number and approval columns, the Checkout
binding rows, the Stripe payload (signed with a test secret), and embeddings. The socket guard and the
macOS sandbox block every destination except the disposable stack. The `draft-quote` proposal is staged
in the shape the voice and Call Copilot paths use; no general agent playbook stages quotes yet.

## Hosted probes

`--hosted` accepts only a generated private candidate (`https://gradia-ai-platform-<id>-gradia1.vercel.app`)
or `http://127.0.0.1:<port>`. The production alias is refused. Requests are anonymous GETs with redirects
off: the sign-in page, `/api/health`, every signed-in prefix, the callback without a code, and two APIs
that must refuse. Cron, webhook and provider routes are never requested. A loopback pass is reported as
`REHEARSAL_ONLY`. `PROTECTED` means Vercel protection answered instead of Gradia: export that
deployment's `VERCEL_AUTOMATION_BYPASS_SECRET` in your own shell and run it again. It is sent only to a
candidate host and never printed.

## Hosted-only steps

Do these for the same commit, then pass `--attest <step>` for each. The command cannot check a claim.

| Step | Do |
| --- | --- |
| `deployment_commit` | Build a private candidate from this commit; read the commit in the deployment details. `git.deploymentEnabled` stays false |
| `migration_ledger` | On the candidate's own database, compare the ledger with the count and newest version the report prints. Applying migrations to a shared database is a separate authorized step |
| `hosted_sign_in` | [PRIVATE_REVIEW_AUTH.md](../qa/PRIVATE_REVIEW_AUTH.md): fresh magic link and Google sign-in, landing on the candidate |
| `hosted_owner_walk` | Every stage above in a browser with a synthetic shop, at desktop and 390px, with keyboard and 200% zoom. Onboarding needs a candidate database without production write guards; do not remove the production guards for this |
| `stripe_sandbox` | [COMMERCIAL_SANDBOX_ACCEPTANCE_RUNBOOK.md](../qa/COMMERCIAL_SANDBOX_ACCEPTANCE_RUNBOOK.md), including hosted Checkout and a delivered webhook |
| `holds_recorded` | Re-read and record write guards, crons, provider keys, `GRADIA_GOVERNED_MISSED_LEAD_V1`, delivery and public access |
| `founder_go_no_go` | Written decision for this commit and audience: investor demo, or named controlled customers |

A private investor demo may use a synthetic shop before `stripe_sandbox` is done if billing is shown only
in its blocked state. A controlled customer release needs every step, plus that channel's own gate.

## Known limits

- The report is per commit: re-run everything after any new commit, including a merge.
- Not covered: provider delivery, model quality, voice, Meta, email reply, real Stripe, backups and
  rollback, load, screen readers, Safari and Firefox.
- A vehicle with no saved size is quoted at the base menu price until the owner sets the size.
- `GRADIA_GOVERNED_MISSED_LEAD_V1` is deployment-wide. It is not a per-shop switch.
