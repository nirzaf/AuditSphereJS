# T092 — Workprogram procedure editor

## 2026-12-21 — M2-07 adoption and independent procedure review

R047 and R055, main from e72e7d92. In progress. Staff open the standard catalog from the audit plan, filter by code, title, phase or status and select one paper. Eligible staff record performed work, document or physical references and a conclusion. A different reviewer can accept it or return it with comments. The original submitter can correct the returned work and read back the current revision. The plan refreshes on close.

## Scope and decisions

- Angular `apps/ui/src/app/features/audit/{plan,workprogram-editor,workprogram-editor.spec}.ts` and fieldwork `{workprogram-service,workprogram-ui-controller}.ts` and README.md. The new staff GET for one procedure requires engagement read, lifecycle authority and scoped staff membership. The catalog carries adoption eligibility. New editor writes identify the current procedure and revision under the engagement lock. Existing unversioned callers keep their previous contract and do not provide optimistic concurrency evidence.
- Verification in `apps/api/tests/{audit-workprogram-catalogue-ui.integration,progress-http-fixture}.ts`, `tests/canonical-state-derivation.integration.ts`, `scripts/parity/plan-renewal.live.ts` and `scripts/verify-task.ts`. Updated parity checklist, crosswalk, claim and T156 evidence. No migration, dependency, generated public contract or professional policy change. D01–D10 retain interim rules.
- AC1 covers explicit submission and persisted readback. AC2 covers stale paper IDs, stale reviews, reviewed versions, duplicate writes, concurrent submissions and independent review. AC3 covers unconfirmed outcomes and typed input retention in an open editor. There is no automatic retry. Reload discards local edits. Durable autosave, batch editing, browser reconnect and a dedicated structured physical evidence picker remain open. No external provider acceptance. Revert this change to roll back the editor. No deployment or data repair.

## Executed verification

Bun 1.5.0 and isolated PostgreSQL 18.6. Baseline `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration tests/acceptance-workprogram.integration.ts tests/canonical-state-derivation.integration.ts` passed (26.21s and 15.13s).

