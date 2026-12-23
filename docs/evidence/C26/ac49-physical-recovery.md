# AC-49 local point-in-time recovery, 2026-12-20

Base b20e928c, Bun 1.5.0, PostgreSQL 18.6, disposable Docker container on macOS arm64. Run `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-release-archive-ui.integration.ts`. The existing integration shard runs this rehearsal without extra flags.

The test took a physical base backup while the archive was reviewed, checked it with pg_verifybackup, committed the archive lock and created the named restore point archive_locked at LSN 0/600DB58. A later table creation was visible on the source. After archiving the segment containing that commit, a separate data directory replayed WAL to the named point and promoted on a private Unix socket. The recovered database contained the frozen archive and read-only engagement and excluded the later table.

The two full invoice rows (50,000.00 total) and four journal lines (50,000.000000 on each side) matched the source. The release hash and archive manifest digest matched, and the export restored four files again against the recovered digest. The integration suite passed in 27.73 seconds. The measured 2,474 ms spans copying the verified base, startup, replay, queries and shutdown. It excludes base backup, WAL shipping and file restoration. Lint and verify:affected passed with 567 unit tests.

This uses synthetic data and an in-memory archive export on one host. It does not demonstrate independent backup custody, key recovery, production volume, actual RPO/RTO, application authorization after failover or safe queue resumption on a restored staging stack. Keep OPS-03 and AC-49 partial.

CI run 50578541863 on 7bbcab46 matched the source rows and excluded the later table but observed an unpromoted standby. Disabling standby reads still allowed pg_ctl to return before a connection was accepted locally. The final test keeps standby reads enabled and waits up to 60 polls for promotion before comparing rows. Two fresh local runs passed at 0/600D850 (3,206 ms) and 0/600D998 (2,329 ms), along with lint and verify:affected (567 unit tests).

## Signed-in API read-back from the recovered point

On base `561d9c57`, the existing PostgreSQL 18.6 fixture kept physical recovery on its private Unix socket and copied the promoted database to a second database on the disposable primary server for application read-back. It did not copy connection settings or privileges from the primary; the fixture reapplied the existing least-privilege role script to the copy. A fresh API process verified its `auditsphere_api` login, absence of the post-target table and the frozen archive's reviewed manifest. A new synthetic Partner session read the normal Records endpoints, with export available and build/review unavailable. The download and its checksum matched the original byte for byte, and the offline verifier restored the four files from that downloaded copy. The invoice, journal and release checks above still run.

This does not test direct client failover to the promoted server, identity recovery or old sessions, independent backup custody, external object versions, mounted volumes or staging RPO/RTO. It changes test evidence only. AC-49 and OPS-03 remain partial.

## 2026-12-22 · Read the promoted WAL recovery directly

The [pinned OPS-03 requirement](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1206-L1210) requires authorized application read-back after recovery, not SQL row comparison alone.

On `4a5ba2e09c890f7d9e02fc50288c22751c2b0e05`, the same disposable PostgreSQL 18.6 rehearsal stopped copying recovered rows back into the primary server. The promoted data directory served the restored archive on its own host-loopback endpoint. The fresh API verified its restricted `auditsphere_api` login, the recovered server's port, that recovery had finished, and that the table created after the restore point was absent. The primary still had that table after the API read. No source session, permanent credential or production endpoint was reused.

A new synthetic Partner session requested the normal Records detail and export. The API returned the frozen archive and allowed download; its access flags kept build and review unavailable. Its export matched the pre-recovery bytes, retained manifest and all four restored files. The recovered database also matched the original two invoice rows (50,000.00 total) and four journal lines (50,000.000000 on each side). Existing append-only checks and the primary's separate backup-failure alert rehearsal still ran.

The scoped integration passed in 56.78 seconds. The measured 3.743 seconds at local restore point `0/6DC43C0` spans data-directory copy, startup, promotion and SQL comparison only. It excludes the base backup, WAL shipping, role provision and API verification. The original and recovered PostgreSQL processes were in one disposable container on one host. This is direct local API read-back evidence, not staging failover, independent backup custody, host-loss recovery, live identity, signing-provider acceptance or a production RPO/RTO claim. Keep OPS-03 and AC-49 partial.

## 2026-12-22 — Loopback isolation for both database ports

Runs 51033595224 and 51034928950 failed in integration shard 2 at Docker
startup with a TCP address already in use, before PostgreSQL recovery.
On base `d918b882`, the archive fixture now requests independent dynamic
IPv4 loopback mappings for both servers. The database ports remain 5432
and 5433. The promoted server identity and distinct mapped port assertions
remain mandatory.

Local Docker showed separate loopback ports 32795 and 32796 during
`bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-release-archive-ui.integration.ts`.
The suite passed in 56.55 s on Bun 1.5.0 and disposable PostgreSQL 18.6.
The restricted API read the promoted archive and matched the export,
two invoices, and four journal lines with debits and credits of 50000.000000.
Lint, verify:affected (637 tests), contracts, traceability and workflow checks
passed locally. Hosted Linux verification is separate. No production changes.

