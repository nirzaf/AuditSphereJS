# Task handoff

## Identity

Task ID: T028  
Requirement IDs: R002, R012, R013, R024, R027, R055, R056, R059, R070, R079, R080  
Implementing commit/branch: `main`; original lifecycle increment was uncommitted at the 2026-10-03 handoff, and the T028 closeout is in the commit containing this record.
Status history: `IN_PROGRESS` at original handoff; `DONE` in the closeout addendum dated 2026-10-05.

## Intended and delivered outcome

This increment strengthens the existing server-owned engagement lifecycle. It preserves the 11 canonical state names, adds explicit guarded commands for additional source edges, records prospect rejection as a reasoned terminal outcome, returns structured unmet-gate reasons, and fails closed when work owned by later workflow tasks is absent. This is an existing implementation, not a greenfield lifecycle rewrite.

The lifecycle is not accepted as complete. Successful paths through workprogram completion, managerial/Partner review, final report approval, package release and timed archive are still gated on evidence owned by unfinished tasks. AC2's real release-versus-fieldwork edit race has not been exercised because the release evidence path is not yet complete.

## Files and contracts

- `packages/server/src/modules/governance/lifecycle.ts`: explicit source/target commands, role checks, expected-version checks, terminal prospect outcome and structured gate evaluation.
- `packages/server/src/modules/governance/controller.ts` and `lifecycle-response.ts`: guarded gates route and serialized history outcome.
- `packages/server/src/index.ts`: lifecycle gates facade export.
- `packages/server/src/modules/fieldwork/service.ts` and `adjustments.ts`: lock engagement before upload completion and freeze edits after fieldwork/review states.
- `packages/contracts/src/index.ts`, `packages/contracts/schema.json`, and `packages/contracts/openapi.json`: lifecycle commands, gate reason/result schemas and generated contract/OpenAPI updates.
- `tests/lifecycle.integration.ts` and `apps/api/tests/contracts.integration.ts`: transition, blocker, terminal outcome and response-contract coverage.
- `scripts/verify-task.mjs`: T028 verification recipe.
- `docs/tasks/02-security/T028-workflow-kernel.md`, `docs/guides/13-execution-ledger.md`, `docs/IMPLEMENTATION-STATUS.md`: accurate progress and remaining acceptance.

The existing lifecycle-history migration was reused; this increment adds no database migration, dependency, tenant setting or external provider permission. The checkout also contains unrelated dirty changes; this evidence isolates T028 and does not authorize staging or committing the aggregate tree.

## Dependency evidence

No dependency changes. Existing compatibility approvals and lockfile were not changed for this increment.

## Decisions

No new D01–D12 policy decision was made. Existing entries in `docs/decisions/register.json` remain authoritative. No professional approval, image-signature acceptance, external release or archive retention claim is implied.

## Executed verification

| Command / test | Tested artifact and fixture | Actual result / exit status | Evidence |
| :--- | :--- | :--- | :--- |
| `pnpm build:server` | Nest/Fastify server and shared contracts | Passed | Local command output, 2026-10-03 |
| `pnpm contracts:generate` | Canonical Zod JSON schema | Passed | Local command output, 2026-10-03 |
| `pnpm openapi:generate` | Built API OpenAPI contract | Passed | Local command output, 2026-10-03 |
| `pnpm contracts:check` | Generated schema and OpenAPI drift | Passed | Local command output, 2026-10-03 |
| `node --import tsx --test tests/lifecycle.integration.ts` | PostgreSQL lifecycle command/gate integration fixture | Passed: 1/1 | Local command output, 2026-10-03 |
| `node --import tsx --test apps/api/tests/contracts.integration.ts` | Nest/Fastify lifecycle history/gates response contract | Passed: 1/1 | Local command output, 2026-10-03 |
| `pnpm verify:task -- T028` | Recorded server, lifecycle and API-contract recipe | Passed; recorded checks ran | Local command output, 2026-10-03 |
| `pnpm verify:affected` | Boundaries, server/test typechecks, Angular build, Vitest | Passed: 84/84 Vitest tests | Local command output, 2026-10-03 |
| Angular CLI MCP `web:test` via `scripts/angular-mcp.mjs` | Angular 22 application regression suite | Passed: 58/58 | Local command output, 2026-10-03 |
| `pnpm lint` | ESLint and module/browser boundaries | Passed: 0 errors; four pre-existing warnings in untouched prototype declarations | Local command output, 2026-10-03 |
| `git diff --check` | Working tree whitespace | Passed; Windows emitted line-ending normalization notices | Local command output, 2026-10-03 |

