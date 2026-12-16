# C08 · Contextual materiality prerequisites, 16 December 2026

Reference: AuditSphere `bf9f44137377c850af4f750dc42fd75f71a67755`,
`EngagementWorkflowPlanService`, `WorkflowTaskEvidenceQuery`,
`EngagementWorkflowTaskService` and `WorkflowTaskCurrentnessQuery`. This
extends [task ordering and execution](engagement-workflow-ordering-2026-12-16.md).

A supported published step can require current materiality. A manager may
issue this work before the assessment exists. The plan never selects an
assessment ID or grants approval. Each such step advances its binding to
revision 2 and retains a separate activity and immutable, scoped version-1
rule tied to the original template requirement, step and receipt. The
same transaction fails if any required origin is missing.

The evidence read, selected task, completion gate, prerequisite graph and
progress calculation resolve the current planning basis. A later source
change can prevent a completed predecessor counting as current without
rewriting the prior completion. The source still needs separate current,
independent approval. Staff authority is checked again before a read is
returned. Commands enforce their own current authorization and revision.

## Limits

The original milestone was read-only for task evidence rules. PBC and audit
procedure declarations are not executable. The preview can display
retained metadata, but this is not provider-verified PBC acceptance or
a live independent procedure review. No automatic template migration,
professional clearance, accounting release or production change is implied.

Apply the schema and role changes together. Keep old binaries from grading
or completing evidence-bound tasks: they cannot enforce this rule. Retain
the append-only records and use a compatible version for reads and recovery.

## Verification on the local candidate

- PostgreSQL 18.6 with synthetic records and the real Nest/Fastify HTTP
  handlers: missing and draft assessments block completion. Independent
  approval unlocks the assigned task. A superseding publication invalidates
  its contribution to a dependent, and a reopened task cannot be completed
  on stale evidence. A dropped rule rolls back the entire issued plan.
  Workflow tasks, graph edits and engagement-creation regressions passed.
- Chromium against the built Angular application, signed-in HTTP and
  PostgreSQL recovered the original receipt after a deliberately lost
  response, opened its scoped successor, and displayed both the pinned
  ordering and the missing materiality requirement. No external identity
  provider or production deployment was exercised.
- A fresh 108 → 197 schema upgrade, replay, role checks and isolated
  two-firm restore passed. Local tests substituted only disposable
  PostgreSQL startup for Testcontainers, not the persistence layer.
- Lint, import boundaries, strict test/tool checks, server, web and UI
  builds, 422 Bun tests and 53 focused Angular tests passed. The mapping
  count is 487 of 862 HTTP identities, not replacement readiness.

## Contextual changes and recovery

The follow-up implements the materiality subset of
`PracticeTimeService.WorkflowEvidence.cs` (9eb7a13f) and
`WorkflowTaskEvidenceQuery.cs` (f3de529a) from the same reference. A
scoped manager can require, withdraw or require again this operational
prerequisite on an open task. The service insists on an explicit decision,
reason, expected task revision and request key. It rejects a supplied
assessment ID, even an empty UUID. This does not amend the underlying
assessment, any approval, the published template or the original receipt.

- `GET /api/ui/engagements/{engagementId}/workflow/tasks/{taskId}/evidence`
  resolves each effective head and current source under the same snapshot.
  The response retains a withdrawn rule and its real source state. Only
  unsatisfied **required** rules block completion.
- `POST` on that URL serializes the scoped task and appends one amendment,
  revision and activity. An amended template rule keeps the original
  requirement and lineage; a new contextual rule begins at version one.
- `GET` on the same URL plus `/receipts/{key}` recovers the exact saved
  revision for the same authorized actor, even after a later amendment.
  A replay needs the same normalized content. The actor must still have
  management authority.
- Migration 107 adds an owner-only request-key registry shared across
  original and amended rules. The API reads the effective view and can
  append, not rewrite, amendments. Do not serve older binaries after new
  changes: their completion logic does not read the effective heads.
  Preserve the full history for any recovery.

The separate exact-task page still presents evidence read-only. The
optional PBC/procedure source kinds and their amendment paths are not
supported. This does not assert deployment, role equivalence outside
the documented capability mapping or exact .NET differential parity.

The authenticated PostgreSQL 18.6 workflow suite checked author-only
receipts, CSRF, invalid kinds and explicit assessment rejection, same-key
races, two different keys competing for one reviewed version, grant loss,
an immutable original and version-two withdrawal plus version-three
restoration. A second task gained a new rule; cancellation then protected
that rule while exact replay still recovered the saved result. A fresh
108 → 198 upgrade, replay, API privileges and isolated restore passed.
The existing signed-in Chromium path still rendered the scoped warning
and task ordering; the amendment calls above were HTTP tests, not browser
editing. The 489/862 inventory is a route count only.

### Signed-in management follow-up

From baseline `1544257696995e7a23926975c0c328f2f026a66e` an authorized
manager can review, confirm and save an exact contextual materiality
requirement or withdrawal from the task screen. It is still an operational
prerequisite, not a professional approval or a lifecycle transition. A
session-scoped recovery record keeps the random key and expected revision,
not the reason or financial data. On an uncertain write the only follow-up
is an explicit authenticated receipt lookup for the exact original task.
A matching receipt requires the original key and the next task revision.
A later task closure disables editing but does not erase a pending lookup.

Verification: 55 focused Angular cases passed, including refusal of a
mismatched receipt after closure; production UI build, lint and tools types
passed. With signed-in Chromium against Nest, Fastify and disposable
PostgreSQL 18.6, the browser lost the plan acknowledgment, recovered the
exact task, saw missing materiality and its pinned ordering, then explicitly
withdrew that prerequisite. The test dropped the successful response,
recovered the revision-three receipt over GET, and verified the withdrawn
state and unchanged pin with exactly one mutation. No API response was
fabricated. This does not add PBC/procedure management or a mapped operation.
