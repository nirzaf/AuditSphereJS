# Deferred client document tasks (112)

Reference: AuditSphere `68b736788a1b960d3b3ad8da80909b102e636d7d`,
`EngagementWorkflowPlanService` (explicit deferral, retained task and step)
and `WorkflowTaskQueueQuery` (a pending document request is a separate
prerequisite). This extends existing task-plan operations rather than
adding a second route or claiming the full inbox.

## Supported path

1. On an active, paid engagement with an existing activation, current
   staffing and a milestone, select a reviewed, published template with
   one required document step. The step must have a due-date offset,
   scope matching the exact service route, no condition, no references to
   older requests, and no additional rules or dependency edges.
2. Explicitly defer drafting, select an eligible assignee, preview and
   confirm. The actor must have management, read and work authority as
   well as the current seat required to draft a request.
3. Recover the saved plan by its original key. Follow the exact task
   link. A deferred task contributes an unmet requirement even when no
   materiality rule exists. It cannot be completed through a command or
   a direct status update. Personal lists, the native queue, and progress
   count the pending requirement without treating a deadline as delivery.

A plan execution creates only an operational task, binding, activity,
receipt and scoped receipt item. It does **not** create a request, contact
a client, record acceptance or alter the engagement phase. A supplied
owner choice is revalidated against live membership and reviewer
authority, and bound to the execution digest. It is not a future grant.
Existing non-PBC execution digests retain their prior representation.

## Verification and rollback

- `apps/api/tests/fee-payments-ui.integration.ts`: genuine commercial
  activation, independent publication, reviewed deferral, changed-input
  rejection, idempotency, exact task and list reads, and completion
  refusal. The opt-in `RUN_DEFERRED_PBC_BROWSER=1` path drives the built
  Angular application in Chromium with separate fixture sessions. It
  follows the resulting task link and submits the blocked completion
  through authenticated HTTP, not an unimplemented UI control.
- `engagement-task-plan.spec.ts` and `exact-workflow-task.spec.ts`:
  explicit selection and reviewed confirmation, no draft/delivery controls,
  and explanation of outstanding client evidence.
- Rehearse migration 112 and the role/restore checks on disposable data.
  Do not remove the completion fence or drop populated receipts. For
  rollback stop workflow writes and retain a compatible reader. Older
  builds cannot explain the new blocked state.

[Parity evidence and scope](../../parity/README.md)
