# Call Copilot completion orchestration — resume handoff (2026-12-07)

Branch `claude/call-copilot-completion-orchestration`, base `main` `ff5d685` (PR #173 merged). Every change is
**uncommitted in this worktree**: nothing is committed, pushed, opened as a PR or deployed. No live model or provider
was called, and no shared or production data was touched.

Design and claims: `docs/architecture/CALL_COPILOT_PROPOSALS.md` → "Completion orchestration: Prepare proposals and the
output cache", and `docs/architecture/CALL_COPILOT_REVIEW.md` → "Prepare proposals".

## What this adds

The first production caller of `proposeFromCall`. The shop owner's explicit **Prepare proposals** request on
`/calls/copilot/[callId]` posts `{ callId }` only. The member, shop and evidence revision are resolved on the server, and
no lead, customer or definition is passed. A durable output cache keyed by
`(shop, call, evidence digest, extractor id, extractor version, schema version)` gives one claimed attempt per identity,
a bounded lease, at most three known failures, terminal unknown outcomes and a digest-verified stored output. A
model-backed extractor sits behind the provider boundary (Haiku, structured outputs, quotes grounded to citations in code)
and is **off** until its exact version is approved after the live eval passes. Proposals stay APPROVAL REQUIRED and go
through the existing recorder, `control_claim` and the one executor.

## What is verified (this worktree, Node 24.15.0)

* `npm test`: 240 files, 3,845 passed, 4 skipped.
* `npx tsc --noEmit -p .`: clean.
* ESLint (`--max-warnings=0`) on the 29 touched TypeScript files: 0 problems.
* `node scripts/isolated-check.mjs build`: passed on 2026-12-08 after removing only this worktree's generated `.next`
  directory and rerunning from a cold cache. Next 16.4.6 compiled, typechecked and generated every route successfully.
* The integration and live-eval files load and self-skip without a database or key.

New unit files: `call-copilot-output-cache`, `call-copilot-prepare`, `call-copilot-prepare-action`,
`call-copilot-extractor-adapter`, `call-copilot-prepare-ui`, `call-copilot-prepare-source-lock`. Existing source locks
were extended through `eval/_call-copilot-prepare-files.ts`, not loosened, and the service-role importer sweep
(`eval/tenant-scoping.test.ts`) lists the new action with its authority note.

## What is NOT verified

* **No real-Postgres test ran.** The Docker CLI is installed, but no disposable stack answered on the reserved test ports,
  and `.local-tools/` (the isolated stack credentials) does not exist in this worktree. Earlier sessions found Docker
  Desktop's VM unresponsive with the disk nearly full. Docker was not started or restarted. These have **never run**:
  * `eval/integration/call-copilot-prepare.int.test.ts` (new: replay, CRM/version identity, new evidence, concurrency,
    tenant isolation, revocation, stale evidence, consent withdrawal, unknown outcome, lease expiry, bounded attempts,
    integrity, append-only, grants, and no side effects)
  * the adapted concurrency cases in `call-copilot-proposals.int.test.ts` and `call-copilot-lead-continuity.int.test.ts`
  * migration `20261207150000_call_copilot_prepare.sql`, from zero or as an upgrade

  Treat the SQL as unexecuted. The likeliest first failures are the PL/pgSQL compile itself, then fixture details in the
  new suite. The lease-expiry case sleeps 31 s (120 s timeout).
* **The live eval did not run** (`eval/call-copilot-extractor.eval.test.ts`, six cases). No live model call was
  authorised, so the extractor is off everywhere. The pinned version is `claude-haiku-5-5.467498eca19c1c20`.
* **No browser walk of the Prepare control.** The extractor is off, and nothing seals a real call yet. The control's states
  are covered by component tests only.
* `.env.example` now documents the blank, off-by-default extractor approval switch. No version or credential is enabled.

## Resume commands (disposable stack only — never shared or production)

```bash
cd ~/Gradia/worktrees/claude-call-copilot-completion-orchestration
df -h /                                   # need several GB free first
rm -rf .next                              # this session's failed build output (826 MB, git-ignored)
node scripts/isolated-check.mjs build     # must exit 0; restore AGENTS.md if Next rewrites it
docker version                            # must answer before anything else
node scripts/test-stack.mjs start         # gradia-isolated-tests (eval/README.md)
node scripts/test-stack.mjs reset         # from zero: applies every migration, incl. 20261207150000
node scripts/test-stack.mjs credentials   # writes ignored .local-tools/test-db.json; never commit it
node scripts/isolated-check.mjs integration \
  eval/integration/call-copilot-prepare.int.test.ts \
  eval/integration/call-copilot-proposals.int.test.ts \
  eval/integration/call-copilot-lead-continuity.int.test.ts \
  eval/integration/call-copilot-review.int.test.ts \
  eval/integration/call-copilot-ingress.int.test.ts
node scripts/isolated-check.mjs integration   # then the whole suite
# upgrade check: on a stack at ff5d685 (every migration before this one), apply only the new file
docker exec -i supabase_db_gradia-isolated-tests psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres \
  < supabase/migrations/20261207150000_call_copilot_prepare.sql
```

After the upgrade check, confirm that no function existing at `ff5d685` changed. Compare `pg_get_functiondef` of
`call_copilot_record_extraction`, `call_copilot_read_transcript` and `call_copilot_find_unknown_run` between the two stacks.
Confirm that `call_copilot_current_evidence`, `call_copilot_claim_extraction` and `call_copilot_finish_extraction` grant
EXECUTE to `service_role` only, and that both new tables have RLS on with only `SELECT` for `service_role`.

## Before the extractor can be turned on (in order)

1. **Metering and entitlement.** A Prepare model call is not charged against credits or gated by plan yet
   (`_docs/GRADIA_PRICING.md`). This is a prerequisite.
2. **Ingestion.** No production code records events or segments, or seals evidence, so there is no real call to prepare
   from until a separate reviewed PR activates ingestion.
3. **Privacy review.** Transcript text goes to the model provider. Cached outputs are append-only and are deleted only
   with their shop (retention).
4. **Live eval, separately authorised.** Run `GRADIA_ALLOW_LIVE_EVAL=1 ANTHROPIC_API_KEY=… npm run eval --
   eval/call-copilot-extractor.eval.test.ts` for the pinned version, and review every case.
5. **Approve the exact version, once per deployment** (platform-level, not per shop): set
   `CALL_COPILOT_EXTRACTOR_APPROVED_VERSION=claude-haiku-5-5.467498eca19c1c20`. Any prompt, model, setting or schema change
   produces a new version that is off until it passes again, and the unit tripwire fails until the pin is updated.
6. **Deploy order:** apply migration `20261207150000` before or with the application. If the app ships first, Prepare
   fails closed: "didn't finish", with nothing sent to the model.

## Decisions for the founder

1. **An unknown outcome is terminal for its identity** (a timeout, dropped connection or 5xx included). Should there be a
   human "nothing was sent, try again" reconciliation path? It needs its own review design. Today only a new extractor
   version or new evidence reads the call again.
2. **The shop time zone is not sent to the model**, so model-proposed appointments are review-only more often. Bringing it
   in changes the output identity and needs a new eval run.
3. **Prepare is owner-only** at the action, although the database would admit a manager with `crm.read`. Keep it that way?
