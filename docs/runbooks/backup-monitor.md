# Backup gap check (OPS-04)

Database operations owns investigation. The operations owner must assign an on-call recipient and approve the backup interval before staging. Run `bun scripts/check-backup.ts` from an independent supervised scheduler for each primary. Supply the following through the scheduler's protected environment.

- `BACKUP_MONITOR_DATABASE_URL` points to the intended primary using a dedicated login with read access to pg_catalog.pg_stat_archiver. Use verified TLS outside the disposable test. Do not grant business table access or administrative privileges.
- `BACKUP_VERIFIED_AT` is the timestamp of the last successfully verified backup for this primary, in UTC ISO format with three fractional digits and Z. Refresh from the trusted backup system each run. Never use the monitor start time or the time of an attempted backup.
- `BACKUP_MAX_AGE_SECONDS` is the approved positive integer age limit. Exactly the limit is allowed.

Forward the single JSON result with the scheduler's target identifier. Page database operations on nonzero exit, invalid output or a missed check. Protect scheduler logs. Never forward credentials, backup contents or connection strings.

| Signal | Response |
| --- | --- |
| INVALID_BACKUP_INTERVAL, BACKUP_RECEIPT_UNVERIFIED | Check policy, clock, backup identity and verification receipt at the source. |
| BACKUP_OVERDUE | Investigate the last job and storage capacity. An authorized operator should retry the backup and verify its contents before refreshing the receipt. |
| WAL_MONITOR_UNCONFIGURED, WAL_MONITOR_UNAVAILABLE | Check the target, network, TLS and monitoring login. Treat unknown coverage as an incident. |
| WAL_ARCHIVE_NOT_ACTIVE_PRIMARY, WAL_ARCHIVE_UNCONFIRMED | Confirm primary selection, archiver settings and successful segment delivery. Statistics resets can erase evidence. |
| WAL_ARCHIVE_FAILED | Check destination capacity and permissions, repair the transfer path and observe PostgreSQL retry. Preserve the WAL and existing backups. |

Recheck after remediation. A later successful segment clears the current failure signal. Before closing an incident, independently reconcile segment continuity and verify a restore across the affected interval. A healthy sample cannot prove continuity, detect every stalled transfer or establish off-host custody. Monitor the backup provider's own delivery lag and failed jobs separately.

The repository does not configure a live scheduler or paging service. Staging acceptance requires an observed notification, acknowledgement, remedy and recovery receipt from the assigned operator.
