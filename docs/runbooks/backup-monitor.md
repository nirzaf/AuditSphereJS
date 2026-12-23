# Backup gap check (OPS-04)

Database operations owns investigation. The operations owner must assign an on-call recipient and approve the backup interval before staging. Run `bun scripts/check-backup.ts` from an independent supervised scheduler for each primary. Supply the following through the scheduler's protected environment.

- `BACKUP_MONITOR_DATABASE_URL` points to the intended primary using a dedicated login with read access to pg_catalog.pg_stat_archiver. Use verified TLS outside the disposable test. Do not grant business table access or administrative privileges.
- `BACKUP_VERIFIED_AT` is the timestamp of the last successfully verified backup for this primary, in UTC ISO format with three fractional digits and Z. Refresh from the trusted backup system each run. Never use the monitor start time or the time of an attempted backup.
- To check cluster identity, set both `BACKUP_EXPECTED_SYSTEM_ID` and `BACKUP_RECEIPT_SYSTEM_ID` as exact positive decimal strings. Pin the first in the scheduler from the approved cluster inventory. Supply the second from the same verified physical backup manifest as the timestamp. Preserve the original digits of `System-Identifier` without conversion through a floating-point number. Never populate the receipt from a live query.
- `BACKUP_MAX_AGE_SECONDS` is the approved positive integer age limit. Exactly the limit is allowed. Supply both age and pending limits as decimal digits starting with 1–9, up to 9007199254740991. Whitespace, signs, exponents and hexadecimal notation trigger an alert.
- `BACKUP_WAL_MAX_PENDING_SECONDS` is optional. Set it to the separately approved positive integer maximum wait for a completed WAL file to archive. There is no default; omitting it keeps the archive statistics checks but does not check the pending queue. When enabled, give the dedicated login permission to execute only [`pg_catalog.pg_ls_archive_statusdir()`](https://www.postgresql.org/docs/18/functions-admin.html), not broader monitoring or file access. The result never includes filenames.

When either identifier is configured, the monitor requires both and compares
them with `pg_catalog.pg_control_system().system_identifier` on the connected
server. The login needs permission to execute that function. The monitor
reports `systemIdentity` as `verified` for a three-way match, `unchecked`
when both settings are absent, and `unverified` otherwise. A match alone
does not prove receipt freshness, backup integrity, the correct timeline
or independent custody. Physical copies can share the cluster identifier.
Check primary routing and the target independently.

Forward the single JSON result with the scheduler's target identifier. Page database operations on nonzero exit, invalid output or a missed check. Protect scheduler logs. Never forward credentials, backup contents or connection strings.

Use `walBacklog.pendingFiles` (an exact decimal string) and `walBacklog.oldestPendingAt` (UTC) to gauge current `.ready` backlog. A successful idle read reports `"0"` and a null date. `walBacklog: null` means the backlog was not checked or could not be verified; distinguish those cases using the settings and issue codes. A missing or future timestamp never becomes a confirmed empty queue. A known overdue file is still reported if another timestamp is unusable. These are observations, not proof of completed backup, WAL continuity or permission to retry.

| Signal | Response |
| --- | --- |
| INVALID_BACKUP_INTERVAL, BACKUP_RECEIPT_UNVERIFIED | Check policy, clock, backup identity and verification receipt at the source. |
| INVALID_BACKUP_SYSTEM_ID | Check both protected settings for missing, rounded or malformed identifiers. |
| BACKUP_RECEIPT_SYSTEM_MISMATCH | Check the backup source and receipt mapping. Preserve the evidence and obtain a verified backup for the intended cluster. |
| BACKUP_TARGET_SYSTEM_MISMATCH | Check scheduler routing against the approved cluster inventory before changing any pinned value. |
| BACKUP_SYSTEM_UNAVAILABLE | Verify the observer can read the cluster identifier. Escalate missing access to database operations. |
| WAL_ARCHIVE_UNCONFIGURED | The active primary has neither a nonblank archive command nor a nonblank archive library configured. Spaces, tabs and line breaks alone do not count as a destination. Check the approved archive destination and reconcile outstanding WAL, even when old statistics show success. |
| BACKUP_OVERDUE | Investigate the last job and storage capacity. An authorized operator should retry the backup and verify its contents before refreshing the receipt. |
| WAL_MONITOR_UNCONFIGURED, WAL_MONITOR_UNAVAILABLE | Check the target, network, TLS and monitoring login. Treat unknown coverage as an incident. |
| WAL_ARCHIVE_NOT_ACTIVE_PRIMARY, WAL_ARCHIVE_UNCONFIRMED | Confirm primary selection, archiver settings and successful segment delivery. Statistics resets can erase evidence. |
| WAL_ARCHIVE_NOOP | Treat the archive chain as potentially broken. Preserve all available WAL and backups. Restore the approved archive command, reconcile every affected segment against independent copies, and verify a restore. If continuity cannot be established, escalate the recovery gap and arrange a new verified base backup. |
| WAL_ARCHIVE_FAILED | Check destination capacity and permissions, repair the transfer path and observe PostgreSQL retry. Preserve the WAL and existing backups. |
| INVALID_WAL_PENDING_INTERVAL, WAL_BACKLOG_UNAVAILABLE | Check the configured wait limit and the dedicated login's permission to read archive status. Treat unavailable pending coverage as unresolved. |
| WAL_ARCHIVE_PENDING_OVERDUE | A completed WAL file has remained `.ready` longer than the approved limit, even if PostgreSQL has not counted a failure. Check whether the archive command is still running or waiting and inspect the destination before retrying. |

Recheck after remediation. A later successful segment clears the current failure signal. A quiet primary without pending files does not raise a pending alert simply because its last successful archive is old. Before closing an incident, independently reconcile segment continuity and verify a restore across the affected interval. A healthy sample cannot prove continuity, catch lag still inside an open WAL segment, or establish off-host custody. Monitor the backup provider's own delivery lag and failed jobs separately.

The repository does not configure a live scheduler or paging service. Staging acceptance requires an observed notification, acknowledgement, remedy and recovery receipt from the assigned operator.

## Local verification

On base `bffaa55c`, [`backup-monitor.integration.ts`](../../tests/backup-monitor.integration.ts) runs this CLI against disposable PostgreSQL 18.6. The fixture pauses a real archive command, leaves a completed WAL file pending and confirms PostgreSQL's failure counter is still zero. Archive statistics alone stay healthy; the configured one-second fixture limit reports the delay while an unexceeded limit does not. The same restricted login reports unavailable evidence before it receives the fixture-only function grant. An older success on a quiet primary does not trigger a pending alert, and allowing the command to finish clears it. No settings, running scheduler, real notification, or production target were changed. The one-second limit is a test input, not an operating target. OPS-04 remains partial.

## Successful commands that discard WAL

[PostgreSQL 18 archive settings](https://www.postgresql.org/docs/18/runtime-config-wal.html#GUC-ARCHIVE-COMMAND)
warn that a command returning success without archiving breaks recovery.
With no archive library, the monitor flags standalone `true`, `/bin/true`,
`/usr/bin/true`, `:`, `exit 0` and `REM` commands, allowing surrounding
whitespace and one trailing semicolon. PostgreSQL checks the setting locally.
The report excludes the command. This check cannot evaluate arbitrary
shell scripts, wrappers, library behavior or destination integrity.

The disposable PostgreSQL 18.6 integration forced a segment switch with
`/bin/true`. PostgreSQL marked the segment done, the queue was empty and
the archive file was absent. The original monitor exited successfully.
The updated monitor exited 1 with `WAL_ARCHIVE_NOOP`. After genuine copying
resumed, the next segment reached the destination and the current alert
cleared. The earlier segment was still absent. Keep the incident open until
the recovery window has been independently verified.

## Rehearse recovery locally

With Docker and workspace dependencies available, run
`bun --bun run verify:task -- T162`. It creates disposable fixtures for
backup alerts, pending import recovery and archive recovery. The archive
must fail to start at the requested point without archived WAL. With the
WAL restored, check the reported timings and the final restricted API
read-back. See [the drill evidence](../evidence/T162/handoff.md).

Never use a local drill timestamp for `BACKUP_VERIFIED_AT`. An actual
receipt must belong to the monitored primary and its verified backup.
