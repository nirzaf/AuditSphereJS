# C20 — Automated 60-Day Compliance Archive Lock Scheduler (`M4-08`, Step K, `AC-34`) (2026-12-18)

## Scope Delivered

1. **60-Day Enforcement Deadline Scheduling on `RELEASE_FINAL_PACKAGE` (`packages/server/src/modules/governance/lifecycle.ts`):**
   - Exported `COMPLIANCE_ARCHIVE_LOCK_EVENT = 'compliance.archive_lock_60d'` and `COMPLIANCE_ARCHIVE_LOCK_DAYS = 60`.
   - Inside `applyLifecycleCommand`, when transitioning to `COMPLIANCE_COUNTDOWN`, atomically persists a `ScheduledDeadline` (`classification: 'ENFORCEMENT'`, `dueAt = releasedAt + 60 days`, scoped idempotency key `compliance-archive-lock-60d:<engagementId>:v<version>`).

2. **Durable Worker Handler (`enforceComplianceArchiveDeadline`) & Module Boundary Export:**
   - Implemented `enforceComplianceArchiveDeadline(context: ScheduledDeadlineContext)` in `packages/server/src/modules/governance/lifecycle.ts` with row-level `FOR UPDATE` locking, state eligibility guard (`COMPLIANCE_COUNTDOWN`), clock due check (`dueAt`), active `EngagementHold` deferral (`DEFERRED_ENGAGEMENT_HOLD`), idempotent replay guard (`ALREADY_ARCHIVED`), atomic transition to `ARCHIVED_READ_ONLY`, immutable `EngagementTransition` (`LOCK_ARCHIVE`) + `AuditEvent` (`LIFECYCLE_LOCK_ARCHIVE_SCHEDULED`).
   - Added `freezeReviewedArchivesForEngagement(tx, scope)` in `packages/server/src/modules/reporting/records-archive.ts` (exported via `packages/server/src/modules/reporting/public.ts`) so eligible `REVIEWED` `RecordsArchive` containers transition monotonically to `FROZEN` without cross-module table mutation.
   - Wired `[COMPLIANCE_ARCHIVE_LOCK_EVENT]: enforceComplianceArchiveDeadline` into `packages/server/src/worker.ts` `createScheduledDeadlineProcessor(...)`, exported constants/handler from `packages/server/src/index.ts`, and added worker least-privilege grants in `packages/server/scripts/provision-local-roles.ts`.

## Verification Results (2026-12-18)

| Check | Outcome | Timing / Notes |
| --- | --- | --- |
| `bun scripts/run-bun-tests.ts --integration tests/compliance-archive-deadline.integration.ts` | PASS (1/1) | 15.74s total (Testcontainers PostgreSQL 18.6; verifies atomic 60-day schedule, day-59 no-op, legal-hold deferral, real `enqueueDueDeadlines` + `dispatchPendingOutbox` + `createScheduledDeadlineProcessor` lock to `ARCHIVED_READ_ONLY`, `RecordsArchive` `REVIEWED -> FROZEN`, and idempotent replay) |
| `bun scripts/run-bun-tests.ts --integration tests/lifecycle.integration.ts tests/scheduler.integration.ts` | PASS (2/2) | 11.78s + 8.20s (verified prior to single test-reason string edit in `compliance-archive-deadline.integration.ts`) |
| `bun --bun run verify:affected` | PASS | Boundaries + `tsc -b` + `tsconfig.tests.json` + `tsconfig.tools.json` + `ng build web` + `ng build ui` + 528/528 unit tests across 107 files (13.66s) |
| `bun --bun run lint` | PASS | `verify-tooling`, `eslint .`, `boundaries`, `skills:check`, `parity:check` (786 HTTP candidates, 970 total rows, 24 lifecycle steps) |
| `bun scripts/verify-ci-workflow.ts` | PASS | All integration suites covered once across CI shards (`tests/compliance-archive-deadline.integration.ts` in shard `4`) |

## Remaining Honest Boundaries

- External Purview / SharePoint secondary-copy verification and tenant retention policy enforcement remain bound to live Microsoft 365 tenant credentials and external inspection.
- Active legal holds intentionally keep an engagement in `COMPLIANCE_COUNTDOWN` until hold release and subsequent manual `LOCK_ARCHIVE` or re-scheduled lock.
