# Engagement task-plan preview: scoped, read-only

This entry records the initial preview-only slice. For executable native task
plans, retained receipts and their limits, see the [later implementation](engagement-workflow-plan-2026-12-16.md).

Reference: `nirzaf/AuditSphere` master `5f14f0b65e862b23139b0556d178a762ef26ddd4`,
`UiEndpoints.WorkflowTasks.cs` and `EngagementWorkflowPlanService.LoadPreviewAsync`.
The existing Angular planner can now preview published task-only templates for the
exact authorized engagement. It reads the current retained statutory cutoff and
the scoped roster (D-P30 memberships plus effective grades and work authority).
It projects due dates, dependency keys, and eligible owners without creating tasks.
The view is explicitly read-only; the digest identifies this preview, not a
.NET-equivalent execution basis.

In the initial slice, templates needing PBC, evidence binding, or prior workflows
were unsupported and failed closed. No data is written; the
execution or PBC buttons remain disabled. This is a partial endpoint candidate,
not feature or replacement parity.

Verification: server and both Angular production builds, lint, 406 Bun tests
and 45 planner component tests passed. The authenticated NestJS HTTP suite
passed against disposable PostgreSQL 18.6: exact firm scope (including a
cross-firm refusal), CSRF, current grants, retained cutoff, dependencies,
owner eligibility, unsupported prerequisites, and no task writes.

## Contextual materiality follow-up

Task plans may preview a current-materiality prerequisite, without a manually
selected source. The existing governance planning evaluator determines whether
the latest scoped assessment is current and independently approved. A missing,
draft, invalidated or superseded calculation never satisfies the prerequisite.
The preview includes the observed client input generation and binds its review
digest to the exact assessment basis. No approvals, task creation or PBC
changes occur. Explicit PBC/procedure evidence selection was added in the next slice.

The source comparator is `WorkflowTaskEvidenceQuery.EvaluateSourceAsync`
(blob `f3de529a5968501b926e1eb45fa7d1307988248b` at the pinned .NET commit).
The target represents the version using its retained mapping when present;
a legacy publication-based calculation has no period-mapping version.

PostgreSQL 18.6 verification: the workflow-template HTTP suite passed (8.45 s);
the materiality persistence and preview suite passed (10.69 s), proving
draft, stale publication, independently approved, and replacement-draft
transitions with real published balances. Only the disposable database
bootstrap differed from hosted Testcontainers setup.

## Exact prerequisite selection

The preview now accepts exact PBC request and procedure selections from the
planner. Published step and requirement keys are case-sensitive. One step
cannot reuse one source for two requirements of the same kind. A missing
selection stays unresolved; an inaccessible or unknown source receives the
same denial. The scoped request must be accepted or closed to satisfy its
prerequisite. The preview digest binds the selection and retained state,
independently of request order. The response omits owner and reviewer IDs,
private objectives and underlying result payloads. No task, draft or approval
is created. Typed PBC creation and already-instantiated plans remain unsupported.

Source basis: the previously pinned evidence query and
`AuditFieldworkService.ProcedureEvidence.cs` (blob
`6d7086383de2e6d6eff1f6d115ddc12c70b659b3`). Procedures with missing results,
stale generations or revisions, self-review, or a new native submission remain
unsatisfied. Even a retained reviewed result with a distinct reviewer returns
`REVIEW_PROVENANCE_UNVERIFIED`: a current independent review event and revision,
program-definition and planning basis, and open procedure review-note checks
cannot yet all be proven. The v3 digest is a local read-only fingerprint, not
an execution token or a source-equivalent receipt.

Verification with disposable PostgreSQL 18.6 and real NestJS HTTP routing:
workflow templates passed (8.47 s) and materiality persistence passed (9.68 s).
Only the database startup replaced Testcontainers. The focused Angular suite
passed 47 component tests (TestBed and simulated HTTP, not a live browser).
Server and both UI builds passed with 409 Bun tests. Roll back the code
together to restore the earlier read-only behavior; no migration is needed.
This is additional evidence on an existing route, not a new route or proof
of deployment or full parity.
