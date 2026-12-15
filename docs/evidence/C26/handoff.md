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
