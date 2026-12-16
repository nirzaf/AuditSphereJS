# Native nonbillable practice time

Reference: AuditSphere `bf9f44137377c850af4f750dc42fd75f71a67755`,
`PracticeTimeService.cs` (draft, submit, return and independent approval).
The later source revision `68b736788a1b960d3b3ad8da80909b102e636d7d`
changes tests and release machinery, not the practice-time implementation.

## Storage boundary

Migration 108 keeps immutable drafts and their append-only event streams separate
from priced `PracticeTimeEntry` records. A draft never becomes billable here,
even after an independent approval. Existing pricing, unbilled-time and invoice
projections do not read this stream. There is no import or synthetic backfill.

Each origin pins its exact firm, client, engagement, task, native binding and
assignment, phase, risk and mapping snapshots. The database rejects mismatched
lineage, missing origins, held or closed tasks and overlaps by firm, owner and
work date. Intervals are half open. A return requires a reason; resubmission
advances the round without replacing history. The owner cannot approve or return
their own work. Role and session authorization remain service responsibilities.

The PostgreSQL workflow-task integration fixture exercises adjacent and competing
intervals, inconsistent scope, missing origin rollback, review races, event order,
self-review and mutation refusal. The migration rehearsal checks local role
permissions and restores a disposable dump. This is not a live migration.
Retain the additive tables and the existing parent constraints on application
rollback; do not delete approved history or convert it into priced entries.

## Staff workspace and review

With the workflow experience enabled, the native mode of `/app/practice/time`
uses these nine operations:

- `POST /api/ui/practice/time/tasks` creates an unpriced, self-assigned task
  on an explicitly selected authorized engagement. Its phase is unassigned,
  with no reporting period, mapping or FSLI. This is not a workflow command:
  a retained standalone marker, not a fabricated workflow binding, proves
  provenance. Migration 109 preserves all existing bound records, ensures
  exactly one task source per new draft and prevents attaching a workflow
  binding to a standalone time task. Retain both additive migrations on
  rollback and disable this mode before switching to a reader unaware of
  standalone records.

- `GET /api/ui/practice/time` returns only scoped open native engagement tasks,
  the actor's own records, and independently reviewable submissions. Approval
  and personal history use separate exclusive cursors. The history cursor
  keeps the database timestamp at six decimal places instead of rounding to a
  JavaScript millisecond. The response is not cached. Denial of current grants
  or a changed authorization snapshot discards the projection.
- `POST /api/ui/practice/time/entries` saves an unpriced draft. The scope,
  assignment and native task facts come from the locked database, not the form.
  Owners need a live work grant and own assignment; management also needs a
  matching resolution grant to book against tasks assigned to others.
- `POST /api/ui/practice/time/entries/{id}/submit`, `/return` and `/approve`
  append to the corresponding record. A repeated submission or approval in
  the same current state is a no-op. A return or approval cannot be authored
  by the record owner. Session validity and scoped authority are rechecked.

- `POST /api/ui/practice/time/entries/{id}/changes` edits a draft or returned
  entry, or corrects an independently approved entry by creating a new draft.
  Changes require an exact source revision, attributable reason and request
  identity. An authorized retry with identical input returns the original
  result even after supersession; key reuse, stale revisions or an earlier
  session generation are refused. A correction never overwrites an approval.
- `GET /api/ui/practice/time/entries/{id}/changes` reads up to 20 authorized
  receipts, newest first. The exclusive cursor must belong to the entry.
  `GET /api/ui/practice/time/entries/{id}/changes/requests/{requestId}` recovers
  an exact change by the issuing actor in the same generation. A manager can
  inspect permitted history but cannot recover another user's private request.
  The API rechecks scope after reading and projects only reviewed fields;
  stored snapshots are not returned wholesale.

### Migration 110 and recovery

The authoritative interval now lives in `NativePracticeTimeCurrent`, initially
derived from the immutable entry and its most recent event. An edit replaces
only current fields, while correction releases the superseded interval and
books the new draft atomically. The entry owner and original task, role,
assignment and classification remain unchanged. A failed replacement restores
the old interval. Each change retains three snapshots of at most 64,000 bytes
each. Only successfully inserted receipts and lifecycle events may change
the projection. The runtime role cannot write the projection or override
receipt snapshots.

Ship migrations, role provisioning and this reader together. Do not mix old
readers with new writers: old clients consult the original entries and would
miss later corrections. If rollback is required, disable native practice time,
retain all entries, events, receipts and active intervals, and restore a
compatible reader before re-enabling. A reverse data conversion or live
deployment is not established by a local restore.

This intentionally limited mode advertises `nativeNonbillableOnly`,
`nativeEngagementTasks` and `nativeTimeChanges`. It does not expose period or
FSLI choices, named budget phases, pricing, client-visible notes or invoice changes.
The workspace rejects oversized scopes rather than truncating them silently.
Legacy daily priced records and draft records are not interchangeable.
The UTC work date and whole minutes are kept separately. Input text is bounded
to the Angular decoder's 20,000 UTF-16 units and valid PostgreSQL text,
rather than accepting a row that makes the next history read fail.

`apps/api/tests/workflow-tasks-ui.integration.ts` exercises a real Fastify
listener and PostgreSQL, including both cursors, authorization loss, wrong
scope, missing CSRF, closed/held tasks, nonbillability, owner exclusion and
resubmission. Regression cases cover scoped changes, replay, correction,
unchanged history after a rejected write and old-interval reuse. Enable `RUN_NATIVE_TIME_BROWSER=1` with the production Angular
build and the project's Playwright runner to drive two separate staff and
manager sessions against that listener. No live identities are required.

[MIT License](../../../LICENSE)
