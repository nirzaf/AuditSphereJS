# Published templates for an engagement, 2026-12-16

Compared [.NET EngagementWorkflowPlanService.TemplatesAsync](https://github.com/nirzaf/AuditSphere/blob/5f14f0b65e862b23139b0556d178a762ef26ddd4/src/AuditSphereOps.Application/Practice/EngagementWorkflowPlanService.cs) and its WorkflowTasks UI route at source `5f14f0b65e862b23139b0556d178a762ef26ddd4` with target `6364475f5dd41b0ab2c934ed7764b627538e9d67`.

The existing Angular plan picker can now request `GET /api/ui/engagements/{engagementId}/task-plan/templates`. Only published revisions from active templates in the current firm and the exact engagement service route are returned, ordered by name then template ID and capped at 100 in PostgreSQL. A historical engagement with no retained route does not infer one. The lookup needs current internal engagement read authority and a fresh staff session; it does not confer firm-wide template administration. It records no writes and never previews, creates, or executes a plan.

The PostgreSQL HTTP suite exercises the flag, wrong and unknown engagement IDs, draft/current/superseded/archived publication states, exact service matching and the public catalog projection. Direct scoped authority assertions cover client and engagement grants, foreign firms, sibling engagements, and revocation. No live provider, runtime differential comparison, release, preview/execute implementation or complete C08 parity is claimed.

Local results: 44 Angular plan-picker tests passed. The workflow-template HTTP suite passed on disposable PostgreSQL 18.6 in 8.10 seconds with the unchanged migrations and assertions; only the Testcontainers startup was substituted with a loopback PostgreSQL process.
