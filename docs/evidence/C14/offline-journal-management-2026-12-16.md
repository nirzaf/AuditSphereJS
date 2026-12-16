# Offline journal management evidence · 2026-12-16

The staff management page records an externally obtained response against one exact native adjustment-journal draft. The four mapped operations are workspace, preview, record, and actor-owned receipt lookup. A reference is staff-entered text, not a verified attachment or a client's electronic signature.

- Read access needs current scoped journal and engagement access. Recording also requires the separate `ADJUSTMENT_MANAGEMENT_EVIDENCE` grant, `ADJUSTMENT_MANAGE`, and matching active preparer, reviewer or approver membership. There is no default grant.
- Recheck the current sealed dataset, selected acceptance, worker's balanced validation, reporting period/book, revision, hold and user authority. The review digest is native and session-bound. All journal operations share one request-key namespace.
- An immutable decision preserves the actor, reason and evidence reference. It freezes edits to that revision, but does not change the technical journal status, post, export, authorize corrections, or contact a client. No authenticated portal decision is supported here.
- Migration 116 adds the grant code, decision history, protected key registry and revision guards. Apply and provision together. For rollback, disable the new recording path and retain all decisions, guards and request keys. Do not use an older writer that cannot display the retained management state.

Local verification: `period-intake-ui.integration.ts` exercises authenticated staff scope, independent source proof, stale reviews, request replay, immutable evidence and separation from technical transitions on disposable PostgreSQL. Its optional `RUN_JOURNAL_MANAGEMENT_BROWSER=1` path drives the built staff UI, loses the successful partial-decision reply and recovers by exact read without another mutation. Synthetic evidence only. Not a live tenant, hosted CI, posting or release approval.
