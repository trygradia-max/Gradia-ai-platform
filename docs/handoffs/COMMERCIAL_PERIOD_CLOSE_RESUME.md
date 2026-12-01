# Commercial period close: resume handoff

_Built 2026-11-30; independently reviewed 2026-12-01. Branch `claude/billing-acceleration`, rebased on `origin/main` `bbe715c`. Local only, not pushed, no PR._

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

## Review 2026-12-01

- One defect found and fixed: late periods sorted ahead of periods that could still send usage, so a backlog (first enable, outage) could push one past its deadline. In-window periods now come first.
- Added proof: replay of an owner-created settlement past the deadline (the old test title claimed this without testing it); two shops with the SAME window cannot cross-settle.
- Verification numbers and what did not run cleanly: the 2026-12-01 work-log entry.

## Still open

- `.env.example`: edits are denied by the session's permission settings. Add this after `GRADIA_COMMERCIAL_BILLING_WORKER=`, and add `"GRADIA_COMMERCIAL_PERIOD_CLOSE"` to the list in `eval/commercial-env-template.test.ts`:

```
# Automatic commercial period close — TEST mode only, default OFF. Leave blank:
# blank, missing or anything but exactly `enabled` settles nothing. Setting it
# is the founder's decision that the system actor may settle closed periods. It
# does nothing without GRADIA_COMMERCIAL_BILLING_WORKER=enabled and a TEST key;
# never set it in production or with a live key.
GRADIA_COMMERCIAL_PERIOD_CLOSE=
```

- The billing suites need pg-meta: run them on `gradia-isolated-tests` (apply this migration there first), not on the acceptance stack.

## Resume

```
cd /Users/harryhatch/Gradia/worktrees/claude-billing-acceleration && git status -sb && git log --oneline -3 && cat docs/handoffs/COMMERCIAL_PERIOD_CLOSE_RESUME.md
```

Test env: `COMMERCIAL_BILLING_PR_F_RESUME.md` ("Test env"), plus `SUPABASE_SERVICE_ROLE_KEY`. Suggested next slice: the owner billing page (state, Checkout, Portal), then usage producers with the pre-work cap hold.