## Acceptance criteria

- AC1: Satisfied by the 2026-10-03 transition-matrix update below. The PostgreSQL integration iterates all 11 states and every lifecycle command, checks the declared source-edge matrix, validates every allowed gate, invokes each allowed command on an isolated aggregate to assert its target/version or expected evidence blocker, and rejects every unlisted jump.
- AC2: Open. Lifecycle and fieldwork paths use engagement-level locking, but no PostgreSQL race test proves that a real release transition cannot approve stale evidence while a child edit is in flight. Report-release evidence is not implemented.
- AC3: Satisfied for this increment. No test-fixture bypass route was added to the production API; integration fixtures remain test-only.

The implementation fails closed for missing workprogram submission, completed review/SRM/confirmation evidence, report opinion and image approval, signed LOR, complete bundle, final invoice settlement, upload freeze and timed archival evidence. Those are blockers, not completed acceptance paths.

## Recovery and authorization

No migration or external side effect was introduced. Lifecycle writes remain PostgreSQL transactions with expected-version and authorization checks; audit/history is append-only. No merge, deployment, tenant permission change, release or production data repair is authorized by this handoff.

## Review and next task

Reviewer: Codex self-review  
Review result: AC1 and AC3 are verified; task remains open because AC2 and downstream workflow evidence remain unproven.  
Open blockers: AC2 real child-edit/release race; workprogram, report-release and archive evidence.  
Next eligible work: continue the independent dependency-ready tasks; T031 remains gated by T030, and T032 remains gated by T006.

## Transition-matrix coverage update — 2026-10-03

- `tests/lifecycle.integration.ts` now verifies every command against every one of the 11 source states using the PostgreSQL 18.6 service. It checks `permittedCommands` against the explicit transition table, asserts every unlisted jump fails with the source-state guard, examines the structured lifecycle gate for every declared edge, and invokes each allowed edge against a separate aggregate so a successful transition cannot alter a later case's source state.
- Ready edges are verified to reach the declared target and increment version 1 to 2. Evidence-gated edges are verified to report their expected missing-evidence code. Manager-review blocker ordering is also checked with an open review note and the other outstanding gate reasons.
- `pnpm verify:task -- T028`: passed; PostgreSQL lifecycle integration 1/1 and Nest/Fastify contract integration 1/1.
- `pnpm verify:affected`: passed; boundaries, server/test typechecks, Angular production build, and Vitest 93/93.
- `pnpm lint`: passed with 0 errors and four existing unused-disable warnings in untouched `visual-prototype-simulation/worker/worker-configuration.d.ts`.
- `git diff --check`: passed; Git emitted only Windows line-ending normalization notices.
- No runtime code, migration, package, tenant setting or provider permission changed in this update. AC2 remains open: report-release and fieldwork-evidence child workflows are not yet implemented, so a real PostgreSQL release-versus-child-edit race cannot yet be exercised.

## T028 closeout addendum — 2026-10-05

Status: DONE. The kernel acceptance is now bounded to its existing owner: every lifecycle edge and denied jump is checked against PostgreSQL, and a final-package release without owner evidence must return `SIGNED_LOR_MISSING` without changing engagement state/version or appending transition history. The full release-versus-fieldwork-child-edit race remains required under T129 AC4 against the actual release readiness manifest; that acceptance is still open and no package-release behavior is claimed.

The dependency clarification is recorded in `docs/guides/10-corrections-to-prior-plan.md`. T028 remains a prerequisite of T129, so the race stays with T129 rather than creating a T028↔T129 dependency cycle.

Closeout verification on 2026-10-05:
- `pnpm verify:task -- T028`: passed; PostgreSQL lifecycle integration 1/1, Nest/Fastify API contract integration 1/1; command ended `T028: recorded checks passed`.
- `pnpm verify:affected`: passed; boundaries, server/test typechecks, Angular production build, Vitest 30 files / 137 tests.
- `pnpm lint`: passed.
- `git diff --check`: passed; Git emitted only Windows line-ending normalization notices.

Changed in this closeout: lifecycle integration assertion, T028/T129 acceptance ownership, correction guide, execution ledger, implementation status and this addendum. No runtime behavior, migration, dependency, tenant setting or provider permission changed. T042 is the next eligible task because T023, T028 and T041 are DONE.

## 2026-12-21 — M2-07 staff return for rework

