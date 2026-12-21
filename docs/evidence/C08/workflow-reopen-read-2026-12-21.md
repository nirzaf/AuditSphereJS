# Workflow task reads respect the required reopening order

The pinned [.NET operational queue](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/WorkflowTaskQueueQuery.cs#L338-L384) does not allow a user to reopen completed work while a completed successor requires it. Its generic [task detail](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/EngagementWorkflowTaskService.cs#L178-L199) does not perform that check. The existing JS write command already refuses the request; this change corrects the read, not the command.

The ordinary signed-in fixture on `a11df6a1` observed `canReopen: true` in the exact task read after the dependent completed. The corrected exact and list reads both advise reopening the downstream task first. The predecessor becomes eligible when the downstream task reopens. Cancelling and then reopening an ordinary task is still supported.

Reopening eligibility comes from the same bounded, scoped dependency snapshot. The original completion is not discarded when later evidence changes. Completed work on a completed or closed engagement and a binding whose revision cannot advance remain outside the advisory action, as in the existing write. The read does not lock or promise a later update.

The synthetic PostgreSQL regression checks the list and exact route against the existing signed-in lifecycle and ordinary commands. Chromium opens the real native task pages at 390 CSS pixels and observes the server's matching eligibility flags without a write. This does not add a reopen button to the native detail page or establish a new workflow acceptance score. No provider operations or deployment.
