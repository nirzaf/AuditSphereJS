# Invoice workbench filtered totals

Integration writer, exact base `4e26b45d`. Scope: the firm invoice workbench read in `packages/server/src/modules/practice/invoice-workspace.ts`, its existing finance HTTP fixture, and T069 evidence. Move full-cohort statistics into PostgreSQL and match .NET's literal, case-insensitive invoice-number search. Keep the firm-wide read gate, posted accounting, credits, terms, source links, page size, response policy and client intake/UI unchanged.

The original target reproduced the literal-search mismatch in the existing signed-in finance fixture. See the [T069 evidence](../../evidence/T069/invoice-workbench-filtered-totals-2026-12-21.md) for exact scope and verification.
