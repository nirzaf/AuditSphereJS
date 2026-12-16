# Subsequent events: manual assessments

The staff register is scoped to an activated financial statement audit.
It accepts manual assessments with a matching period end and currency,
direct professional decisions and textual evidence references. A
reference is recorded as text; it does not certify a workpaper. Linked
procedures, release readiness, file freezing and signing are not covered.

List, state, preview, prepared assessment, independent review and receipt
lookup share the exact firm, client, engagement and current staff scope.
Pending assessments cannot be independently reviewed. The recording
auditor can revise an assessment but cannot approve it. A revision
clears the effective review, preserving its immutable prior revision and
actor-specific receipt. Review and prepare each require confirmation of
the current preview. Altered replay, stale content, active holds and
unknown cross-scope selections are refused.

The register needs migration `202612160114_native_subsequent_event_register`.
Provision SELECT and INSERT only for the API. Do not delete assessment
history or drop tables on rollback. A prior binary cannot enforce or
report the new assessment history; keep release decisions unavailable.
See [the candidate matrix](../../parity/README.md).

## Local verification

The PostgreSQL 18.6 authenticated fee-payment fixture exercises the
activated audit with separate preparer and reviewer sessions. It checks
explicit confirmation, scope, conflicting and repeat requests, pending
assessment refusal, independent review and a later amendment, including
owner-level mutation and orphan protection. The upgrade rehearsal checks
API-only table grants and restores a disposable dump. The optional
`RUN_SUBSEQUENT_EVENTS_BROWSER=1` Chromium journey uses the production UI
with real local HTTP responses. It drops a successful preparation
acknowledgement, recovers the exact saved receipt without another write,
then checks a different reviewer can inspect and review the saved record.
These are synthetic local checks, not provider, hosted or deployment proof.
