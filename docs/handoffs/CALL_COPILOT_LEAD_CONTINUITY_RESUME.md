# Call Copilot lead continuity — resume handoff (2026-12-07)

> **Follow-up, same day (CI findings).** CI showed a second lead after approving lead + quote + appointment. Cause: the
> appointment proposal carried no lead reference, so `executeBookAppointment` created its own lead. Fix: the appointment
> now depends on the same `create_lead`, or carries the same known `lead_id`, through the same database substitution and
> recheck. The booking executor resolves `lead_action_id` only through that exact approved action and never creates a
> fallback lead when a lead is named. Also, one integration expectation was wrong: two unreadable lead ids correctly
> deduplicate to one `lead_unverified` proposal. Unit 234 files / 3,771 passed / 4 skipped; tsc and touched-file ESLint
> clean. The real-Postgres suites still ran only in CI, not locally (Docker still unavailable).


Branch `claude/call-copilot-lead-continuity` (base `origin/main` `790e1aa`). `7c43af9` is on the remote and has run in CI.
The CI follow-up is one further local commit on top of it (not pushed). No deploy by any AI session.
Design and claims: `docs/architecture/CALL_COPILOT_PROPOSALS.md`, section "Lead continuity".

## What is verified

* Unit: the full `npm test` suite passes (234 files, 3,762 passed, 4 skipped), including the new
  `eval/call-copilot-lead-continuity.test.ts` (22 tests). Gap proof: with the base `src/` swapped back in, 14 of the 22
  fail. The 8 that still pass are the backward-compatibility and source-lock tests.
* `tsc --noEmit` is clean, and ESLint on every touched file reports 0 problems.
* `next build --webpack` (16.4.6, offline fonts via `node scripts/isolated-check.mjs build`) exits 0.

## What is NOT verified (the blocker)

Docker Desktop never answered on this machine. Its UI process ran, but no VM process existed, and `docker ps`,
`docker version` and `docker info` all hung. The Mac had about 1–2.5 GB free and `Docker.raw` uses about 27 GB. Docker
was not restarted, because it is shared infrastructure and the disk was nearly full.

The following therefore have **never run**:

* `eval/integration/call-copilot-lead-continuity.int.test.ts` (new real-Postgres suite)
* the adapted cases in `eval/integration/call-copilot-proposals.int.test.ts` and `call-copilot-review.int.test.ts`
* migration `20261207120000` from zero, and as an upgrade

Treat the SQL as unexecuted until these run. The likeliest first failures are fixture details in the new suite, for
example the minimal `quotes` insert columns or the PL/pgSQL compile itself.

## Resume commands (disposable stack only — never shared/production)

```bash
cd ~/Gradia/worktrees/claude-call-copilot-lead-continuity
df -h /                       # need several GB free first
docker version                # must answer before anything else
npx supabase status --workdir tests -o env   # gradia-isolated-tests keys; never commit them (PR E handoff: private from-zero stack)
# from zero: reset the isolated stack (applies every migration incl. 20261207120000), then load fixtures
npx supabase db reset --workdir tests   # may be permission-denied in agent sessions; then use a private stack
node scripts/test-fixtures.mjs        # if the stack recipe requires fixtures
# the runner needs SUPABASE_TEST_* AND SUPABASE_SERVICE_ROLE_KEY exported (CI does)
EVAL_LIVE=0 INTEGRATION=1 npx vitest run --fileParallelism=false \
  eval/integration/call-copilot-lead-continuity.int.test.ts \
  eval/integration/call-copilot-proposals.int.test.ts \
  eval/integration/call-copilot-review.int.test.ts \
  eval/integration/quote-lead-link.int.test.ts
# upgrade check: on a stack at 790e1aa (migrations through 20261202120000 + shop time zone), apply only the new file
docker exec -i supabase_db_gradia-isolated-tests psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres \
  < supabase/migrations/20261207120000_call_copilot_lead_continuity.sql
```

Afterwards, compare `pg_get_functiondef` of `call_copilot_record_extraction`, `call_copilot_recheck` and
`call_copilot_review_freshness` between the from-zero stack and the upgraded stack. They should be identical. Also
check `call_copilot_lead_dependency` has no EXECUTE grant for `anon`, `authenticated` or `service_role`.

## Decisions for the founder

1. Should a second quote proposal that depends on one lead stay refused (`call_lead_quoted`)? That is today's behaviour,
   and it matches PR #171's "one lead, one quote".
2. Who calls `proposeFromCall` with `knownLeadId` in production? Today nothing calls `proposeFromCall` at all.
