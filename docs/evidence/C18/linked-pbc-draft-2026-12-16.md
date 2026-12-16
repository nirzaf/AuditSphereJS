# Link a deferred plan task to an unsent document draft (113)

Source: AuditSphere `68b736788a1b960d3b3ad8da80909b102e636d7d`,
`UiEndpoints.WorkflowTasks.cs` and
`EngagementWorkflowPlanService.CreatePbcDraftsAsync`. The supported path is
one **unsent** native draft, not an operational request sent to a client.

## Review and recovery

Start with [one deferred scheduled document step](deferred-pbc-task-plans-2026-12-16.md).
The original manager reviews the retained step, selects a current client
portal owner and a different authorized reviewer, and remains the firm
owner. Re-preview and confirm the exact reviewed description and due date.
Changes to the task revision, permissions, milestone, dates, owners or
commercial eligibility invalidate the review.

`POST /api/ui/engagements/:engagementId/task-plan/pbc-drafts` checks the
retained receipt, item, pinned revision and binding under scoped locks. A
new draft and its REQUEST origin must commit with an exact one-to-one
link, a single binding-revision advance and the corresponding activity.
A standalone draft cannot be reused. The response is the original plan
receipt with the linked step, task and draft identity. Its `replayed`
flag describes the retained plan, not a new invitation or delivery.

After a lost acknowledgement, preview the retained plan again. A matching
`LINKED` step with state `DRAFT` confirms the persistent result. The
original plan receipt lookup also returns that same draft identifier.
The old preview digest goes stale; a refreshed matching linked preview
is idempotent. No second write is needed to recover a result.

## Evidence and limits

- Real Fastify and PostgreSQL: `apps/api/tests/fee-payments-ui.integration.ts`
  covers staff scope, CSRF, stale preview, selected identities, link and
  origin integrity, exact review/replay, and no new commercial notification.
  Competing writes return one success and one stale response. A marked
  draft with no link rolls back, including the request communication.
- Set `RUN_DEFERRED_PBC_BROWSER=1 RUN_LINKED_PBC_BROWSER=1` on that fixture
  with the production UI built to run `scripts/parity/deferred-pbc.live.ts`.
  The manager chooses the client owner and independent reviewer, confirms
  one draft, and recovers the same ID after the browser loses the response.
  A separate assignee still cannot complete the task. No API is mocked.
- Migration 113 adds only the scoped native linkage and immutable activity.
  The app role can insert explicit input columns, not rewrite links,
  draft hashes, computed task revisions or activity IDs. Rehearse upgrade,
  role restrictions, and restore on isolated databases.
- The linked draft is **not** accepted evidence. No external message,
  invitation, file upload, payment or workflow clearance is performed.
  Multi-step requests, separate firm owners, delivery and accepted-upload
  provenance are outside this slice.
- Disable workflow writes before rolling back. Preserve linked rows,
  activity and draft history; pre-link builds cannot present the retained
  result and are not compatible writers.

[Parity matrix](../../parity/README.md)