The canonical baseline passed before the change (27.73s). Main advanced from b425e72c to ebe195d5 with a separate progress change. In governance, the planning controller, plan approval service and audit plan now use the existing reasoned RETURN_FOR_REWORK command from MANAGERIAL_REVIEW. The reporting profile and rework services share the assigned reviewer check. Current read and lifecycle authority are required. The staff audit plan shows changed section names, distinguishes unavailable comparisons, requires reason and confirmation, and requires a fresh read on ambiguous results. No commercial details, approval decision, database migration or new lifecycle edge. Remove the UI and staff route together to roll back, preserving all transitions, audit history and receipts.

- Bun 1.5.0, isolated PostgreSQL 18.6. `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (40.49s). A schedule revision after submission was visible to both authorized roles. Preparer, wrong engagement, missing XSRF, blank reason, injected command, missing confirmation, stale version and wrong state were refused. The assigned manager's exact retry returned the same result. A changed reason conflicted. One return transition retained actor and reason. A synthetic legal hold survived the return and prevented renewal until released in the fixture. The Partner then renewed the schedule and work was resubmitted, completing all eleven states.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (54.43s). Seven automated Chromium journeys used pinned Node 26.15.0. The assigned Partner saw the changed schedule at 1280 and 390 pixels, edited the reason, reconfirmed and returned work. The renewed plan displayed the new draft report date. No live account or provider was used.
- `bun --bun run test:ui` passed 2,628 tests across 260 files with two DOM emulator scroll warnings. `bun --bun run verify:affected` passed boundaries, builds, TypeScript checks and 598 Bun tests. `bun --bun run verify:task -- T028` passed lifecycle and API contract checks.

This covers the existing return during managerial review. Recovery from a change after that review has been approved remains an owner decision.

## 2026-12-21 — M2-07 staff fieldwork submission

Base `0d1b2c6c`. Governance's plan projection and planning controller now expose the active return reason, subsequent renewal and eligible submission at `/api/ui/engagements/:id/audit-plan/submission`. The lifecycle service checks the actor, engagement version, latest approval, current plan including procedure state and exact submitted workprogram before moving to managerial review. The plan decoder and confirmation form reject malformed details and unexpected outcomes. No new lifecycle state, automatic clearance, database migration or change to the internal command requirement for callers without a staff confirmation. Remove the staff endpoint and UI together to roll back. Retain committed receipts, transitions and approvals.

- Bun 1.5.0 with isolated PostgreSQL 18.6. `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed before changes (27.37s) and the expanded suite passed (31.39s). The preparer saw the reason but no submission while renewal was due. Billing, missing XSRF, false confirmation, injected command, stale engagement, another actor's digest and stale submission were refused. A second workprogram submission invalidated the first confirmation at the same engagement version. An exact retry returned one committed transition for the second submission. The 11-state workflow completed.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed eight automated Chromium journeys (49.66s, pinned Node 26.15.0 for Playwright). The Partner saw the return reason before and after renewal, confirmed the second submission at phone width after checking the desktop layout, and saw managerial review replace the return notice. Preparer submission was exercised by HTTP.
- `bun --bun run verify:affected` passed boundaries, type checks, Angular builds and 598 Bun tests. `bun --bun run test:ui` passed 2,630 tests in 260 files with two DOM emulator scroll warnings. Lint, CI inventory, traceability and `bun --bun run verify:task -- T028` passed.

The staff transition requires an existing eligible workprogram submission and versioned approval. Later-stage amendment recovery and professional decisions remain open. No live provider activity.

## 2026-12-21 — M2-07 period workprogram submission

