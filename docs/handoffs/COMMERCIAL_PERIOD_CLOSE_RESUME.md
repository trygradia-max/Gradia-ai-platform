# Commercial period close: resume handoff

_2026-11-30. Branch `claude/billing-acceleration`, base `09235a3` (one PR behind `origin/main` `bbe715c`; rebasing is Codex's). One local commit, not pushed, no PR._

Design, rules and limitations: `docs/architecture/COMMERCIAL_SANDBOX_ACCEPTANCE.md`, "Automatic period close". Stripe evidence still required: runbook section 9.

## Audit (what still stands between sandbox-ready and controlled paid accounts)

| Gap | State |
| --- | --- |
| Nothing settles a period; unaligned seats always refuse | **This slice** (default off; more than 3 distinct operators still refuse) |
| Real Stripe acceptance (F2 harness, two manual steps, F3 section 7, section 9) | Not run |
| Usage producers (`recognizeCommercialUsage` has no runtime caller) | Missing; only base is billed until then |
| Cap warnings and a hold before new billable work; owner cap raise to $500 | Missing; over-cap periods do not settle |
| Owner billing UI (`/billing` shows legacy copy; the Portal action and billing DTO have no page; Checkout is reachable only from the agent builder) | Missing |
| `provider_poll` not accepted by the owner DTO and `commercial_agent_activate` | Merged inconsistency, fails closed |
| Live mode | Unrepresentable on purpose; needs the reviewed release decision |

## After the rebase (Codex)

- The only likely conflict is `docs/AI_WORK_LOG.md`. Re-run unit, `tsc`, ESLint and the production build: `next build` was NOT run here (the command was denied).
- The migration was applied to `gradia-isolated-tests` for testing and then removed (ledger back at `20261130180000`); apply it again before `test:int`.
- Add `GRADIA_COMMERCIAL_PERIOD_CLOSE=` to `.env.example` and to `eval/commercial-env-template.test.ts` (`.env*` edits are refused in the Claude session).

## Resume

```
cd /Users/harryhatch/Gradia/worktrees/claude-billing-acceleration && git status -sb && git log --oneline -3 && cat docs/handoffs/COMMERCIAL_PERIOD_CLOSE_RESUME.md
```

Test env: `COMMERCIAL_BILLING_PR_F_RESUME.md` ("Test env"), plus `SUPABASE_SERVICE_ROLE_KEY`. Suggested next slice: the owner billing page (state, Checkout, Portal), then usage producers with the pre-work cap hold.
