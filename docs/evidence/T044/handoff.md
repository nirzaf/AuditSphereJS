# T044 handoff — bounded Trial Balance CSV parsing

## Identity

Task ID: T044  
Requirement IDs: R041  
Implementing commit/branch: pending commit on `main`  
Status: IN_REVIEW

## Intended and delivered outcome

The Fieldwork worker validates Trial Balance CSV records as an async stream and writes validated rows in batches of at most 1,000 within the existing scoped PostgreSQL transaction. CSV header/encoding/quoted-value rules are explicit; account codes remain strings; monetary inputs use the shared decimal schema; malformed values include source-line context. The storage adapter still returns a bounded payload (currently capped at 15 MB) before parsing, and duplicate detection retains a set of account codes. This change does not claim end-to-end object-storage streaming, durable per-row error records, cancellation/progress checkpoints, or spreadsheet-export formula policy.

## Files and contracts

- `packages/server/src/modules/fieldwork/parser.ts`: streaming parser, strict row checks, source-line errors, 50,000-row limit, and bounded chunk writer.
- `packages/server/src/worker.ts`: uses the stream/chunk writer while preserving the existing scoped transaction and import state update.
- `packages/server/src/index.ts`: exports the parser and chunk helper.
- `packages/server/tests/parser.test.ts`: CSV edge cases, malformed inputs, 50,000-row stream, and chunk-boundary behavior.
- `scripts/verify-task.mjs`: records T044's targeted verification recipe.
- `packages/server/src/modules/fieldwork/README.md`, this task, execution ledger and this handoff: module behavior and evidence status.

No schema migration, public API contract or dependency was changed.

## Dependency evidence

No dependency changes. The implementation uses the already-installed `csv-parse` package.

## Decisions

No professional-policy behavior was introduced. Formula-like export handling remains unresolved because this parser does not export spreadsheet files.

## Executed verification

| Command / test | Tested artifact and fixture | Actual result / exit status | Evidence |
| :--- | :--- | :--- | :--- |
| `pnpm exec vitest run packages/server/tests/parser.test.ts` | Parser unit tests: BOM/CRLF/quoted comma/leading zero, bad headers/rows/numbers, 50,000-row stream and chunk sizes | PASS, 5 tests | Local test output, 2026-10-02 |
| `pnpm build:server` | Prisma client generation and TypeScript project build | PASS, exit 0 | Local command output, 2026-10-02 |
| `pnpm verify:task -- T044` | Recorded build plus parser test recipe | PASS, build and 5 parser tests | Local command output, 2026-10-02 |
| `pnpm verify:affected` | Module boundaries, server and Angular type/build plus unit suite | PASS, 16 test files / 76 tests | Local command output, 2026-10-02 |
| `pnpm lint` | ESLint and module boundaries | PASS, exit 0 | Local command output, 2026-10-02 |
| `git diff --check` | Patch whitespace validation | PASS, exit 0; Git reported only line-ending normalization warnings | Local command output, 2026-10-02 |

## Acceptance criteria

AC1, AC2 and AC3 have focused unit evidence in the parser test file. This does not establish real PostgreSQL worker correctness, browser/editor acceptance, cancellation/progress behavior, or overall T044 completion. T043 is IN_REVIEW, T031 and T017 are not complete; therefore T044 remains IN_REVIEW.

## Recovery and authorization

Row deletion, chunk inserts, import state update and outbox completion remain inside the pre-existing PostgreSQL transaction; parse or insert failures roll that transaction back. No production data repair was performed. User authorized direct pushes to `main`; deployment remains outside scope.

## Review and next task

Reviewer: pending  
Review result: pending  
Open blockers: T043, T031, T017; PostgreSQL worker integration; cancellation/progress and durable error detail; browser flow; formula/export policy.  
Next eligible task by dependency order: close outstanding T043/T031/T017 prerequisites, then complete T044 acceptance review.

