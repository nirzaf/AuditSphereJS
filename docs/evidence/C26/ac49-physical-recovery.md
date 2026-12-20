# AC-49 local point-in-time recovery, 2026-12-20

Base b20e928c, Bun 1.5.0, PostgreSQL 18.6, disposable Docker container on macOS arm64. Run `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-release-archive-ui.integration.ts`. The existing integration shard runs this rehearsal without extra flags.

The test took a physical base backup while the archive was reviewed, checked it with pg_verifybackup, committed the archive lock and created the named restore point archive_locked at LSN 0/600DB58. A later table creation was visible on the source. After archiving the segment containing that commit, a separate data directory replayed WAL to the named point and promoted on a private Unix socket. The recovered database contained the frozen archive and read-only engagement and excluded the later table.

The two full invoice rows (50,000.00 total) and four journal lines (50,000.000000 on each side) matched the source. The release hash and archive manifest digest matched, and the export restored four files again against the recovered digest. The integration suite passed in 27.73 seconds. The measured 2,474 ms spans copying the verified base, startup, replay, queries and shutdown. It excludes base backup, WAL shipping and file restoration. Lint and verify:affected passed with 567 unit tests.

This uses synthetic data and an in-memory archive export on one host. It does not demonstrate independent backup custody, key recovery, production volume, actual RPO/RTO, application authorization after failover or safe queue resumption on a restored staging stack. Keep OPS-03 and AC-49 partial.
