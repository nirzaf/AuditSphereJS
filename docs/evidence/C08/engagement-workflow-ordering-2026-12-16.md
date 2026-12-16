# C08 · Receipt-bound task ordering, 16 December 2026

This builds on [task execution and recovery](engagement-workflow-plan-2026-12-16.md).
The .NET reference is `bf9f44137377c850af4f750dc42fd75f71a67755`,
`EngagementWorkflowPlanService.ExecuteAsync` and `WorkflowTaskDependencyQuery.Effective`.

A supported task-only template can define an acyclic order of completion.
The native preview binds the exact dependency identities and endpoints, along
with the reviewed revision, schedule and owners. The server reads the graph
again under the execution locks. Each saved dependency points to an exact
published edge and both immutable receipt items. These are not staff-authored
amendments: the initial read shows version 0. A reviewed withdrawal is version
1; a later restoration is version 2. Withdrawing a pin masks its effect
without deleting the original record. No earlier plan is guessed or backfilled.

The scoped task API and progress tracker evaluate the current graph, not the
initial graph in isolation. An open prerequisite blocks dependent completion;
reopening a prerequisite with a completed dependent is refused. Completed
operational tasks never grant professional sign-off. Limits: 100 steps per
plan, 500 bound tasks and 4,000 effective edges per engagement. Conditional
steps, evidence-gated task execution, PBC creation and template migrations
are not covered.

## Upgrade and rollback

Apply the migration and role provisioning together. The invoker-security view
requires API read access on both pins and amendments, even for old manual
tasks. New records are append-only. A binary predating pin support may conceal
reviewable dependencies: disable plan writes before rollback, retain the
schema and history, and use a reader that understands both pins and amendments.
The migration rehearsal is not a production rollback or deployment.

## Verification

- PostgreSQL 18.6, synthetic clients, the compiled NestJS application and
  actual staff HTTP requests: an omitted pin rolls the whole plan back;
  dependency reads distinguish version 0, withdrawal 1 and restoration 2;
  completion order, blocked reopen, cycle refusal, immutable history and
  reuse of an execution receipt were exercised. Completing all three steps
  still left the progress figure at 99% while a professional gate was open.
- The Angular build in Chromium issued a real two-step plan, lost its response
  after the server accepted it, and recovered the two original task IDs without
  a second execution. An authenticated dependency read confirmed the exact
  predecessor on that receipt. The aggregate Work queue was not tested or
  enabled; this does not verify its rendering. The loopback fixture replaces
  Testcontainers startup only and does not call external services.
- Rehearsed the 108-to-196 migration chain, replay, restricted role checks
  and pre-upgrade restoration in a disposable database. The route inventory
  is unchanged: these are stronger behaviors on existing endpoints.

## Exact task handoff

The recovered receipt now links to one staff-guarded, read-only task.
Chromium followed the rendered successor link from a real receipt, displayed
its title, requested ordering on demand and displayed the predecessor and
version-zero template reason. Both calls used the authenticated NestJS
backend and disposable PostgreSQL. The test also checked that this did not
read the aggregate Work queue. The selected task and plan tests cover invalid
identifiers, a mismatched response, changed selection, loss of authorization
and sign-out (50 Angular tests in the two focused files). This is an
additional native route, not a claim that the full Work queue is available.

The later [materiality slice](engagement-workflow-materiality-2026-12-16.md)
extends this supported subset with one contextual evidence kind.
