# 2026-12-21 · CI dependency audit

Starting SHA `216e524f9c33331804c8a06f0f2bf0fc0aeba6c9`. The
[security review](security-remediation.md#2026-12-21-transitive-advisories)
records the failing run, sources, overrides, compatibility exceptions and rollback.
No change to production configuration, migrations, contracts or the skill lock.

The existing task runner had no T005 recipe. It now runs install policy and
the same moderate audit as CI. The policy checks each workspace's runtime,
development and optional pins and rejects latest, ranges, prereleases and
external workspace placeholders. These automated checks do not replace a
human library review or prove absence of future advisories.

Bun 1.5.0, macOS ARM64. A fresh snapshot with the updated manifests, lock and
verification scripts passed `bun install --frozen-lockfile --ignore-scripts --no-cache`
(966 packages), `bun --bun run verify:task -- T005` (991 audited packages)
and three API shell tests. Prisma generation first needed `setup:local` in
the isolated snapshot. The first main workspace API startup and Angular
worker runs timed out during local disk contention. The following passed
without changing timeouts or gates.

- `bun --bun run lint`, `bun --bun run verify:affected` (622 tests, both Angular builds), `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.ts` and `bun scripts/parity/traceability.ts --check`.
- `bun --bun run test:ui --include=apps/ui/src/app/features/audit/records.spec.ts --include=apps/ui/src/app/features/audit/archive-record.spec.ts` (69 passed) and `bun --bun run test:web:module-workspace` (24 passed).
- `bun scripts/parity/rehearse-upgrade.ts` (108 → 329, replay and two restores) and the automated Chromium [secondary copy checks](../C17/archive-copy-readback-2026-12-21.md) (31.81 s). Live acceptance remains separate.
