# T073 · Admission to portal planning

## 2026-12-15 · main · In progress

R020, R021, R080 and D04. `packages/server/src/modules/practice/public.ts` now returns the exact contract and settlement facts for one non-void advance. The amount is recalculated using the invoice issuer's decimal rule. `packages/server/src/modules/governance/lifecycle.ts` uses the same evidence for gate preview and commit. After payment and receipt it checks the issued letter's accepted contract, revision, fee and currency and revalidates both independent approvals. The activation transition records the approval and invoice identifiers. See the module READMEs. No migration, dependency or transport schema change.

`scripts/verify-task.mjs` runs `tests/commercial-onboarding.integration.ts` and `apps/api/tests/portal-auth.integration.ts`. The exercises use Bun 1.4.5 and disposable PostgreSQL 18.6 databases. The commercial fixture changes the review version in a transaction and checks refusal and rollback before a concurrent retry. The amount is QAR 120,000.02 with a QAR 60,000.01 advance. Separate tests cover the [reviewed activation workflow](../C07/handoff.md) and [portal scope](../T020/handoff.md).

### Limits

The admission check does not complete T073. Automatic liaison onboarding, secure invitation delivery, provider reconciliation and the dedicated activation interface require further work. T037 requires verified, consented recipients. A routing role alone cannot establish these facts. No external messages were sent and no tenant settings were changed.

### Recorded checks

`bun --bun run verify:task -- T073` passed with the WSL Docker helper. The onboarding suite passed one of one in 86.71 seconds. The stale review after invoicing was refused. No command receipt or state change survived that attempt. Concurrent use of the same request then returned equal results and one transition linked to the proposal and reissued invoice. The Fastify portal suite passed one of one in 92.20 seconds. It checks mandatory first reset and that an authenticated identity has no operational access on an unpaid period. AC1 is covered in these fixtures. AC2 and AC3 still need integrated liaison creation and delivery.

`bun --bun run verify:affected` passed both Angular production builds, TypeScript builds and 215 tests across 42 files with 81,518 assertions. `bun --bun run lint` passed boundaries, skills and parity inventory validation. `bun --bun run contracts:check` matched runtime schemas and OpenAPI. `bun scripts/verify-ci-workflow.mjs` passed. These checks included the matrix verification changes and the portal teardown correction.