## 2026-12-22 — Fresh container and missing WAL

On base `6a01383d`, `bun --bun run verify:task -- T162` ran the physical
restore on Bun 1.5.0 with two disposable PostgreSQL 18.6 containers on
macOS arm64. The destination had a separate loopback port, no shared
primary data mount and no pre-initialized cluster. It received a copy of
the reviewed base backup and ran `pg_verifybackup` again.

Before WAL transfer, startup from a copy of that backup failed specifically
because recovery ended before reaching the configured target. An unrelated
startup error would fail the test. The drill retained the failed directory
separately, copied the archived WAL and started from another clean copy
of the verified base. Recovery reached `archive_locked` at `0/6022798`.
The destination contained the freeze and excluded the subsequent table
creation. The primary still contained that table after API read-back.

The two snapshots agreed on the archive, manifest, release, signature
approval, approving Partner, approval time and opinion. PostgreSQL recomputed
both report hashes from the stored bytes and checked the approval against
the original report. The two invoices totalled 50000.00. Four journal lines
balanced at 50000.000000 per side. The restricted API exported the exact
original bytes, and the manifest and all four restored files matched.

| Local interval | Observed |
| --- | ---: |
| Prepare destination directory, copy and verify base | 408 ms |
| WAL transfer through promotion and SQL comparison | 3,548 ms |
| WAL transfer through restricted API read-back and file verification | 5,039 ms |

The last two intervals overlap. These exclude container provisioning, backup
creation, waiting for archiving and the deliberate missing-WAL test. This
proves the observed transaction boundary for the synthetic fixture. Both
containers used one Docker host. Host loss, independent custody, real signing
and identity recovery, and staging RPO/RTO remain unverified.

## Missing WAL and server exit

At `fc9e4ef`, [CI attempt 1](https://github.com/nirzaf/AuditSphereJS/actions/runs/51094434924/attempts/1)
failed in the missing-WAL shell block with exit 1 and no diagnostics. The
same commit passed on retry and the isolated local baseline passed in
45.96 s. The evidence does not establish which process condition caused
the original failure.

The negative rehearsal now runs PostgreSQL 18.6 in the foreground on the
disposable restore target. It requires exit 1, the fatal diagnostic for an
unreached recovery target, no readiness message and no remaining postmaster
PID file. A timeout or unrelated startup failure fails the test. Unexpected
outcomes include the exit status and the last 20 lines of the local recovery
log. The successful restore still starts from another copy of the verified
base with archived WAL.

The focused release integration passed in 66.42 s on Bun 1.5.0. PostgreSQL
reached `archive_locked` at `0/6DC70B0` and excluded the subsequent table.
Two invoices totalled 50000.00. Four journal lines balanced at 50000.000000
on each side. Restricted API export and file verification passed. These
whole-suite durations do not measure staging RTO. Reverting the test restores
the earlier startup check and loses terminal process evidence.

## Corrupt base and cluster identity

On base 127beb1 the physical rehearsal now compares the source system
identifier, the transferred manifest identifier and the promoted cluster
identifier as decimal strings. The identifiers stay out of the test report.
A separate copy inside the disposable target receives a one-byte change to
postgresql.conf without changing its size. The drill requires pg_verifybackup
exit 1 and a checksum mismatch naming that file. It rechecks the intact base
before the missing-WAL and successful recovery cases.

Run `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-release-archive-ui.integration.ts`
after building the server. The local PostgreSQL 18.6 integration passed
in 18.97 seconds. Recovery reached archive_locked at 0/6021638, excluded
the later table and matched two invoices totalling 50000.00 and four journal
lines with 50000.000000 on each side. The restricted API read the archive
and export from the promoted server and restored file comparisons passed.
Base transfer and verification took 394 ms. WAL transfer through SQL took
875 ms and through restricted read-back took 2197 ms, overlapping intervals.

Both containers used one host. The timing excludes backup creation, host
provisioning and deliberate failure tests. Independent backup custody,
staging recovery time and tolerable loss still require operator evidence.
The separate logical migration rehearsal cannot establish these targets.

## Missing middle WAL segment

The PostgreSQL 18.6 drill creates two completed segments after the base
backup and places the named recovery target in a third. In a separate
archive copy it withholds only the middle segment. The clean target must
restore the earlier segment, request the missing file and stop with exit 1
before reaching the named point. The later file must be present and must
not be replayed. The drill rejects a ready server, a surviving postmaster
or an unrelated fatal error. The original empty-archive test remains.

The first local run on base d3c27d2 refused both incomplete archives.
With the complete archive, recovery reached 0/8000090 and excluded the
post-target table. Two invoices totalled 50000.00 and four journal lines
balanced at 50000.000000 per side. The restricted API read and downloaded
the archive and the restored file comparisons passed. Base verification
including transfer took 386 ms. WAL transfer through SQL took 3411 ms and
through restricted read-back took 4737 ms. Those intervals overlap and
exclude the deliberate failure drills.

Run `bun --bun run verify:task -- T162` with disposable Docker resources.
These same-host measurements do not establish staging RPO, RTO or custody.
