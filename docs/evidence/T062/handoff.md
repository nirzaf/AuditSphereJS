# T062 proposal dispatch evidence

2026-12-21, Bun 1.5.0 and PostgreSQL 18.6. See [T037](../T037/handoff.md#restricted-commercial-dispatch)
for the worker and API login tests, migration, authority checks and rollback.
`bun --bun run verify:task -- T062` passed six integration suites including
client-only exact proposal acceptance, plus 2 portal proposal and 24 module
workspace Angular tests. No UI changed. Simulated dispatch does not verify a
live mailbox or complete broader rendering and professional review gates.

## 2026-12-23 — Proposal currency at acceptance

The fee-payments PostgreSQL fixture dispatched a 20,000 QAR offer and recorded
acceptance. Rechecking the same response with USD in the proposal projection
returned true before this fix. The test changes only the in-memory projection.
It also checks that lowercase qar still matches QAR.

Commercial review, rendering, dispatch eligibility, response entry and
revalidation, onboarding, letter terms and fee setup now compare the decimal
fee and currency together. Declines do not bind terms. No stored record,
permission, exchange rate or schema changed. Reverting this change reopens
the equal-amount currency mismatch. Review inconsistent offers before retrying
and retain their original dispatch and acceptance records.

Lint, verify:affected (645 unit tests), T062 and T088 with
RUN_PLAN_RENEWAL_BROWSER=1 passed. The fee-payments integration passed in
153.77 s with RUN_ACTIVATION_BROWSER=1 and RUN_PERIOD_PLAN_BROWSER=1,
including the USD refusal and case-insensitive match. Browser automation
covered normal workflows. The currency discrepancy was exercised at the
evidence boundary, without sending real mail.

## Portal proposal read authority

The original PostgreSQL integration failed at the new same-engagement denial
because a second portal member could read the fee. The corrected service
checks the email on the authenticated membership against the same firm,
client, active primary Managing Director role and contact validity dates used
for credential issuance and acceptance. The existing generic denial prevents
disclosing proposal details. The test covers both presented and accepted
terms and denies the former recipient after contact expiry in the same session.

This affects portal proposal reads only. No migration, new grant, historical
record change or live identity operation. Reverting would allow an unrelated
member of the engagement to read terms again. Keep this check on rollback.

Bun 1.5.0 passed the focused PostgreSQL test, lint, verify:affected including
645 unit tests and both Angular builds, and T062 including six integrations
and 26 Angular tests. Service authorization was exercised with synthetic portal
sessions. No interactive browser or external identity verification.

## Acceptance receipt authority

The PostgreSQL integration reproduced an acceptance retry returning the
original result after the primary Managing Director contact expired. The
session and engagement membership were still active. The service now checks
the contact before looking up the receipt. The original recipient can retry
while authorized. After expiry the same request receives the generic denial,
the stored receipt still matches the original result and the audit contains
exactly one acceptance. No schema or stored data change. Reverting the check
would disclose the acceptance result after commercial authority expires.

The focused integration failed before the change and passed afterward.
Lint, verify:affected (645 unit tests and both Angular builds) and T062
(six integrations and 26 Angular tests) passed. This was a server change
verified with synthetic sessions. No interactive browser or live provider run.

## Effective advance clearance

AC-06 treats a scheduled advance as unpaid until its clearance time. A valid
proposal credential still permits acceptance-only sign-in. Multi-firm checks
run before filtering grants so a future timestamp cannot hide a conflicting firm.

- `portal-auth.integration.ts` checks invitation issuance one millisecond before
  and exactly at clearance, failed redemption without consuming the token or
  creating a session, and upload and realtime denial for a signed-in client.
- `fee-payments-ui.integration.ts` checks the contact access projection and
  receipt authorization before clearance and after restoring an effective grant.
- `audit-completion-release-fixture.ts` checks that a future grant cannot download
  a released bundle and that restoring clearance returns the expected file hash.

Live SharePoint provisioning and external SMTP delivery still require separate evidence.
