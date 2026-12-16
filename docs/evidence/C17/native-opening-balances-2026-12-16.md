# Opening balances: scoped manual comparison

A preparer can enter signed opening and agreed totals for an exact date
in the active financial statement audit, in the engagement currency.
This register records text references, not verified linked prior periods
or procedure results. It does not select trial balances or certify an
opening-balance bridge, a report or completion of the audit.

One current comparison per engagement and date is derived from immutable
revisions. Exact six-place decimal arithmetic is bounded on inputs and
the signed difference. A nonzero difference prevents independent review.
A zero difference is eligible for review, not approval by itself.
Only a different authorized reviewer can confirm that exact revision.
A later preparation retains earlier review comments and basis as history
but clears the effective independent review. Commands require a fresh
preview, explicit confirmation and actor-scoped receipt recovery.

Migration `202612160115_native_opening_balance_verification` is required.
Provision SELECT and INSERT for the API alone. Retain all history and
receipts on application rollback. Older binaries cannot express these
comparisons and must not infer clearance. See [the candidate matrix](../../parity/README.md).

## Local verification

The PostgreSQL 18.6 fee-payment integration uses an activated audit and
separate authorized staff sessions. It checks a one-millionth difference,
zero with policy disagreement, independent review and later amendment.
It also exercises stale and conflicting submissions, immutable history,
owner-level tamper refusal, overflows and missing evidence. The separate
upgrade rehearsal verifies permissions, replay and dump restoration.

With `RUN_OPENING_BALANCES_BROWSER=1`, Chromium uses the built Angular UI
and a genuine local API. After a successful preparation response is
deliberately lost, the author's exact receipt recovers the saved comparison
without sending another write. A separate reviewer then verifies that
specific preparation. These are synthetic local checks only.
