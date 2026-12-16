# Engagement task-plan preview: task-only, read-only

Reference: `nirzaf/AuditSphere` master `5f14f0b65e862b23139b0556d178a762ef26ddd4`,
`UiEndpoints.WorkflowTasks.cs` and `EngagementWorkflowPlanService.LoadPreviewAsync`.
The existing Angular planner can now preview published task-only templates for the
exact authorized engagement. It reads the current retained statutory cutoff and
the scoped roster (D-P30 memberships plus effective grades and work authority).
It projects due dates, dependency keys, and eligible owners without creating tasks.
The view is explicitly read-only; the digest identifies this preview, not a
.NET-equivalent execution basis.

Templates needing PBC, evidence binding, or previously instantiated workflows
are not supported by this slice and fail closed. No data is written; the
execution or PBC buttons remain disabled. This is a partial endpoint candidate,
not feature or replacement parity.

Verification: server and both Angular production builds, lint, 406 Bun tests
and 45 planner component tests passed. The authenticated NestJS HTTP suite
passed against disposable PostgreSQL 18.6: exact firm scope (including a
cross-firm refusal), CSRF, current grants, retained cutoff, dependencies,
owner eligibility, unsupported prerequisites, and no task writes.