## Increment 2 — row-error records, progress checkpoints and terminal validation (2026-10-08)

Implemented the two open checklist items that do not depend on a policy decision:

- **Durable, source-line row errors.** `parseTrialBalanceStream` and `parseTrialBalance` now collect every row-level defect with its source line instead of stopping at the first one. Collection is capped at 100 errors (`MAX_ROW_ERRORS`), so a hostile file cannot grow the list without bound. Each rejection is a `TrialBalanceValidationError` carrying `rowErrors`. Migration `202610080002_tb_import_row_errors_and_progress` adds the append-only `TbImportRowError` table, bound to its import by a composite foreign key, unique per `(importId, sourceLine)`, with a trigger that blocks UPDATE and DELETE. The worker writes these rows in the same transaction as the FAILED status.
- **Validation is terminal.** A permanent input defect is no longer retried three times. The operation fails with the stable code `TB_IMPORT_INVALID`, and redelivery of the same job changes nothing. Transient failures (hash mismatch, database errors, cancellation) keep their previous retry behaviour.
- **Progress checkpoints.** After each committed 1,000-row chunk, the worker records the number of rows staged on `background_operations.progressRows`. The write uses its own connection, so the value survives the rollback of the staging transaction. Progress is advisory: a failed checkpoint does not fail the import. Cancellation was already cooperative (T031) and is now exercised together with the checkpoint.
- **Grants.** `scripts/provision-local-roles.ts` grants the worker role `INSERT` on `TbImportRowError` and nothing wider.

Not implemented, by design: the formula-like export hazard item stays open. The decision register has no approved export or formula policy, and this parser does not write spreadsheet files, so no default was invented.

### Verification (this increment)

| Command / test | Result | Evidence |
| :--- | :--- | :--- |
| `pnpm build:server` (`prisma generate && tsc -b`) | exit 0 | local run |
| `pnpm verify:task -- T044` (build, parser unit, staging integration, validation integration) | exit 0; parser 8 of 8 (`packages/server/tests/parser.test.ts`), `tests/tb-staging.integration.ts` 1 of 1, `tests/tb-validation-progress.integration.ts` 1 of 1 on PostgreSQL 18.6 | local run |
| `pnpm verify:affected` | exit 0; 31 files, 147 of 147 Vitest tests; boundaries and typechecks pass | local run |
| `pnpm lint` | exit 0; import boundaries pass | local run |
| `git diff --check` | exit 0 | local run |

New PostgreSQL assertions cover: three distinct defects recorded at lines 3, 4 and 5 with the first message as the summary; zero staged rows after rejection; one attempt and terminal `TB_IMPORT_INVALID`; no duplicate evidence on redelivery; 150 defects capped at 100 records; cancellation at the boundary after the first chunk leaving `progressRows` = 1,000 while the staging rolls back to zero rows.

### Remaining T044 items and blockers

- Formula-like export hazard policy: open, awaiting an approved decision.
- The worker role's grants are verified by inspection of the provisioner, not by running the worker as that role; the tests run as the migration owner.
- Row errors are stored but not yet exposed through an API or UI.
- T043 remains IN_REVIEW, so T044's dependency on it is not yet DONE. T044 stays IN_REVIEW.

## Addendum — DN-03 / D15: formula-like export text (2026-10-08)

The owner decided DN-03 as option A. The Practice trial balance and profit and loss CSV exports now protect text cells that begin with =, +, -, @, tab or carriage return by prefixing an apostrophe. Amount and count cells are never altered, and each exporter names its amount columns explicitly. The shared helper is `apps/web/src/csv-export.ts`, covered by `apps/web/src/csv-export.spec.ts` (3 of 3).

Verified: `pnpm verify:task -- T044`, `T145` and `T146` (exit 0); the Practice trial balance and profit and loss specs (existing assertions unchanged); `pnpm verify:affected` (161 tests); `pnpm lint`; `pnpm build` (Angular production build).

