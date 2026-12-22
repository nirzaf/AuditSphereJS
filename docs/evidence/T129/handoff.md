# T129 · Candidate issue and immediate upload freeze

## 2026-12-21 · Local release evidence

In review on main from `56b4e0c6`. This covers the candidate issue path of J and C20 under R024, R065, R069, R079 and R080. The existing UI endpoint remains the entry point. No new API, dependency or professional policy was introduced.

### Changes and recovery

- Reporting `audit-release-candidates.ts` rechecks the v1 manifest and current plan, binds the latest checkpoint and checks the original issue revision on retry. `audit-release.ts` accepts the caller's transaction. See the [reporting invariants](../../../packages/server/src/modules/reporting/README.md#candidate-issuance-and-retry).
- `prisma/schema.prisma` and `202612210009_release_key_binding` add nullable digests and a firm-scoped unique issued-key index. Historical checkpoint rows and audit events are unchanged. New audit events omit plaintext references.
- `platform/portal-auth.ts` reads the committed release in the operational grant snapshot. Released-bundle authorization remains separate.
- `scripts/verify-task.ts` now runs the release, freeze and archive suites. The completion and freeze suites contain the regressions.
- For rollback, suspend issuing and revert the application change under change control. Leave additive columns, the index, financial associations and immutable events intact. Older code cannot enforce the new binding. Reconcile any interrupted legacy issue before resuming.

### Local verification

The baseline completion suite passed. A case-only key change then reproduced HTTP 200 instead of 409. The freeze suite also reproduced continued upload authorization between issue and countdown. All fixtures use disposable local data.

- `bun scripts/parity/rehearse-upgrade.ts` passed the 108 to 325 migration upgrade, replay, role provisioning and restore comparisons.
- `bun --bun run lint`, `bun --bun run verify:affected`, `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed with Bun 1.5.0. Both Angular production builds and 617 Bun tests passed.
- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/records.spec.ts --include=apps/ui/src/app/features/audit/release-candidate-read.spec.ts` passed 30 tests.
- Automated Chromium in the local completion suite checked mismatched and exact files, confirmation gating, refresh, cleared references and the 390 px layout. The fixture posted the checkpoint and issue commands via HTTP. The browser did not submit them.
- The HTTP fixture rejected control characters, changed case, changed digests and stale revisions. Two concurrent requests with equivalent trimmed references returned one release. A temporary constraint rejected the candidate update after delivery preparation and left no release row, outbound message or release audit event. Synthetic legacy retries required both original events. The freeze fixture denied uploads before and after countdown while retaining sibling access and bundle download.
- `RUN_RELEASE_BROWSER=1 bun --bun run verify:task -- T129` passed the server build, contracts, completion, freeze and archive suites, including isolated archive recovery and restricted read-back.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/portal-auth.integration.ts apps/api/tests/realtime.integration.ts tests/canonical-state-derivation.integration.ts tests/compliance-archive-deadline.integration.ts` passed all four suites.

### Open acceptance

The application tests cover competing issues and a later blocking fieldwork review. Deterministic races with upload finalization and both fieldwork child-write lock orders remain open for full T129 acceptance. Live signing, mail, SharePoint, operational recovery targets and professional decisions remain external. No production changes or parity count promotion.

## 2026-12-21 · Confirmation review and release lock order

From `d3e9b5b7` on main. The candidate regression in `apps/api/tests/audit-completion-releases-bundles-ui.integration.ts` held the engagement row and observed the actual wait chain through PostgreSQL 18.6 locks before releasing either transaction. With release queued first the old code allowed a new response assessment after issuance. The test failed at the missing refusal.

Fieldwork's `confirmation-response-review.ts` now uses the reporting `public.ts` scoped release lookup under the lock after role checks. A committed release freezes ordinary response review regardless of subsequent lifecycle timing. The existing amendment boundary and D05 interim rules remain in place. No new schema, API or dependency. Reverting the guard would reopen the race and would require suspending concurrent reviews during release.

- `bun --bun run build:server && bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-releases-bundles-ui.integration.ts apps/api/tests/audit-completion-gates-ui.integration.ts` passed both disposable suites. Review first blocked release and delivery. Issue first produced one release with the same ID on simultaneous retry and refused the queued review with HTTP status 409 at the service boundary. Review and audit counts stayed unchanged.
- `bun --bun run lint`, `bun --bun run verify:affected`, `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed. Both Angular builds and 617 Bun tests passed.
- `RUN_RELEASE_BROWSER=1 bun --bun run verify:task -- T129` passed all three suites, including automated local Chromium checkpoint review, both database lock orders, immediate upload denial and isolated archive recovery.

