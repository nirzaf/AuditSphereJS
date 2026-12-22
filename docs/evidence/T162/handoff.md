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

## 2026-12-22 — Backup identity and current WAL configuration

Base `3b61b615`, Bun 1.5.0, macOS arm64, disposable PostgreSQL 18.6.
The original monitor returned `ok` after a successful archive followed
by removal of the archive command with archive mode still on. The updated
`scripts/check-backup.ts` checks for a configured command or library and
compares the expected cluster, receipt and connected system identifiers
when configured. The [runbook](../../runbooks/backup-monitor.md) and
[external configuration](../../EXTERNAL-CONFIGURATION.md) cover setup.
No migration, application contract, production permission or dependency changed.

- `bun test tests/backup-monitor.test.ts` passed four tests. The first integration test edit declared a fixture variable twice. After correcting it, the old monitor failed the disabled destination case. The corrected monitor passed `bun scripts/run-bun-tests.ts --integration tests/backup-monitor.integration.ts` under a dedicated local login, including mismatched IDs that round to the same JavaScript number, unavailable permissions and stalled archiving.
- `bun --bun run verify:task -- T162` passed four unit tests and all three integration suites. The final test combined a receipt mismatch with overdue WAL and unavailable backlog evidence. The physical drill used the exact system identifier from the verified backup manifest in `apps/api/tests/archive-pitr.ts`. Identity matched before, during and after the simulated archive failure. Restore point `0/6022318` passed restricted API read-back in 4,070 ms from WAL transfer.
- The first overlapping build commands collided while generating Prisma Client. Run T162 and `verify:affected` sequentially in a shared checkout.

A physical replica can have the same system identifier. The production
scheduler, independently approved target, trusted receipt ingestion,
timeline continuity and paging delivery remain external checks.

The sequential rerun passed `bun --bun run lint`, `bun --bun run verify:affected`
(640 tests, type checks and both Angular builds), `bun --bun run contracts:check`,
`bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts`.
No browser interface changed.

## AC-49 terminal recovery result

[The isolated missing-WAL drill](../C26/ac49-physical-recovery.md#missing-wal-and-server-exit)
passed twice after the change. The T162 repeat took 41.12 s for the release
integration and recovered to `0/6027B98` with the same balanced totals.
Lint, verify:affected (641 unit tests, type checks and both Angular builds),
contracts:check, traceability, CI workflow validation and verify:task T162
passed. This test-only change has no browser or production surface.
