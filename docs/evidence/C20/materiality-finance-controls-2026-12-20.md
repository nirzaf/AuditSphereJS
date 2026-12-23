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

## R23-D04 planning terminology

The Angular calculation form, manager rounding form, review preview, risk bands
and full fieldwork risk details now use overall materiality, performance
materiality and the clearly trivial threshold. Existing data keys and calculation
rules are unchanged. The limited procedure register shows the risk link and band.
The plan supplies the financial statement line item thresholds.

With Bun 1.5.0, Angular 22.3.3 and disposable PostgreSQL, the planning and fieldwork
component suites passed 113 tests. The rounding test initially found the old
label. The materiality persistence and risk integration suites passed.
Run the two Chromium journeys together with

```sh
RUN_NATIVE_MATERIALITY_BROWSER=1 RUN_NATIVE_PROCEDURE_RISK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

The browser checked the 75% and 5% inputs, preview labels, confirmed calculation
and persisted rationale. After saving and reopening the procedure risk link,
the plan displayed performance materiality of 75000000000.000000 QAR and
overall materiality of 101000000000.000000 QAR in the synthetic fixture.
Per-sample tolerable misstatement and partner approval of documented profit
normalisation remain open.

## R23-D04 partner review of profit adjustments

For assessments based on a balance publication, a preparer may supply recorded
one-off profit adjustments through the existing calculation API. Each source
approver still needs independent materiality authority. That attribution alone
cannot approve the assessment. The authenticated signer needs a valid grant,
the engagement partner grade and a current assignment to this engagement.
A hold or archived client prevents approval. Other benchmarks retain their
existing approval rules.

The partner preview shows each description, signed exact amount, currency,
reason and recorded source approver. The review binds the adjustment details
and assignment ID. Revocation followed by reassignment requires a fresh review.
The approval event records the assignment ID and adjustment digest without
copying the reasons into the event. Planning checks the assignment at the
approval time before relying on normalised thresholds. Historical records are
unchanged. Older approvals without provable partner staffing may require
reassessment.

Run the disposable integration scenario against a built server and UI with

```sh
RUN_NORMALIZATION_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/materiality-persistence.integration.ts tests/risk.integration.ts
```

The initial regression test reproduced approval with a grant alone. The
expanded test covers grade alone, revocation, a legal hold, archival, independent
approval, reassignment, exact receipt replay and audit evidence. Chromium
checks the adjustment preview and confirmation control. The authenticated
HTTP test submits the command and checks the persisted receipt.

## R23-D04 reporting-period profit adjustments

Migration `202612230007_period_profit_adjustments` adds an optional JSONB list
to the immutable period assessment. Prior assessments retain their hashes.
Each signed adjustment, description and reason participates in the calculation
hash and exact preview. The partner signs the assessment in the existing
approval workflow. The path-only approval endpoint refuses these drafts.

Run both fixtures independently after building the server and Angular UI.

```sh
RUN_NATIVE_MATERIALITY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
RUN_PERIOD_PROFIT=1 RUN_NATIVE_MATERIALITY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

The second fixture maps the credit to income in a fresh PostgreSQL container.
Chromium entered a deduction of 100 QAR, checked the reason and the resulting
499999999995.000000 QAR overall materiality, confirmed and reloaded the plan.
Authenticated HTTP checks covered a 0.000001 deduction, changed justification,
zero adjusted profit, excess scale, wrong benchmark, injected approver, manager
rounding, refusal of path-only approval and assigned partner approval. The
manager and partner both received the original adjustment evidence.

See [T088](../T088/handoff.md) for the separate per-sample requirement.