- `bun --bun run verify:affected` passed boundaries, type checks, both production Angular builds and 599 Bun tests. `bun --bun run lint` passed. `bun --bun run test:ui` passed 2,635 tests in 261 files with two DOM scrollTo warnings. The four editor component cases cover conflicts, network failure, mismatched receipts and engagement navigation.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/acceptance-unsupported-route-ui.integration.ts apps/api/tests/fieldwork-procedures-intake-ui.integration.ts` passed (30.56s and 13.23s).
- `bun --bun run verify:task -- T092` passed server compilation, contract schemas, OpenAPI, acceptance-workprogram (12.06s) and audit-workprogram-catalogue-ui (12.16s). The race produced one 200, one 409 and one event. Tested cross-firm denial, early fieldwork denial, owner correction, read-only reviewed paper and stale independent review.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed 14 automated Chromium journeys with pinned Node 26.15.0 (52.62s). The synthetic Partner adopted 165 procedures, submitted, corrected, returned and accepted work. Other actors used services. The editor fit 390 and 1280 pixel widths and both papers retained submitted, returned, resubmitted and reviewed events. All 11 lifecycle states passed. Playwright emitted loader and colour warnings.

## 2026-12-21 — M2-07 private procedure drafts

Based on 18f756b3. The Angular workprogram editor saves working text or review notes to the staff-only workprogram/drafts endpoint. The fieldwork service restores the actor's draft for the current revision and checks its version on save, submission and review. No draft advances audit procedure status. The API accepts atomic batches of up to ten procedures. The editor sends one paper per save.

- Bun 1.5.0 with isolated PostgreSQL 18.6. `bun --bun run verify:task -- T092` passed before and after changes, including server build, contract check and both integration suites. `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-workprogram-catalogue-ui.integration.ts` passed draft privacy, authority, batch rollback, duplicate rejection, concurrent edits (one 200 and one 409), audit metadata and stale submission checks.
- `bun --bun run migration:rehearse` passed 108 to 320 migrations, replay, restricted grants and synthetic restore. Apply 202612210004_procedure_drafts and provision roles before release. Roll back application code together and retain the additive table and draft data.
- `bun --bun run lint` and `bun --bun run verify:affected` passed including production builds, type checks and 599 Bun tests. `bun --bun run test:ui` passed 2,637 tests in 261 files including edits during saves, offline retry and conflicts. Two DOM scrollTo warnings.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed 14 automated Chromium journeys and 11 lifecycle states in 75.53s with pinned Node 26.15.0. Reload restored review notes and corrected work with multiple references. Submitted papers did not reuse old drafts. Loader and colour warnings.

Unacknowledged edits are memory-only. Historical drafts remain stored. No live provider tests or change to post-managerial recovery policy.

## 2026-12-21 — M2-07 draft navigation

Based on 1a0a77b0. Both Angular audit-plan routes consult the workprogram editor before leaving. Pending writes and unsaved changes block route departure and request a browser unload warning. When a save response is lost, typing the original text again cannot clear the uncertainty. Retry still requires the original draft version.

- Bun 1.5.0 `bun --bun run verify:affected` passed both production builds, types, boundaries and 599 tests. `bun --bun run lint` and tool type checking passed. `bun --bun run test:ui` passed 2,638 tests in 261 files with two DOM scrollTo warnings. The new case checks cancelable beforeunload events, a lost response, restoring original text, explicit retry and safe exit after acknowledgement.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed 14 Chromium journeys and 11 states in 67.46s using pinned Node 26.15.0 and isolated PostgreSQL. Following the Program library link during a correction kept the original URL and conclusion. After autosave, reloading restored the correction. Playwright emitted loader and colour warnings.

Browser-native warning presentation depends on browser policy and was not exercised interactively. A forced tab close can still lose unacknowledged edits. This guard covers procedure edits only.

`bun --bun run verify:task -- T092` also passed server compilation, contracts and both workprogram integration suites.

## 2026-12-21 — M2-07 procedure applicability

Based on 6478c72e. The staff editor supports reasoned exclusion and reinstatement. Fieldwork returns canTailor on paper detail and accepts an optional expected snapshot on the existing applicability command. The editor supplies it on every change. Earlier calls without a snapshot keep their original behavior. No schema migration. Roll back the editor before the API.

- Bun 1.5.0 `bun --bun run verify:task -- T092` passed before and after the service changes. Server compilation, contract checks, acceptance workprogram and API catalogue suites passed on isolated PostgreSQL 18.6. The API rejected a preparer, an insufficient rationale, an invalid transition, a stale snapshot and an attempt to exclude submitted work.
- `bun --bun run verify:affected` passed boundaries, types, production builds and 599 tests.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed 16 automated Chromium journeys and 11 states in 63.71s with pinned Node 26.15.0. A synthetic Partner excluded WF-01-09 and restored it in a separate session. The editor disabled short reasons, removed the work form during exclusion and restored it on reinstatement. PostgreSQL retained both reasons and the correct actor in successive revisions. Playwright emitted loader and colour warnings.

This verifies editor applicability changes. Risk routing, custom additions, late review recovery and professional acceptance remain separate.

The initial Angular test observed the selector before ngModel settled. After waiting for fixture stability the eight focused editor tests passed, including retention of the reason after a 409. `bun --bun run test:ui` then passed 2,639 tests in 261 files with two DOM scrollTo warnings. `bun --bun run lint` passed.

## 2026-12-21 — M2-05 standard catalogue preview

Base 84a34e51 on main. The Angular workprogram editor previews the built-in catalogue and verifies its adoption receipt. The fieldwork service and UI controller accept a reviewed identity on the adoption route. Only the server supplies procedure content. Published definitions and the existing hash format are unchanged. No migration or dependency changes. Roll back the editor before the API.

Bun 1.5.0, isolated PostgreSQL 18.6 and production Angular builds. The original T093 baseline passed. The initial changed API suite failed to load because the new concurrent adoption variable duplicated a later test variable. Renaming it allowed all suites to execute.

- `bun --bun run test:ui` passed 2,643 tests in 261 files, including refusal of incomplete or ungrouped previews and fresh review after a conflict or mismatched receipt. The focused editor suite passed 12 tests. Two DOM scrollTo warnings.
- `bun --bun run lint` passed. The older empty adoption command remains supported without a review attestation. No external tenant or independent catalogue content was adopted.
- `bun --bun run verify:task -- T093` passed server compilation, contracts and three PostgreSQL suites. Two simultaneous confirmations produced the same adoption and one audit event with the reviewed version and digest. The API refused a different code, version, digest or count, caller-supplied procedures, false review and a preparer. Service tests rejected a default replacement, downgrade and changed content under the same version. A higher explicit version still worked.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed 17 automated Chromium journeys and 11 states in 60.86s with Node 26.15.0. The Partner saw 20 areas and 165 entries, inspected the last procedure and confirmed the version. Adoption stayed disabled until confirmation. The displayed digest matched after adoption. Playwright emitted its loader and colour warnings.
- After syncing ead561f4, `bun --bun run verify:affected` passed production builds, types, boundaries and 599 Bun tests. Lint and the three T093 integration files passed again. The same automated browser command passed 17 journeys and 11 states in 59.18s.

### 2026-12-21 — M2-05 copied template integrity

Base f7dbcb6c, synchronized with ce56aed7 before final testing. The source at 1f452b1068fc9efd1fe51c02a2d6eb97b07c2941 checks the complete template on replay in `AuditProgramService.AdoptAsync` and `HasCompleteAdoption`. The previous TypeScript retry matched the adoption header alone. Fieldwork now checks the copied baseline independently from custom steps using the existing catalogue digest, count and required code, area and phase assignments. The editor still reads the history. It suppresses additions and readiness on mismatch. All five lifecycle gates use the same persisted baseline check.

- The Bun baseline ran `bun scripts/run-bun-tests.ts --integration tests/acceptance-workprogram.integration.ts apps/api/tests/audit-workprogram-catalogue-ui.integration.ts` on disposable PostgreSQL (20.22s and 15.26s). Both passed.
- Regression cases in `packages/server/tests/workprogram-readiness.test.ts` exercise count, row identity, wording, order, phase and custom substitution. In `tests/acceptance-workprogram.integration.ts`, a proposed revision moving planning work later rolled back. A legitimate wording revision preserved earlier work. An unexpected standard row blocked retry, additions and every gate despite independent reviews. All 166 rows remained readable with no extra adoption event.
- No migration or public schema change. Keep affected engagements on hold if reverting this validation. Do not rewrite adopted history. Whole controlled-library adoption, industry variants and live tenant acceptance remain separate.

Final verification on Bun 1.5.0 with the Node 26.15.0 Playwright fallback and synthetic records

- `bun --bun run verify:task -- T092` passed server compilation, contracts, OpenAPI and three PostgreSQL suites (19.45s, 15.98s and 17.35s).
- `bun --bun run lint` and `bun --bun run verify:affected` passed including types, both Angular builds and 611 tests across 124 files. `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed all 11 states and 18 automated Chromium journeys in 68.01s, including standard adoption, a referenced addition and staff review. The inconsistent copy was tested through the services and database, not an interactive browser.

