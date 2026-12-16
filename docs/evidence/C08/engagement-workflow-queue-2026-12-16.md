# Native staff work queue

Reference: AuditSphere `bf9f44137377c850af4f750dc42fd75f71a67755`,
`WorkflowTaskQueueQuery.cs` (`3763079090be0fd40f7b2c5fc8cffaf383d8c45c`).
This is partial coverage of **one** HTTP operation, not a release decision.

- `GET /api/ui/work/tasks` reads authorized native task bindings in one repeatable-read snapshot.
  Managers and assigned staff retain different capabilities. The read checks the exact active
  staff identity and work grants before selecting candidates, checks the same grant set again
  after projection, then checks the session. The existing workflow feature flag still applies.
- Team, personal, overdue, due today, upcoming, completed, cancelled and on-hold views use
  stable UTC due-date/task-ID paging with undated work last. The cursor context binds the
  actor, role and grants, date, view and filters. Task holds are not engagement-wide holds.
- Manual and receipt-linked native plans share the progress reader's complete dependency,
  origin and current contextual materiality checks. Unbound time entries are not queue tasks.
  Over-limit, mixed retained and unverifiable populations refuse the page, not a partial total.
  Limits: 1,000 relevant grants, 32 task engagements, 2,000 bindings and existing graph limits.
- The optional operational list is read-only and links to exact engagement tasks. Legacy Work,
  reviews and template capabilities stay disabled. Client-waiting, changes-required and
  under-review views are not supported. No invented PBC status, review states or aggregate
  counts: `summary` remains null. No data migration or live rollout is implied.

## Local verification

- The real PostgreSQL 18.6/Nest HTTP fixtures cover scoped visibility before pagination,
  revoked, future and changed grants, withheld legacy hints, day/task cursors, held rows,
  current approval, then stale contextual evidence invalidating a completed predecessor.
  The progress regression exercises the same graph reader. Only container startup was
  substituted locally; identities, authorizations, database and HTTP are real test fixtures.
- A production Angular build ran in Chromium against that loopback API. One staff account
  navigated My work → operational tasks → team → holds → their exact task. A different
  client-scoped account opened the held task list at 375px without seeing the first
  client's work. This proves the target flow, not screenshot parity against the original.
- Run the ordinary workflow-tasks integration with `RUN_NATIVE_QUEUE_BROWSER=1` after
  building the UI and installing the pinned browser. The fixture only accepts a loopback
  origin and scoped synthetic sessions. No external browser requests are needed.
- 116 focused Angular tests and 427 Bun tests passed, as did lint and production
  server, web and UI builds. No schema change; reverting only removes the added reads
  and navigation. Existing receipts and authority records are not modified.

[MIT License](../../../LICENSE)
