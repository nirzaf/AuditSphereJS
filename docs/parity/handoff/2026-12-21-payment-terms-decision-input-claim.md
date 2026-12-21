# Payment-terms decision input

Codex backend/verification lane, 21 December 2026, base `56b4e0c610984fee926e86d0f12e50f2ac1a285d`.

Owned: the decision input in `packages/server/src/modules/practice/invoice-payment-terms.ts`, the signed-in synthetic reviewer fixture in `apps/api/tests/acceptance-receivables-aging-ui.integration.ts`, and a separate C22 evidence note. Planned checks: pinned .NET Boolean binding comparison, signed-in PostgreSQL validation and retained decision read-back, existing billing/aging checks, strict/affected builds, lint, contracts, migrated TypedSQL and workflow. No authority, approval workflow, payment math, provider, offboarding, release, planning, or UI changes.
