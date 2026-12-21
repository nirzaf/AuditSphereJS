# T147 historical receivables allocation totals

The Codex integration writer claims only the Practice aging read, its existing AC-41 fixture, T147 check registration and the linked evidence, starting from published `5be4582b`. Move the already-authorized as-of sums into PostgreSQL; keep the shared repeatable-read snapshot, firm and invoice scope, filters, currencies, report output and exports unchanged. No schema, UI, provider or workflow changes.

Evidence: [as-of settlement aggregation](../../evidence/C26/receivables-settlement-aggregation-2026-12-21.md).
