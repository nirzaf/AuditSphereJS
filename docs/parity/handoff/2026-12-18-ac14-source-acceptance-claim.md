# Claim: AC-14 repeated imports and atomic source acceptance (Claude, 2026-12-18)

Scope: one new integration test, `tests/period-source-acceptance.integration.ts`,
plus its registration in `package.json` `test:integration` and CI shard 6, and the
AC-14 entry in `docs/parity/traceability/status.json`.

No product code, migration, matrix or lifecycle file is touched. The test drives the
existing `PeriodDataset`, `PeriodDatasetRow` and `PeriodSourceDecision` database rules
and the existing `validatePendingPeriods` worker.

Also covered by this claim: `tests/idempotency-outcomes.integration.ts` (AC-45), a
title tag on `tests/idempotency.integration.ts`, and their registration. No product
code changes.
