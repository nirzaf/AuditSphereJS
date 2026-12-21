# Charge-out rate workspace read scope

Codex backend/verification lane, 21 December 2026, base `f087ffd10400e9f815ff5df74dec877dbab39bce`.

Owned: the read projection in `packages/server/src/modules/practice/rate-cards-ui.ts`, its existing signed-in PostgreSQL integration, and a separate C08 evidence note. Planned checks: preserve source current-slot and exact STE baseline semantics, including long retained history; T139; strict/affected builds, lint, migrated TypedSQL and workflow. No write, pricing, approval, grant, UI, offboarding, renewal, or audit-plan changes.
