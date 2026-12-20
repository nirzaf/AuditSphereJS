# AC-49 local point-in-time recovery, 2026-12-20

Base b20e928c, Bun 1.5.0, PostgreSQL 18.6, disposable Docker container on macOS arm64. Run `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-release-archive-ui.integration.ts`. The existing integration shard runs this rehearsal without extra flags.

The test took a physical base backup while the archive was reviewed, checked it with pg_verifybackup, committed the archive lock and created the named restore point archive_locked at LSN 0/600DB58. A later table creation was visible on the source. After archiving the segment containing that commit, a separate data directory replayed WAL to the named point and promoted on a private Unix socket. The recovered database contained the frozen archive and read-only engagement and excluded the later table.

The two full invoice rows (50,000.00 total) and four journal lines (50,000.000000 on each side) matched the source. The release hash and archive manifest digest matched, and the export restored four files again against the recovered digest. The integration suite passed in 27.73 seconds. The measured 2,474 ms spans copying the verified base, startup, replay, queries and shutdown. It excludes base backup, WAL shipping and file restoration. Lint and verify:affected passed with 567 unit tests.

This uses synthetic data and an in-memory archive export on one host. It does not demonstrate independent backup custody, key recovery, production volume, actual RPO/RTO, application authorization after failover or safe queue resumption on a restored staging stack. Keep OPS-03 and AC-49 partial.

CI run 50578541863 on 7bbcab46 matched the source rows and excluded the later table but observed an unpromoted standby. Disabling standby reads still allowed pg_ctl to return before a connection was accepted locally. The final test keeps standby reads enabled and waits up to 60 polls for promotion before comparing rows. Two fresh local runs passed at 0/600D850 (3,206 ms) and 0/600D998 (2,329 ms), along with lint and verify:affected (567 unit tests).

## Signed-in API read-back from the recovered point

On base `561d9c57`, the existing PostgreSQL 18.6 fixture kept physical recovery on its private Unix socket and copied the promoted database to a second database on the disposable primary server for application read-back. It did not copy connection settings or privileges from the primary; the fixture reapplied the existing least-privilege role script to the copy. A fresh API process verified its `auditsphere_api` login, absence of the post-target table and the frozen archive's reviewed manifest. A new synthetic Partner session read the normal Records endpoints, with export available and build/review unavailable. The download and its checksum matched the original byte for byte, and the offline verifier restored the four files from that downloaded copy. The invoice, journal and release checks above still run.

This does not test direct client failover to the promoted server, identity recovery or old sessions, independent backup custody, external object versions, mounted volumes or staging RPO/RTO. It changes test evidence only. AC-49 and OPS-03 remain partial.
