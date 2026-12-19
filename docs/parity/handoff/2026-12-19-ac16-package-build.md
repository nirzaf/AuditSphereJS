# AC-16 completed package/comparative from restated FY2025 + reconciled FY2026 opening (2026-12-19, task-23)

Base `86999da5`. Files: `apps/api/tests/accounting-maintenance-successors-ui.integration.ts` (+121/-2), `apps/ui/src/app/features/accounting/workspace.ts` (revalidation branch, 8 lines). No server/source, schema/migration, traceability or CI edits; no commit.

## Delivered

- AC-16 fixture chain for FY2026: sealed PeriodDataset (queued ValidateTrialBalance.v1 -> SEALED -> COMPLETED evidence; its own canonical CSV/hash), PeriodSourceDecision generation 2, reviewed PeriodMapping v2 with two allocations, AdjustmentPlan + AdjustedSnapshot with the reproducible result hash (1200|250.000000, 2100|-250.000000), taxonomy lines. The FY2026 roll-forward opening bridge stays RECONCILED (prior closing 250.00 = opening 250.00).
- End-to-end package build: `POST /api/ui/accounting/packages/builds` for FY2026 with the superseded pkgId1 comparative is refused (400, restatement message); with the restated pkgId2 comparative it queues; `calculatePendingPackages()` completes it (operation COMPLETED, package id); package detail shows `comparativePackageId` pkgId2, `comparativeRestatement` (id/revisedBasis/evidenceReference from the approved restatement) and `comparativeOpeningBridge` (opening bridge id, RECONCILED). Validations include passed `COMPARATIVE_BOUND`; the build's comparative source is carried explicitly through the request's supplementary digest.
- UI revalidation mismatch fixed: the opening-bridge template and `approveOpening` now decide 'already approved/revalidate' from `approvedBy !== null` rather than `status === 'APPROVED'` (the API status is RECONCILED/UNEXPLAINED). A stale RECONCILED bridge now shows the revalidation reason field and sends the reason the server requires.

## Verification

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/accounting-maintenance-successors-ui.integration.ts` -> 1 pass, 0 fail, 18.1 s.
- `bun --bun node_modules/@angular/cli/bin/ng.js test ui --watch=false --include=apps/ui/src/app/features/accounting/workspace.spec.ts` -> 14 passed.
- `./node_modules/.bin/tsc -p tsconfig.tests.json --noEmit` -> exit 0.
- `bun --bun run boundaries` -> passed. (Server dist already carried the comparative changes from the prior round; no server source changed here.)

## Limits

- The completed package is `REVIEW_REQUIRED`, not `VALIDATED`: the FY2026 fixture has no accepted GL population, so the worker's `CASH_FLOW_SOURCE_LINEAGE` check is `passed:false` (the only failed required check). A fully VALIDATED package would need an accepted FY2026 ClientLedgerBatch/decision and cash-flow source allocations seeded too.
- UI spec was not extended to pin the new revalidation branch (spec file not in this task's write scope); the existing 14 tests pass unchanged.
- FY2026 fixture additions remain in the AC-16 suite's database for the rest of the run; the full suite passes with them.
