# Client accounting: native chart role review

Target: the client account role workspace at AuditSphere 68b736788a1b960d3b3ad8da80909b102e636d7d. Three mapped operations, not complete ledger or control-account parity.

With `AUDITSPHERE_NATIVE_BOOKKEEPING_ENABLED=true`, the current documented [native setup](native-bookkeeping-2026-12-16.md) and independent, real chart publication, eligible client-wide operators can propose roles and a separate reviewer can approve or reject. The chart, active posting account, role/type compatibility, chart coverage, grant and mandate are checked at the action. Proposals are distinct records, even for identical submissions. Review replay requires the same reviewer, result and normalized reason. Effective same-role intervals on a chart cannot overlap, including shared endpoints.

The eight non-control roles are revenue, purchase expense, purchase asset, tax recoverable, tax payable, retained earnings, rounding and FX. With the explicit `nativeControlRoles` capability marker the same workspace additionally supports independently reviewed AR (asset) and AP (liability) reservations. Approval records a classification, not a journal, tax calculation or posting.

Migration 122 adds two append-only tables and no seed grants. Use explicit `NATIVE_ACCOUNT_ROLE_MANAGE` or `NATIVE_ACCOUNT_ROLE_REVIEW`, the client or firm work grant and a current role-matched engagement seat. Disable the feature switch to stop new commands; retain decisions, profile and audit history. Do not revert by deleting records.

Verification: synthetic PostgreSQL migration and pg_dump restoration, client-acceptance HTTP test with actual evidence, profile, chart publication, independent and conflicting role decisions, cross-client and revoked authority checks; production Angular build and two-session Chromium journey via `RUN_BOOKKEEPING_ROLES_BROWSER=1`. The browser touched only the local test listener. This is not production evidence.

## Native control reservations (migration 132)

Only an active posting account on a genuinely approved chart can be reserved. Intervals include both endpoints. Overlapping approved roles of the same kind or another assignment of the same control account are refused. Existing posted activity during the proposed interval, or an unsupported nonzero opening balance, blocks a reservation.

The checks run under the same client lock as native journals. Generic entries, manual corrections, reversals and balance-sheet openings cannot impersonate a receivable or payable. Unsubmitted manual drafts do not become invoice entries; the protected preview, submit and post checks run against the current accounting date and role history. Returning an unpostable entry for correction is still allowed.

The PostgreSQL fixture covers two independent control reservations and refusals on both sides of the journal and opening. `RUN_NATIVE_CONTROL_ROLES_BROWSER=1` exercises the AP proposal and independent decision through the built Angular app. These controls deepen three existing URLs; no general accounting cutover or invoice posting follows from them.
