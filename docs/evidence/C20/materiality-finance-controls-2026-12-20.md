# Materiality and finance control checks, 2026-12-20

Tested on main at d582e4c0 with Bun 1.5.0 and disposable PostgreSQL 18.6.
The [project adoption record](../../parity/handoff/2026-12-20-owner-decisions-adopted.md)
retains the existing D04 and D07 rules. These results cover software behavior.
Professional approval, live provider access and deployment acceptance remain separate.

| Control | Observed result |
| --- | --- |
| M2-06 | AC-08 and AC-09 bind materiality to published data and independent approval. Absolute exposure below TE by 0.000001 was green, equality at TE amber and equality at PM red. High inherent risk forced red. A changed basis invalidated prior evidence. |
| M5-02 | AC-39 and AC-40 gave 80% utilization for 4,800 billable minutes and 6,000 available. Zero capacity produced no percentage. The QAR 20,000 fee less QAR 25,000 standard value gave negative QAR 5,000 contribution. Missing costs left cost, profit and margin unavailable. |
| M5-04 | AC-42 exercised balanced posting, locks, reversal, deferred advance recognition, withdrawals and approved accruals. Separate onboarding and expense fixtures checked invoice and payment journal links, retained receipts and independent review before posting. |
| M5-05 | AC-41 and AC-42 covered historical aging before later receipts and credits, March and May receivable control totals, a balanced trial balance, monthly income and expense, and prior-year comparisons. The aging fixture posts corresponding control entries explicitly. It checks reconciliation, without assuming automatic posting from that report. |

All 34 unit cases and all ten integration files passed. Reproduce from the repository root.

```sh
bun test tests/materiality.test.ts
bun scripts/run-bun-tests.ts --integration tests/materiality-persistence.integration.ts tests/risk.integration.ts tests/practice-ledger.integration.ts
bun scripts/run-bun-tests.ts --integration apps/api/tests/acceptance-practice-economics-ui.integration.ts apps/api/tests/acceptance-receivables-aging-ui.integration.ts apps/api/tests/firm-end-of-service-ui.integration.ts apps/api/tests/firm-trial-balance-ui.integration.ts
bun scripts/run-bun-tests.ts --integration tests/commercial-onboarding.integration.ts
bun scripts/run-bun-tests.ts --integration tests/practice-expense-receipts.integration.ts apps/api/tests/firm-books-ui.integration.ts
```

The API suites use Fastify HTTP. No interactive browser or production tenant was used.
