# Scoped native period blockers (17 December 2026)

One additional partial mapping: GET /api/ui/accounting/clients/:id/periods/:periodId/readiness. This is an internal, read-only report over the current first native draft period. It is not the full close checklist. It requires explicit NATIVE_PERIOD_READINESS authority, a current scoped seat and the accepted bookkeeping mandate; the UI does not infer access from journal or period setup.

The repeatable-read projection counts unposted manual journals and reversals, draft settlements, and live unresolved submitted invoice and credit-note journals. Returned and approved submissions are not counted as unresolved. A retained opening awaiting independent approval has its own blocker. Access is checked again before disclosure. No liability, ledger line, journal, opening or period is changed.

Package, specialist, prior-period, reconciliation and final review completeness are not established here. The unsupported-checks blocker is always present, package count is unknown, and close, decision and reopening actions remain unavailable even if every displayed native count is zero.

## Local checks

The synthetic PostgreSQL 18.6 rehearsal and restore, client-acceptance integration and built Chromium check exercised actual draft settlement evidence, scoped access and revocation, and unchanged signed ledger and period state. Production UI and server builds, 27 focused Angular tests, 483 Bun tests, workflow, boundary, API schema, OpenAPI and matrix checks were run locally. No operational environment was contacted for closing or reopening.
