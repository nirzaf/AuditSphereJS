# C26 · Local upgrade and restore · 2026-12-15

OPS-01 and OPS-03 have partial evidence. The migration scripts in `nirzaf/AuditSphereJS` through `4f1511dff46f6ce4da1c79912edaf62fd49400ab` ended at `202612150017_fee_invoice_drafting`. The [tested application](https://github.com/nirzaf/AuditSphereJS/commit/4d52560f7abec9c16061dc3c94cab0aaa65b05ef) adds question evidence, activation and the private directory. No dependencies or schemas were changed for this rehearsal.

### Execution

`bun scripts/parity/rehearse-upgrade.mjs` ran under the Windows WSL Docker helper using Bun 1.4.5, Prisma 7.10.0, Docker Engine 29.10.1 and a disposable PostgreSQL 18.6 instance. WSL reported a systemd user-session startup warning. Docker and the script ran to completion with exit 0. The [runbook](../../runbooks/local-services.md#isolated-schema-upgrade-rehearsal) documents the package shortcut.

```text
Pre-upgrade schema passed
Forward migration passed
Replay passed
Role provisioning passed
Verified 108 -> 111 migrations, replay, four role checks and isolated restore of two synthetic firms.
```

The two same-named clients belong to different firms. The snapshot compared firm and client IDs, engagements and state, document keys and hash metadata, import status, account codes and decimal strings. It retained `9007199254740993.123456` and `-0.000001` without conversion to JavaScript numbers. All original migration names and checksums survived the upgrade. The second deploy left exactly 111 migrations. The database granted the API select and insert without update, delete or truncate on the four new tables. Report and worker roles had no write privileges there.

PostgreSQL restored the pre-upgrade dump into a second database without overwriting the upgraded state. The restored snapshot matched both original clients and all 108 historical migrations. The directory table was absent. The temporary working directory was removed.

### Limits

This checks a synthetic TypeScript database and SQL privileges. It does not prove .NET data conversion, migration duration at production volume, provider storage recovery, live deployment compatibility, point-in-time recovery or safe binary downgrade. A pre-upgrade backup cannot restore later writes. Actual recovery requires a separate authorization and reconciliation of intervening records and external effects.

The subsequent `bun --bun run verify:affected` exited 0 with both Angular production builds, server and test compilation and 215 unit tests across 42 files with 81,518 assertions. `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs` exited 0. Hosted CI runs the static checks and ordinary integration suites. The isolated backup rehearsal above ran locally.

## 2026-12-21 — OPS-04 filesystem growth and capacity

Base fb1fd60a, synced through bae3879c. The existing backup and queue checks had no filesystem growth signal. `scripts/check-storage.ts` reports allocated-byte deltas, usable free space and optional inode headroom with an owner and [response instructions](../../runbooks/storage-monitor.md). It binds observations to a host, resolved directory and device fingerprint. Thresholds are explicit. The check never reads business files or deletes data.

- Bun 1.5.0. Baseline `bun test --tsconfig-override=tsconfig.tests.json tests/backup-monitor.test.ts tests/acceptance-ops-release-readiness.test.ts` passed seven tests. `bun test --tsconfig-override=tsconfig.tests.json ./tests/storage-monitor.test.ts` passed four tests with 71 assertions covering exact integer arithmetic, bounds, stale, future, malformed and mismatched observations, omitted inode support, source failures and path suppression.
- `bun scripts/run-bun-tests.ts --integration tests/storage-monitor.integration.ts tests/backup-monitor.integration.ts` passed in separate processes (5.17s and 5.77s). The network-isolated unprivileged Linux fixture used the Dockerfile's pinned Bun image. An 8 MiB temporary filesystem went from steady to 6 MiB available under a 2 MiB synthetic write. Space, inode and growth alerts fired together. Removing the fixture file recovered all three. A nonexistent target returned an alert without revealing the path. The PostgreSQL 18.6 WAL backlog test also passed.
- `bun --bun run lint`, `bun --bun run verify:affected`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check` passed with both production builds and 608 Bun tests. The new suite is in the package inventory and shard 2, the shortest integration job in [run 50752904963](https://github.com/nirzaf/AuditSphereJS/actions/runs/50752904963). No UI, runtime configuration, contracts or migrations changed.

Rollback removes the command and its test registration together. No scheduler was configured. Filesystem capacity cannot establish provider quota or backup integrity. Production thresholds, independent collection and actual on-call delivery remain open.

## 2026-12-21 — OPS-04 queue sample freshness

[Storage CI](https://github.com/nirzaf/AuditSphereJS/actions/runs/50755054931) passed 15 jobs at 91aea7a5. The following worker change adds a separate timestamp for the newest successful sample of each queue. [T041 evidence](../T041/handoff.md#2026-12-21--queue-sample-freshness) covers the metric and Redis checks. `bun --bun run verify:affected` passed 609 tests in 124 files, type checks and production builds. `bun --bun run lint`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check` passed. No UI changed. Rollback removes the timestamp and its consumer guidance together. Operations must still approve the alert limit and verify delivery.

## 2026-12-22 · OPS-04 filesystem capacity change

The pinned [OPS-04 storage growth requirement](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1212-L1216) needs comparable observations. On base `e9965340`, the [filesystem monitor](../../runbooks/storage-monitor.md) now alerts `STORAGE_CAPACITY_CHANGED` instead of comparing allocation growth across different total capacities, even when host, path and device still match. The current sample and space and inode alerts remain available. After verifying the intentional capacity change, operators can establish a new baseline; subsequent growth is evaluated under the original limits.

Five unit tests passed, including synthetic expansion and shrinkage, concurrent pressure, and growth after a deliberately refreshed baseline. The unprivileged, network-isolated Linux CLI test passed in 3.97 seconds. It checked a real 8 MiB test filesystem with a synthetic earlier 7 MiB sample for the same target, preserving the low-space and inode alerts without publishing a growth result. No volume was resized, no threshold or scheduler was changed, and no alert was sent. OPS-04 remains partial until staging collection and delivery are verified.

## 2026-12-22 · OPS-04 aggregate WAL backlog evidence

The pinned [OPS-04 requirement](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1212-L1216) calls for monitoring backup gaps. On base `81f97eb4`, the [backup monitor](../../runbooks/backup-monitor.md) now returns an exact pending-file count and oldest pending time when the existing optional WAL check succeeds. An unsuccessful or disabled check does not report a verified zero. The aggregate excludes filenames and connection details, uses the same restricted PostgreSQL function and does not change the approved age threshold or exit codes for healthy and overdue observations.

The disposable PostgreSQL 18.6 fixture passed in 31.36 seconds. The restricted observer saw absent evidence without the optional grant, then zero pending files, one active pending file, and two waiting files with the original oldest timestamp. The one-second fixture limit detected overdue work while PostgreSQL still had zero archive failures. One future-dated synthetic marker made the aggregate unavailable without suppressing the independently overdue file. Both files then archived and the verified count returned to zero. No real clock, backup, provider, scheduler, permission or pager was changed. This does not establish production WAL continuity or alert delivery.

The same restricted PostgreSQL fixture passed again in 9.38 seconds after rebasing onto `47009baf`, with no modification to the WAL monitor or test inputs. These fixture times include startup and are not production timing claims.
