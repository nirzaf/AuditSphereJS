# AC-39 — approved no-charge time and unavailable standard value (2026-12-19)

Base: 837af414. Owner: gap-practice (shared task-9). This slice closes the AC-39 gap in
`apps/api/tests/acceptance-practice-economics-ui.integration.ts`; it does not change revenue recognition,
D07 policy or shared traceability registers.

## Behaviour

- Independently approved non-billable time is already held in `NativePracticeTimeEntry` through the append-only
  approval event stream. `practiceAnalytics` now also reads `NativePracticeTimeCurrent` rows with
  `status = 'APPROVED'` for the selected work-date period. Those minutes count in `actualMinutes` and
  `nonChargeableMinutes` (and therefore in budget variance) but not in standard value or the department utilization
  numerator. Draft, returned, submitted and superseded native entries are not counted. A revision that supersedes
  an approved entry leaves only the replacement APPROVED row in the current projection.
- `PracticeTimeEntry` now permits an approved billable entry without a captured charge-out rate: `rateCardId`,
  `hourlyRateSnapshot` and `chargeOutValueSnapshot` are nullable together (all null or all set), enforced by a
  replacement snapshot trigger and a pair check constraint. A missing captured rate makes the engagement's
  `standardValue`, realization and contract contribution unavailable (`null`), never zero; its approved minutes
  still count in `actualMinutes` and department utilization.
- `PRACTICE_ANALYTICS_DEFINITIONS` now states that no-charge time is in approved actual hours but not the
  utilization numerator.

## Files changed

- `packages/server/src/modules/practice/practice-analytics.ts` — reads approved native non-billable time;
  nullable captured-rate handling for standard value and contract contribution; definition text.
- `packages/server/src/modules/practice/time-entries.ts` — nullable rate snapshot in entry view/list totals.
- `packages/server/src/modules/practice/unbilled-time.ts` — missing captured rate yields null standard value.
- `packages/server/src/modules/practice/engagement-planning.ts` — missing captured rate makes budget actual cost
  incomplete (null) rather than omitting the row.
- `prisma/schema.prisma` — `PracticeTimeEntry.rateCardId`, `hourlyRateSnapshot` and `chargeOutValueSnapshot`
  nullable; optional rateCard relation; comment.
- `prisma/migrations/202612190003_practice_time_missing_rate_snapshot/migration.sql` — new migration.
- `apps/api/tests/acceptance-practice-economics-ui.integration.ts` — AC-39 coverage.
- `tests/practice-rates.integration.ts`, `tests/practice-time-entries.integration.ts` — six + three `!`
  null assertions only, required because the generated Prisma type for the two snapshots is now nullable.
  These two files are outside the nominal write scopes but are test-only type fixes; no assertion values changed.

## Migration 202612190003

- Drops NOT NULL on `PracticeTimeEntry.hourlyRateSnapshot`, `chargeOutValueSnapshot` and `rateCardId`.
- Replaces the two old check constraints with null-aware checks and adds
  `PracticeTimeEntry_rate_snapshot_pair_check`: all three columns must be null together or all non-null.
- Replaces `guard_practice_time_entry_snapshot()` so the all-null unpriced case still validates the effective
  grade and engagement membership but requires no rate card; the captured-rate path is unchanged.
- No existing rows can be null; the constraints validate on deploy. Testcontainers PostgreSQL 18.6 deployed the
  migration from an empty database in the acceptance run.

## Checks run

```
bun --bun run build:server
bun scripts/run-bun-tests.ts --integration apps/api/tests/acceptance-practice-economics-ui.integration.ts
bun scripts/run-bun-tests.ts --integration apps/api/tests/practice-analytics-ui.integration.ts
bun scripts/run-bun-tests.ts --integration tests/practice-rates.integration.ts tests/practice-time-entries.integration.ts
bun scripts/run-bun-tests.ts tests/practice-analytics.test.ts packages/server/tests/engagement-budgets.test.ts
bunx tsc -p tsconfig.tests.json --noEmit
bunx eslint <changed source and test files>
bun --bun run boundaries
```

- acceptance-practice-economics-ui: 1 pass, 0 fail (AC-39 + AC-40).
- practice-analytics-ui: 1 pass, 0 fail.
- practice-rates: 1 pass, 0 fail; practice-time-entries: 1 pass, 0 fail.
- practice-analytics unit: 7 pass, 0 fail; engagement-budgets unit: 6 pass, 0 fail.
- tsc tests: no output; eslint: no output; boundaries: passed.

## Remaining gaps / limitations (for lead review)

- Shared traceability notes still describe the old D-P23/D-P66 boundary (every retained time entry is approved
  billable, non-chargeable minutes zero). Those notes and the AC-39 status should be updated by the lead after
  review. D07 remains pending; this slice makes no revenue or accounting-policy claim.
- `recordPracticeTimeEntrySchema` (packages/contracts, outside this task's write scope) still has no
  billable/no-charge classification and the recording command still requires a rate. No-charge is recorded and
  approved through the existing native time workflow; missing-rate time is a historical/imported approval state.
- Follow-up task-13 (below) makes the time-entry view and list totals nullable; it replaces the earlier zero
  value for an unpriced contributing row.
- A missing-rate contract contribution is covered by the existing `calculateContractContribution` unit fixtures
  (capturedRate null) and by the new HTTP standard-value assertion; the acceptance fixture does not create a
  second fee agreement for the missing-rate engagement.
- Live provider or owner acceptance is not claimed.

## Follow-up task-13 — nullable transport contract and unavailable totals

Base f009b4d5. `practiceTimeEntryViewSchema` now accepts null `hourlyRate` and `chargeOutValue`;
`practiceTimeEntriesSchema` accepts null `chargeOutValue` for each day, week and `totals`.
`listPracticeTimeEntries` combines captured values with a null-propagating add, so a day, week or total that
includes an unpriced contributing entry is `null` rather than a zero or partial amount. Captured-only days and
weeks keep their money total.

Files: `packages/contracts/src/index.ts`, `packages/contracts/openapi.json` (generated; the T140 schemas are
not in the `contractSchemas` map, so `packages/contracts/schema.json` is unchanged), and
`packages/server/src/modules/practice/time-entries.ts`; tests in
`tests/practice-time-entries.integration.ts` (service list + schema parse) and
`apps/api/tests/acceptance-practice-economics-ui.integration.ts` (HTTP GET through
`PracticeTimeEntryController` + serializer for an unpriced entry: hourlyRate/chargeOutValue null, day/week/total
chargeOutValue null, minutes preserved). No UI consumer of the T140 `/practice/time-entries` endpoint exists in
`apps/ui` or `apps/web` (the `apps/ui` time screen reads the separate native nonbillable workspace and has no
rate fields), so no UI decoder/template/spec changed.

Checks: `bun --bun run build:server`, `bun --bun run contracts:generate`, `bun --bun run openapi:generate`,
`bun --bun run contracts:check` (pass), `bun scripts/run-bun-tests.ts --integration
tests/practice-time-entries.integration.ts` (1 pass, 0 fail), `... apps/api/tests/acceptance-practice-economics-ui.integration.ts`
(1 pass, 0 fail), `... apps/api/tests/contracts.integration.ts` (1 pass, 0 fail), `bunx tsc -p tsconfig.tests.json
--noEmit`, `bunx eslint <changed files>`, `bun --bun run boundaries`, and `bun --bun run typecheck:built` (including both Angular builds): clean.
