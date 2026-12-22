# Unbilled time standard-value rounding

22 December 2026, Codex Practice API lane; base `4cd363a1ebc64aee94b3fe3682bad113cedeb61a`.
Scope: `packages/server/src/modules/practice/unbilled-time.ts`,
`apps/api/tests/billing-fee-invoices-ui.integration.ts`, the additive
`202612220002_practice_time_exact_units` migration, and
`docs/evidence/C22/unbilled-time-value-2026-12-22.md` and its T140 handoff link. No portal, UI/UX,
operator, archive-recovery, workspace, provider, or policy changes.

Compare the retained captured rate and duration with the pinned .NET
`FirmUnbilledTimeQuery.StandardValue` calculation and the exact rate snapshot
already enforced by PostgreSQL. Run the signed-in finance report with synthetic
rows, T147, and the applicable full repository checks before publishing.

Local evidence: baseline trigger refused the exact large snapshot; after the
correction the signed-in report agreed with persisted values and the separate
pinned-rule .NET calculation. T140/T147, 639 Bun tests, both Angular builds, six
unbilled-time component tests, lint, contracts, fresh migrated TypedSQL and
verification scripts passed. See the C22 evidence for exact receipts and scope.
No provider changes, deploy, or parity-count change. Files released after the
narrow correction; historical data review is separate.
