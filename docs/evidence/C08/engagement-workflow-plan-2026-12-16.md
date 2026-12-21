# C08 · Reviewed native task plans, 16 December 2026

This entry records the initial task-only implementation. For published template
ordering, see [receipt-bound dependencies](engagement-workflow-ordering-2026-12-16.md).

This entry builds on [task-plan previews](engagement-workflow-preview-2026-12-16.md).
It covers operational work allocation only. A task does not authorize professional
work, open an engagement, satisfy an approval, release a package or send a message.

## Scope and lineage

Source reference: `nirzaf/AuditSphere` master `bf9f44137377c850af4f750dc42fd75f71a67755`,
`EngagementWorkflowPlanService.cs` blob `3e9336e5a99e8f284752b01bdb144b2aac6e2552`.
The existing Angular panel uses these paths, under the workflow feature switch:

- `POST /api/ui/engagements/{engagementId}/task-plan/preview` computes a
  server-side digest of the exact published template, engagement version,
  authorized roster, selected owners, current milestone and schedule.
- `POST /api/ui/engagements/{engagementId}/task-plan/execute` requires the
  reviewed digest, original request, a nonempty idempotency key and current
  scoped staff authority. A same-key, same-input retry recovers the retained
  receipt even if the schedule changed. A different payload cannot reuse the key.
- `GET /api/ui/engagements/{engagementId}/task-plan/receipts/{idempotencyKey}`
  reads one retained outcome under current engagement-read authority. An unknown
  key or unrelated engagement cannot be used to discover a plan.

These are native JS digests and records, not byte-identical .NET receipts.
The implementation requires both management and work authority in addition
to read access, and eligible staff for every step. A reviewable published
revision is not necessarily executable. This first slice excludes PBC drafts,
evidence rules, conditional applicability, dependency edges and template
migration. A schedule change, a changed owner, a hold or stale generation
cannot silently create operational work. Previously issued receipt items
remain bound to their original task, step and revision. The tracker accepts
only a proven native plan and never treats an unverified origin as an empty
list or a completed step.

## Operational boundary

The receipt header, ordered items, native tasks, bindings and creation
activities share one transaction. Upgrade the schema and grant the API its
new privileges before enabling this path. A binary predating receipt support
cannot interpret retained template tasks. Disable task-plan writes first;
keep the migrated database and use a compatible reader. Do not delete history
or assume a previous UI-only archive is an operational rollback.

## Verification

- Synthetic PostgreSQL 18.6 with the actual Fastify and staff-session handlers:
  an independently reviewed, published two-step plan rejected a stale engagement
  version, a changed hold, a non-manager, unrelated scopes, missing CSRF and
  unsupported evidence. A fault on the second insert rolled back both tasks,
  activities, bindings, receipt and items. Concurrent distinct keys yielded one
  durable result. Exact retries and receipt reads returned the original IDs;
  altered assignments or digests conflicted. Sparse step positions 1 and 17
  remained distinct from receipt positions 1 and 2. The workspace and progress
  tracker read the same tasks. Owner-level update/delete/truncate attempts failed.
- Set `RUN_TASK_PLAN_BROWSER=1` on `workflow-templates-ui.integration.ts`
  after building the Angular UI and installing Chromium. Playwright opened the
  real planner, previewed the task in a second fixture engagement, confirmed
  it, let the real POST finish, dropped only its acknowledgement, then recovered
  the saved receipt by GET. Exactly one task was written; there was no second
  execute or PBC request. Unrelated shell endpoints in this isolated fixture
  were not under test. This was a target browser check, not a source screenshot
  comparison.
- Existing manual workflow tasks and engagement creation/progress integrations
  passed. The focused Angular planner file passed 47 tests. The local PG harness
  replaced container startup only; service and persistence were real. The local
  upgrade rehearsal covered 108 through 195 migrations, replay, API role and
  lock checks, and restoration of a two-firm pre-upgrade dump. The HTTP
  fixture uses its test owner; role checks are separate.
- Local validation is not evidence of a hosted backend deployment, replacement
  readiness, or a complete .NET migration.

## 2026-12-21 — M2-05 industry variations

Base `6a497d130e191c368b62b554a6f6b113271d7a1f`. At source master `1f452b1068fc9efd1fe51c02a2d6eb97b07c2941`, `EngagementWorkflowPlanService.TemplatesAsync` includes the industry key of the published revision. Both editors previously decoded it without identifying the variation to the person selecting a plan. The Angular task-plan choice and preview now identify the published industry or say when none is specified. They do not infer a client's industry or change service-route eligibility.

The editor checks engagement, template and revision IDs, name, version and SHA-256 content digest before presenting a preview for review. A new selection clears the previous review. Server preview digests, retained task bindings, authorization and recovery commands remain unchanged. No migration or public contract change. Revert the editor change to roll back presentation without changing saved tasks.

- `bun --bun run test:ui --include=apps/ui/src/app/features/engagements/engagement-task-plan.spec.ts` passed all 52 cases. The fixtures distinguish same-name retail and energy versions, keep a later draft's industry out of the choice, handle no industry, clear selection and reject mismatched or malformed preview identities.
- `RUN_TASK_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/workflow-templates-ui.integration.ts` passed against disposable PostgreSQL before (13.34s) and after (33.52s). The pinned Node 26.15.0 Playwright runner checked the accessible retail choice and preview at 390 × 844, then continued at 1440 × 900 through reviewed task creation, lost acknowledgement, exact receipt recovery and dependency checks. Synthetic local data only. No live tenant or automatic industry classification was tested.
- `bun --bun run test:ui` passed 2,655 tests in 262 files. The DOM runner warned about its unimplemented scrollTo method. `bun --bun run lint`, `bun --bun run verify:affected` (both builds, type checks and 611 tests), `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed.