## 2026-12-21 — M2-07 retaining edits on plan refresh

The parent plan uses the existing procedure editor guard on explicit refresh. Both exclusion and restoration preserve unfinished reasons. Closing the editor after a save refreshes the authorized procedure list. [Regression, task and browser results](../T087/handoff.md#2026-12-21--m2-07-refreshed-procedure-coverage).

## 2026-12-22 · Post-signing procedure cutoff

Base `bb3dd256` on main, R047, R055 and M4-08. In the PostgreSQL deadline
fixture the partner authorized the report while WF-20-10 was still open. At
the exact UTC cutoff an unversioned submission succeeded before the fix
(`Missing expected rejection`). The worker had no scheduled deadline yet.

`workprogram-service.ts` now checks the existing governance assembly policy
under the engagement lock before changing a paper, including the path for
older callers without an editor snapshot. It checks new catalogue adoptions
after resolving an existing adoption. The authorized detail read keeps the
work visible and stops offering submission, tailoring and independent review
when the window closes or the authorization cannot be verified.

The first corrected run returned HTTP 409. The new assertion expected the
code on the exception itself. Checking the NestJS response body fixed the test.
`bun scripts/run-bun-tests.ts --integration tests/compliance-archive-deadline.integration.ts`
then passed. The clock is restored between cases so normal submission and
independent review can proceed. Refusals preserved the paper revisions.

No migration, contract or provider change. Reverting this application guard
would reopen overdue writes. Retain existing papers and block such changes
during recovery. D02 still needs a qualified owner for overdue unfinished
work and historical exceptions. This change grants no override.

Final checks on Bun 1.5.0 with disposable PostgreSQL 18.6

- `RUN_ARCHIVE_CLOCK_BROWSER=1 bun --bun run verify:task -- T092` passed all three workprogram and release suites. Playwright with Node 26.15.0 checked the partner deadline in two stages. The exact paper permissions were tested at the service boundary.
- `bun --bun run verify:task -- T131` passed six clock tests and four integration suites, including the billing user's 403, the authorized caller's 409, canonical derivation and isolated restore.
- Lint, verify:affected (both Angular builds, types and 631 unit tests), contracts:check, traceability and CI workflow verification passed.
