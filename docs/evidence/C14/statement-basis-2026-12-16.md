# C14 · Unadjusted mapped balances

Coverage is partial against AuditSphere 68b7367. Four read-only operations under `/api/ui/engagements/{id}/statements`: `contexts`, `workspace`, `split` and `contributions`. These display the original accepted trial balance as mapped. They are **not** a finalized adjustment package, a statement approval or a release.

## What the reader proves

* A current authenticated business seat, exact firm, client, engagement, matching role and read grant are required. Two repeatable-read snapshots must agree, followed by a fresh authority check. A contribution revision covers the full basis and viewing identity, not just the current page.
* Contexts use independently approved mappings. Explicit older approvals remain identifiable but cannot be substituted for the latest approval in the same period, book, basis, currency and entity. Ambiguous implicit choices are blocked. The current accounting generation must equal the native mapping's pre-review generation plus its own approval.
* The independently accepted, sealed dataset must still be selected and match the exact native period revision, book and import profile. The worker's accepted, balanced, completed outcome and digest are checked separately from recomputing the normalized trial-balance digest over retained rows. Only a current effective published chart, approved taxonomy and complete allocations qualify.
* Source balances, split allocations and account contributions reconcile in fixed-six arithmetic. The final destination in ordinal order takes the residual. Profit reverses the signed source amounts. Position displays assets as signed and liabilities/equity reversed, but nets claims **against** assets in the total.
* Scope is bounded: 16 approved mappings, 20,000 trial-balance rows, 5,000 allocations and destinations, 1,000 summary lines per section, 25 lines or accounts per page. Browsing a second filter or page does not create a new basis.

## Boundaries and checks

The `nativeMappedBalancesOnly` marker distinguishes unadjusted balances from full statement review. Risk, comparative, variance, procedure and review data are unavailable rather than inferred from a zero count or an empty result. No procedure navigation, export, release or approval command is exposed. No general legacy statement endpoint is mapped by this change.

* `packages/server/tests/native-statement-review.test.ts`: display signs, high precision, negative split rounding, residuals, page-independent totals, malformed basis refusal.
* `apps/api/tests/period-intake-ui.integration.ts`: genuine accepted trial balance and independently approved mapping, scoped reads, filtering, stale revision rejection and no source writes.
* `apps/ui/src/app/features/engagements/statements.spec.ts`: distinct native and legacy branches, unavailable fields preserved, inconsistent or forged replies refused.
* `RUN_STATEMENT_BASIS_BROWSER=1` with the same disposable authenticated fixture: production Angular build, real split and source-account reads for an exact mapped amount beyond binary float precision. Synthetic records only.
