# T162 restore drill evidence

## 2026-12-22 — Local verification only

Base `6a01383d`. The new recipe in `scripts/verify-task.ts` runs the backup
monitor and both restore journeys. The physical fixture in
`apps/api/tests/archive-pitr.ts` now transfers backup data to a fresh container.
`apps/api/tests/audit-release-archive-ui.integration.ts` verifies the restricted
API and times the read-back. No production code, migrations, grants, contracts
or dependencies changed. Reverting the fixture and recipe restores the
previous test arrangement.

- `bun --bun run verify:task -- T162` passed three backup monitor unit tests and three integration suites. One detected a stuck WAL archive. The [logical recovery](../C26/ac49-local-queue-recovery.md) transferred and restored the database in 4,495 ms and checked the pending import against separately restored object storage. The [physical recovery](../C26/ac49-physical-recovery.md#2026-12-22--fresh-container-and-missing-wal) rejected incomplete WAL and verified the promoted archive.
- `bun --bun run lint`, `bun --bun run verify:affected` (639 tests, type checks and both Angular builds), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed. Focused ESLint and the full recipe ran with the final approval comparison.
- This test-only change used the real API on loopback. No UI changed or interactive browser verification ran.

T162 stays open for owner-approved schedules, recovery objectives, separate
staging infrastructure, configuration and key recovery, and external
provider reconciliation. The local recipe cannot authorize resuming delivery.