## 2026-12-21 — Accounting upload disconnects

Base cfc64f32, synchronized through 8352dded. The fieldwork period controller observes premature response closure. Trial balance and ledger upload services propagate the signal to their parser workers and check for cancellation inside their write transactions. The source review, grants, audit and commit boundaries remain unchanged. A disconnected client must still reconcile the original bytes because cancellation cannot undo a commit. No schema, public API or provider changes.

- Before the fix, `bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` failed with two retained datasets after disconnect. A subsequent test initially waited for the pooled connection to go idle. The corrected test waits for the specific virtual transaction to leave pg_locks. With RUN_LARGE_PERIOD_INTAKE=1 the suite passed in 73.20s on Bun 1.5.0 and isolated PostgreSQL 18.6. [Cancellation and retry evidence](../C26/ac48-intake-envelope.md#2026-12-21-disconnected-accounting-uploads) covers both importers and the separate large workload.
- `bun --bun run verify:task -- T044` first failed because no local S3 service was listening on port 9000. It passed with the compose-pinned RustFS image in a disposable loopback container with isolated temporary storage. The container was stopped after the run.
- With pinned Node 26.15.0 for Playwright, AUDITSPHERE_REFERENCE_BUILD set to the retained AC-37 reference Angular build and RUN_INTAKE_BROWSER=1, the same integration command passed in 130.63s. Chromium verified reviewed import recovery, adjustment plans, specialist receipt recovery, workpaper autosave and submission, and independent cash review. Browser checks used synthetic local sessions. The disconnects themselves were exercised over HTTP.
- Initial browser checks found a reviewer test registered without its separate fixture and raster differences from fractional offsets and rounded edges. The comparison now retains the natural capture and gives journal and workpaper regions a separate paint layer with a subpixel page adjustment. It asserts unchanged width, height and horizontal position, verifies the rounded document position and compares the entire aligned PNG byte for byte at 390 and 1440 pixels. No masks or tolerance. Production styles are untouched.

Rollback can revert controller and service signal handling together without changing sealed source history. A rollback would restore the risk of continuing a disconnected import.

With RUN_INTERNAL_REVIEW_BROWSER=1 the dedicated reviewer fixture exercised all seven independent component review cases in Chromium and the suite passed in 76.72s. `bun --bun run lint`, `bun --bun run verify:affected` (611 tests, type checks and both builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.

## 2026-12-21 — Staff import cancellation

Started at 9a6c51e7 and synchronized through 55980b54. Angular trial balance and GL uploads pass an optional abort signal through the existing Api command path. Cancelling unsubscribes from HttpClient and keeps the outcome unconfirmed. The form resets earlier receipt checks and assent before each write. Pending trial balance checkpoints cannot be discarded during import. No automatic resubmission, new API, migration, admission change or provider operation.

[Partial recovery evidence](../C26/ac48-intake-envelope.md#2026-12-21-staff-cancellation-and-partial-recovery) uses an isolated PostgreSQL row lock on the second reporting period. The full-size suite ran separately with RUN_LARGE_PERIOD_INTAKE=1. Test data was synthetic. Roll back the optional client signal and the two controls together if needed. Preserve the server disconnect safeguards and any previously committed receipts.

The browser test holds the initial write before delivery, cancels with the visible button, checks the disabled submit action and requires a new server receipt read, acknowledgement and fresh assent. Subsequent imports reach the live local API. The separate PostgreSQL test disconnects a real HTTP request during persistence. Browser checks do not establish production proxy behavior.

- `bun --bun run test:ui` passed 2,658 tests across 262 files with two scrollTo environment warnings. The two upload suites passed 15 baseline tests and 17 after adding cancellation coverage. The browser harness initially used Promise.withResolvers, unsupported by the TypeScript target. It now uses an ordinary promise.
- `bun --bun run verify:task -- T044` passed with disposable RustFS and PostgreSQL. `bun --bun run lint`, `bun --bun run verify:affected` (611 tests, type checks and both production builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` with AUDITSPHERE_NODE_BIN pointing to Node 26.15.0 and AUDITSPHERE_REFERENCE_BUILD to the local AC-37 Angular build passed in 142.04s, including five automated Chromium journeys and the partial recovery regression.

## 2026-12-21 — Partial rejection recovery

Baseline AuditSphereJS 2e2223c90ebda38ba319c464d69f29ea439435b6 (all 15 hosted jobs passed in [50805714326](https://github.com/nirzaf/AuditSphereJS/actions/runs/50805714326)), source master 1f452b1068fc9efd1fe51c02a2d6eb97b07c2941. The Angular trial balance upload keeps multi-period failures pending until receipt review. The single-period path retains definitive refusal behavior. Revert this component change and associated tests together if required. No server, schema, authority, deployment or contract change.

- The new 400 and 409 cases failed on the previous component. After the fix, `bun --bun run test:ui --include=apps/ui/src/app/features/engagements/tb-upload.spec.ts` passed all 12. `bun --bun run test:ui` passed 2,661 tests across 262 files with two DOM scrollTo warnings. `bun --bun run verify:task -- T044` passed with disposable PostgreSQL 18.6 and RustFS.
- Initial browser runs exposed a fixture collision with the reference default year and an outdated six-dataset assertion. Synthetic 2021 and 2022 now preserve that default. The test checks all seven datasets by count and explicitly checks the sealed 2021 and 2027 rows, absence of 2022 and two worker validations. A desktop workpaper comparison intermittently differed on its bottom pixel row. The aligned capture now centers the panel and waits for paint. Natural captures remain and aligned comparisons still require exact bytes at both widths.
- A repeat NestJS startup hook and two browser-enabled integration runs timed out. No deadlines changed. Final sequential run on Bun 1.5.0 passed `bun --bun run lint`, `bun --bun run verify:affected` (611 tests, type checks, both builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts`. With AUDITSPHERE_NODE_BIN pointing to Node 26.15.0 and AUDITSPHERE_REFERENCE_BUILD to the local AC-37 build, `RUN_INTAKE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 153.58s with five automated Chromium journeys. Local timing variability remains. See [partial rejection recovery](../C26/ac48-intake-envelope.md#2026-12-21-partial-rejection-recovery).

## 2026-12-22 — Sparse period evidence

On base `bea442dc`, `fieldwork/period-intake.ts` projected every missing
trailing field before checking the size of the split evidence. It now
accounts for the delimiters before allocating them. Validation continues
after overflow to preserve late row errors. Reverting the parser change
restores the earlier allocation strategy. No schema, contract, dependency
or admission limit changed. See [fixture and measurements](../C26/ac48-intake-envelope.md#2026-12-22--sparse-trial-balance-memory).

- `bun test packages/server/tests/period-intake.test.ts` passed 10 tests. The first boundary fixture exceeded its intended size before padding. Reducing the generated header to 9,880 extra fields allowed an exact 10,000,000-byte case followed by a one-byte overflow, independent period and late precision error.
- `bun --bun run verify:task -- T044` passed with disposable RustFS and PostgreSQL 18.6. `bun --bun run lint`, `bun --bun run verify:affected` (639 tests, both Angular builds and type checks), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
- `RUN_INTAKE_BROWSER=1 RUN_LARGE_PERIOD_INTAKE=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` passed in 142.63 seconds with the AC-37 reference build and Playwright on Node 26.15.0. Five Chromium cases covered reviewed intake recovery, adjustment plans, specialist calculations, workpaper autosave and independent cash review. The separate HTTP fixture processed 100,000 rows across five periods in 6,261 ms through validation and retried in 319 ms. This does not establish single-period capacity or staging acceptance.
