# 2026-12-21 · Historical receivables time attribution

- **Contributor:** Codex backend/integration lane. **Base:** `f7dbcb6c6c6c883047299dc03c1a0f2e82ade0cb`.
- **Owned files:** `packages/server/src/modules/practice/receivables-aging.ts`, `apps/api/tests/billing-fee-invoices-ui.integration.ts` and [the C26 time-attribution evidence note](../../evidence/C26/receivables-time-attribution-2026-12-21.md). No Duet UI/browser fixtures, archive, consolidation, migrations, shared checklist or provider changes.
- **Scope:** AC-41/T147/OPS-02. Keep the pinned source’s same-firm time-line join, single/multiple engagement rule and historical invoice scope; verify how the signed-in report and CSV reconcile the same synthetic amounts. Avoid transferring or repeatedly scanning line-level identities for each invoice.
- **Checks:** T147 on migrated isolated PostgreSQL, affected build/type/unit gates, lint/contracts and workflow policy. No new acceptance credit, staging load or deployment implied.

The candidate demonstrated the prior-date exclusion and both time-invoice attributions via signed-in HTTP and CSV. T147 passed both PostgreSQL suites; the staged workload envelope and provider evidence remain open. This slice does not change the traceability counts.
