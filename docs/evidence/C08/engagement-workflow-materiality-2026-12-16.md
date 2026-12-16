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

This milestone is read-only for task evidence rules. PBC and audit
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
