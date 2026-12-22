# AC-49 · Resume local imports after a logical restore

On base `4a4d65e1`, [`tests/outbox.integration.ts`](../../../tests/outbox.integration.ts) took a logical dump of disposable PostgreSQL 18.6 with one committed trial-balance import and another pending local import. It restored the dump to a separate database, reapplied the ordinary local database roles, then started [the recovery fixture](../../../tests/integration/restored-local-import.ts) in a separate process as `auditsphere_worker`. Redis started with an empty queue in an isolated logical database, not a copy of the primary queue.

The normal PostgreSQL relay republished only the pending job. The actual worker read only the synthetic pending file and committed `75.123456` and `-75.123456` once. Redelivery of both jobs left both persisted results, row identities and original completion records unchanged. The recovered import remained recorded as completed after a second relay scan returned no work. The primary's pending operation stayed queued with no Redis job and no rows. The completed primary rows were unchanged and matched the restored rows by exact ID and value.

Run `bun scripts/run-bun-tests.ts --integration tests/outbox.integration.ts`. This is local logical restore and local-worker evidence. It does not establish point-in-time recovery for this queue, provider re-entry, an operational staging RPO/RTO, or live data custody. [Physical recovery](ac49-physical-recovery.md) is separate evidence. Keep AC-49 and OPS-03 partial.

## 2026-12-22 · Keep uncertain outcomes out of a restored queue

The pinned [OPS-03 requirement](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/docs/requirements/auditsphere-requirements-specification-complete-practice-management-current.md#L1204-L1210) calls for safe resumption and reconciliation of queued work. On base `eb6c0765`, the disposable PostgreSQL 18.6 and Redis 8.10 restore fixture also included one synthetic external operation already marked `UNKNOWN` and a separate external attempt still recorded as `RUNNING` at the backup. The restored worker used a test clock eleven minutes after that attempt started, beyond the existing ten-minute stale-operation window. The original uncertain record stayed unchanged. The inherited attempt became `UNKNOWN` with `OPERATION_LEASE_EXPIRED`, and its scope, correlation and attempt count remained intact.

Only the pending local import was dispatched. No external Redis job was created and neither external outbox row was claimed, completed or republished. Both operations appeared in the restored unknown-operation read and uncertainty gauge; the original database kept the original `UNKNOWN` and `RUNNING` states and matching outbox evidence. The focused integration passed in 38.86 seconds. These were seeded database records and a separate restricted worker process, not evidence of an external effect, provider reconciliation or permission to retry. Staging recovery and operational acceptance remain open.

## 2026-12-22 · Recover into separate clean service instances

On base `8c2a8870`, the same local rehearsal restored the dump into a new PostgreSQL 18.6 cluster rather than another database in the primary cluster. The fixture checked that the database system identifiers differed and that no application roles existed on the target before restore. It streamed the synthetic dump locally, restored it without source ownership or ACLs, then provisioned the ordinary local roles. The recovery process verified its login as `auditsphere_worker` on the target. It used a separately started Redis 8.10 instance verified empty, not another namespace on the original server.

The restricted worker dispatched the pending import once and verified its exact values, retained the completed source import unchanged and kept both uncertain external operations out of dispatch. The primary database and queue remained unchanged. Dump transfer and restore took 5.585 seconds; the full suite passed in 25.78 seconds. Both services still ran on one local Docker host. This does not certify independent backup custody, host-loss recovery, staging RPO/RTO, production-sized data, or provider reconciliation.

Reverified after `d9ed7823` added the pending-release monitoring migration and changed local role provisioning. The complete fresh-cluster integration passed again in 25.55 seconds, including 5.338 seconds to transfer and restore the dump.

## 2026-12-22 · Restore the pending import's object with the database

On base `1a54ba6821462e4fe7fce925cdc38fdaba628d32`, the existing AC-49
rehearsal additionally backed up the pending import's 96-byte synthetic CSV
from a real disposable RustFS instance. Its bytes matched the digest in the
database. A separate clean RustFS store started without buckets, then accepted
the same object under the retained reference in its newly created bucket.
The later source object did not appear in the new store. The original object
store was stopped and the local transfer file removed before the restricted
worker ran.

The worker used the ordinary local storage byte reader with the document
reference from recovered PostgreSQL and Redis dispatch. It read that object
once, committed exactly `75.123456` and `-75.123456`, and did not read it again
on either replay. The existing completed import and uncertain external
operations remained unchanged except for the expected classification of the
restored stale external attempt; no provider jobs were sent. The restored
store still contained the same exact bytes after replay. The scoped
integration passed in 30.93 seconds, including 4.922 seconds for database dump
transfer and restore, excluding object preparation from that narrower time.

This still uses one local host and a selected fixture object. It is not an
atomic snapshot procedure, independent backup custody, staging RPO/RTO, or a
Microsoft 365 provider acceptance run.