This addresses the confirmation child-write ordering in AC4. A concurrent upload-finalization fixture remains open for AC1. No external delivery, live tenant access or professional approval was attempted.

## 2026-12-21 · Pending PDF upload at release

On main from `f426c255`. R024 and AC1 local coverage in `apps/api/tests/fee-payments-ui.integration.ts` uses the existing activated audit, a valid client upload capability and an authorized staff reviewer. In isolated PostgreSQL 18.6, the fixture sets the engagement to DELIVERABLE_RELEASE inside a transaction and observes a blocked HTTP operation through PostgreSQL locks before committing. Both the final chunk and the separate staff completion request returned 409 gate.blocked. Four chunks remained, with no stage or transfer. Repeating the requests after restoring the eligible fixture state produced the expected five chunks, one stage and one parked transfer.

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed before (150.91s) and after (157.77s). The runs included other workflows and are not performance measurements.
- `bun --bun run verify:task -- T129` passed the server build, contracts, release, freeze and archive suites. Lint, verify:affected (617 Bun tests and both Angular production builds), contracts:check, traceability and CI workflow verification passed on Bun 1.5.0.

Test and evidence only. The SQL barrier already excluded release-stage uploads. The test controls the stage in the fixture. It does not execute a live provider upload or issue a signed bundle concurrently with staging. The separate issue tests above cover real local issue transactions. External acceptance and end-to-end production timing remain open.

## 2026-12-22 · Authorized report at release

Base `2a620d4c` on main. R024, R065 and R079. The original PostgreSQL
deadline suite passed. With two real approvals of the same opinion, issuing
against the earlier approval then failed the new test with `Missing expected
rejection`. The partner had authorized only the later approval.

Reporting now checks the engagement's entry into DELIVERABLE_RELEASE against
the approval ID, opinion ID, report digest and signed digest at issuance and
during the final lifecycle check. A missing or ambiguous entry blocks release.
An existing idempotent receipt still replays. No migration, contract change,
historical rescheduling or provider action. To roll back, suspend issuance and
revert this application change under change control.

`bun scripts/run-bun-tests.ts --integration tests/compliance-archive-deadline.integration.ts`
passed after rebuilding the server. The rejected approval left no release or
release audit event. A disposable mismatched bundle failed the lifecycle read.
After transaction rollback the authorized bundle advanced with its own deadline.

The archived completion fixture also reproduced a different ZIP checksum for
a second bundle with a different signed opinion. The download already used the
correct report. The completion list used the latest signature for every row.
Both reads now use the same scoped Prisma relation selection and deterministic
ZIP builder in `audit-bundle-archive.ts`. The test hashes the returned bytes of
both staff downloads independently and checks the matching completion rows.

Local checks on Bun 1.5.0 with disposable PostgreSQL 18.6 passed both ZIP
comparisons, the linked release, lock and amendment journey, and two automated
Playwright checks of the partner deadline before and after release. Command
`RUN_ARCHIVE_CLOCK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts`
used the local reference build and Node 26.15.0 for Playwright. No interactive
provider session was used.

`bun --bun run lint`, `bun --bun run verify:affected` (both Angular builds,
type checks and 631 unit passes), `bun --bun run contracts:check`,
`bun scripts/parity/traceability.ts --check` and
`bun scripts/verify-ci-workflow.ts` passed.

`bun --bun run verify:task -- T129` passed all three release suites, including
upload freeze and isolated restore. `bun --bun run verify:task -- T131` passed
six clock tests and four integration suites including canonical derivation
across all 11 states. D02, D06 and live external delivery remain open.

## 2026-12-22 · Approval identity in direct and candidate release

Base `c96a3611`. The candidate suite passed before the new regression.
A second approval of identical bytes changed the candidate manifest digest.
A later signature on a different opinion also prevented direct assembly from
reaching the bundle insert. Both paths now use the partner authorization
before issuance. The existing transaction still checks authority, plan,
representation, invoice and signature identity under lock. The v1 manifest
format and idempotent receipt handling are unchanged.

See [T131](../T131/handoff.md#2026-12-22--report-identity-during-assembly)
for the completion regression, verification and rollback considerations.
