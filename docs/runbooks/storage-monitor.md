# Filesystem capacity and growth (OPS-04)

Infrastructure operations owns this check. Run it once per filesystem from a stable host agent under a non-administrative account with directory traversal access. Use an independently supervised scheduler and alert receiver. Configure an approved sampling interval, headroom, growth budget and on-call recipient for each target. This repository does not enable a production schedule or set operational limits.

```sh
bun --no-env-file scripts/check-storage.ts
```

Pass the settings through the scheduler environment. No database credentials or application secrets are needed.

| Setting | Meaning |
| --- | --- |
| `STORAGE_MONITOR_PATH` | Absolute path to an existing directory on the intended mount. Check the volume that stores the data. A container's writable layer can be a different filesystem. |
| `STORAGE_MIN_AVAILABLE_BYTES` | Minimum space available to ordinary processes, excluding reserved blocks. |
| `STORAGE_MIN_FREE_INODES` | Optional lower bound on free inodes for filesystems reporting a meaningful count. |
| `STORAGE_MAX_GROWTH_BYTES_PER_HOUR` | Largest permitted net increase in allocated bytes per hour, scaled to the actual elapsed milliseconds. |
| `STORAGE_MAX_SAMPLE_AGE_SECONDS` | Oldest acceptable previous reading. Allow for the approved interval and normal scheduler jitter. |
| `STORAGE_PREVIOUS_REPORT` | Complete single-line JSON from the previous observation of this target. Omit only for initialization. |

Use positive base-10 integers for limits. Equality is allowed. The monitor reads filesystem metadata without enumerating files or writing a history file. Byte and inode counts are exact decimal strings. The sample fingerprint binds the host name, resolved path and device number. It correlates observations and cannot authenticate them.

## Scheduling and response

1. Verify the intended mount independently. Capture stdout even on exit 1. The first reading reports `STORAGE_BASELINE_MISSING`. After checking the target and resolving any configuration errors, store its report in protected scheduler state under the target's identifier.
2. On each subsequent run, supply the last trusted report. Forward the new report with the scheduler's target and run identifiers. Expect one JSON line, exit 0 for `ok` and exit 1 for `alert`. Page on an alert, malformed output, timeout or missed run. Keep the scheduler state outside the monitored volume.
3. Save a valid same-target, same-size reading after evaluating its alerts, including capacity alerts. Never advance the growth baseline automatically for an unavailable or changed target or a change in total capacity. Verify an expected resize before setting a new baseline. Investigate unexpected timestamps, invalid limits and gaps before deliberately re-establishing a baseline. Keep alert history independently.
4. Review all issues in a report. A low-space alert can coexist with incomplete growth coverage. Confirm recovery with another valid check and receipt from the on-call receiver.

| Signal | Action |
| --- | --- |
| `STORAGE_SPACE_LOW`, `STORAGE_INODES_LOW` | Confirm the affected mount and identify space or inode consumers. Coordinate capacity expansion or approved retention work with the data owner. Preserve backups, database files, evidence, volumes and rollback releases. |
| `STORAGE_GROWTH_HIGH` | Compare `growth.deltaBytes` over `growth.elapsedMs` with recent deployments, WAL, job queues, uploads and log rotation. Investigate accelerated growth even if space remains available. |
| `STORAGE_BASELINE_MISSING`, `STORAGE_BASELINE_INVALID`, `STORAGE_BASELINE_OVERDUE` | Check scheduler state, clock, collection interval and last successful observation. Establish a new trusted pair if needed. |
| `STORAGE_TARGET_CHANGED` | Verify mount identity and host changes. A disconnected volume can expose its parent filesystem. Never accept the replacement automatically. |
| `STORAGE_CAPACITY_CHANGED` | Verify the same mount's resize or quota change and record a fresh growth baseline only after review. Space and inode checks still apply; the report does not compare growth across the change. |
| `STORAGE_TARGET_UNCONFIGURED`, `STORAGE_INVALID_LIMITS` | Correct the target or approved thresholds and rerun. |
| `STORAGE_UNAVAILABLE`, `STORAGE_INODES_UNAVAILABLE` | Investigate mount availability, directory access and filesystem telemetry. Escalate unsupported counters to infrastructure operations. |

This measures net filesystem growth between observations. It cannot attribute usage to a tenant, detect every transient spike, measure cloud storage quotas or establish backup integrity. Run the [backup check](backup-monitor.md) separately. No alert authorizes deletion or overrides an application gate.
