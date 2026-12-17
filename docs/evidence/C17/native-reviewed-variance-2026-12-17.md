# Declared variance investigations (17 December 2026)

## Scope and controls

Six original operations under /api/ui/engagements/{id}/completion/variance-investigations: state by account area and period, preparation and independent review (preview + action each), and actor-bound receipt recovery. The Audit plan links to a restricted view with nativeReviewedManualEvidenceOnly and declaredAmounts set to true. **These are staff-entered figures**, not an import, verified ledger, complete audit file, or opinion qualification.

Use NATIVE_VARIANCE_PREPARE for the scoped preparer, NATIVE_VARIANCE_REVIEW for the independent approver, and current engagement authority. No default grants. Require the reviewed supplemental result, exact typed references, current approved planning inputs and absence of unresolved review notes under the same locks. No official procedure, automatic readiness, evidence upload or external notification. Scope or basis drift, ambiguous evidence, missing assent, modified request keys and unauthorized actors fail closed. Retain prior revisions and real review proof; never update or delete earlier signed assessments.

Store exact canonical six-place decimal strings. The threshold is nonnegative, compared strictly against the absolute difference. Signed percentage uses absolute expected amount, four places and half-even rounding, and remains null for a zero denominator. Unexplained material differences cannot be reviewed.

## Local verification

Disposable PostgreSQL 18 migration and restore, synthetic authenticated fee-payments integration (exact role separation, scoped evidence, signed arithmetic at the threshold, untouched versioned receipts), opt-in RUN_NATIVE_VARIANCE_BROWSER against the built Angular application (including one dropped successful response, read-only recovery and independent review), 107 focused Angular tests, Bun tests and the normal build/type, workflow, interface and lint checks. This is a limited mapping of six HTTP operations, not production approval or proof of general completion parity. Withdraw the two dedicated grants to suspend this workflow; preserve retained records and the migration.