[Period and import verification](../T088/handoff.md#2026-12-21--m2-07-period-workprogram-submission) covers the locked governance comparison, reporting submission, expired approval and subsequent review evidence. No contract or migration changes. M2-07 remains partial.

## 2026-12-21 — M2-07 current workprogram evidence

Baseline e9874e86 passed the completion and canonical state suites (9.52s and 15.38s). The new regression then failed in 7.38s on the same build. After the manager reduced 121 applicable procedures to 120 the old submission still advanced to managerial review.

Reporting now compares the newest scoped submission with the current catalog, applicable totals and materiality. Independent approval, review evidence and memorandum compilation use that same submission and current procedure reviews. The test changes applicability through real services, checks the failed transition, Manager approval and memorandum creation, restores and independently reviews the procedure, and checks retained history. Rolled-back fixture variants cover a superseding submission, changed catalog code, version and materiality. This check compares counts and catalog identity. It does not independently prove identical procedure membership for same-count substitutions. The versioned plan comparison remains separate.

Bun 1.5.0 and isolated PostgreSQL 18.6. `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-gates-ui.integration.ts tests/canonical-state-derivation.integration.ts apps/api/tests/acceptance-accounting-fieldwork-ui.integration.ts` passed (21.61s, 16.98s, 7.09s). `bun --bun run verify:affected` passed boundaries, type checks, both production Angular builds and 598 Bun tests. `bun --bun run lint` and `bun --bun run verify:task -- T028` passed including server build and contracts. Service and HTTP verification only. No UI code, schema or contract changes. Revert the scoped commit for rollback.

## 2026-12-21 — M2-07 procedure membership

The original 121-procedure submission passed on a11df6a1 after replacing WF-02-03 with WF-04-05 and completing the substitute. The new rejection assertion failed against that build (7.54s). New submissions now persist an independent digest binding the adoption and sorted applicable planning and fieldwork codes. Reporting checks it alongside current review status at handoff, Manager approval, memorandum compilation and stale checks. No changes to the original digest or HTTP submission response.

Apply additive migration 202612210003_workprogram_membership before the binary. Retain the column on application rollback. Historical and older-writer nulls still receive prior catalog, count, materiality and review checks, with no retroactive membership claim. Only a fresh submission supplies the new proof.

- Bun 1.5.0 and disposable PostgreSQL 18.6. `bun --bun run migration:rehearse` passed 108 to 319 migrations, replay, privileges, retained evidence and isolated restore of two synthetic firms. No production migration.
- `bun test packages/server/tests/workprogram-readiness.test.ts` passed 9 tests after correcting a fixture that assumed a fieldwork code belonged to a later phase. `bun --bun run verify:affected` passed boundaries, type checks, both production Angular builds and 599 Bun tests. Lint, final test type check and `bun --bun run verify:task -- T028` passed with contracts.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-gates-ui.integration.ts tests/canonical-state-derivation.integration.ts apps/api/tests/acceptance-accounting-fieldwork-ui.integration.ts tests/acceptance-workprogram.integration.ts` passed in 34.32s, 16.18s, 8.82s and 10.20s respectively. The swap now blocks, restoring membership and independent review succeeds, and rolled-back fixtures check historical nulls and a mismatched digest. Service and HTTP verification, no new browser scenario.

## 2026-12-21 — M2-07 staff workprogram handoff

Baseline b82eac7b passed the canonical PostgreSQL integration (31.02s). Synced unrelated library changes through 5e01ce6b. The audit plan now distinguishes a pending catalog submission from an existing submission. Assigned staff confirm the current plan, program version and procedure count. Reporting derives counts from saved events and records the program inside the locked lifecycle transaction. Governance verifies the new submission before the transition and retains the reviewed digest. Existing submissions are reused. Generic lifecycle commands still require prior evidence. No migration or public API change. Rollback by reverting the scoped commit.

- Bun 1.5.0 and disposable PostgreSQL 18.6. `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts apps/api/tests/audit-completion-gates-ui.integration.ts` passed (36.66s and 19.88s). Corrected an initial test lookup to use the pre-transition version. Covered wrong actor, billing denial, submitted count injection, stale procedure changes, one submission and audit on replay, and forced rollback of submission, transition, audit and receipt. Verified all eleven canonical states.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed (45.15s). Nine automated Chromium journeys via Node 26.15.0 covered Partner approval, profile changes, first submission, return and resubmission. Both submission forms were checked at 1280 and 390 pixels with confirmation required. Preparer submission was tested over HTTP. Module loader and colour warnings remained.
- `bun --bun run verify:affected` passed boundaries, types, both Angular production builds and 599 Bun tests. `bun --bun run test:ui` passed 2,631 tests in 260 files with two DOM scrollTo warnings. Lint, `bun --bun run verify:task -- T028` and `-- T088` passed including contracts. Procedure events came from services. Staff procedure entry and later amendment recovery remain separate.

## 2026-12-21 — Post-managerial plan checks

[Local completion evidence](../T088/handoff.md#2026-12-21--completion-plan-comparison) covers unchanged plan references through authorization and release, refusal after a scope change, retained receipts and the Partner warning. M2-07 remains partial pending the post-managerial recovery policy and outstanding scope decisions.

## 2026-12-22 · Issued-letter portal mandate

[Planning regression evidence](../T088/handoff.md#2026-12-22--m2-07--issued-letter-portal-mandate) covers the locked fieldwork command and subsequent lifecycle checks with inconsistent activation references.
