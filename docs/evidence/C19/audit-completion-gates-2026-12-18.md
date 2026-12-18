# C19 — Audit Workprogram Completion, Manager Approval, SRM, Critical Confirmations, EQR Decision & Lifecycle Gate Wiring (2026-12-18)

## Scope Delivered

1. **PostgreSQL Append-Only Schema & Role Grants (`prisma/migrations/202612180192_audit_completion_gates/migration.sql`):**
   - Added 5 reporting-owned append-only tables guarded by `prevent_transition_mutation()` triggers (`BEFORE UPDATE OR DELETE OR TRUNCATE`) and `CHECK` constraints:
     - `"AuditWorkprogramSubmission"` (`submittedProcedureCount = totalApplicableCount > 0`, unique `[engagementId, version]`, SHA-256 digest, bound to `materialityAssessmentId`)
     - `"AuditWorkprogramApproval"` (independent Manager approval bound to `workprogramSubmissionId`, non-empty rationale)
     - `"SummaryReviewMemorandum"` (`srm.v1` canonical digest bound to `workprogramApprovalId` and `materialityAssessmentId`)
     - `"AuditPartnerClearance"` (Engagement Partner clearance bound to `summaryReviewMemorandumId` and `criticalConfirmationsCleared` + `clearedConfirmationCount`)
     - `"AuditEqrDecision"` (EQR concurrence/return/progress decision keyed by unique `requestKey` and optimistic `caseRevision`, bound to `factsDigest` and optional `reportDeliverableId`/`reportSha256`)
   - Granted `SELECT, INSERT` on all 5 tables to `auditsphere_api` in `packages/server/scripts/provision-local-roles.ts`.

2. **Domain Services & Boundary Facades:**
   - `packages/server/src/modules/fieldwork/completion-confirmations-evidence.ts` (`criticalConfirmationCompletionEvidence`, exported via `packages/server/src/modules/fieldwork/public.ts`): checks `NativeManualConfirmationCase` / `NativeManualConfirmationAction` snapshots for unresolved `critical: true` cases.
   - `packages/server/src/modules/reporting/audit-completion.ts`:
     - `submitAuditWorkprogram`
     - `approveAuditWorkprogram` (enforces `submittedByUserId !== actorId` independence)
     - `compileSummaryReviewMemorandum` (blocks on `unresolvedReviewNotes` or stale materiality)
     - `recordPartnerClearance` (enforces active `APPROVER` + `partnerAssignmentAt`, latest SRM, and zero unresolved critical confirmations)
     - `getEqrReviewBasis` / `recordEqrDecision` (enforces EQR independence from Partner/preparer/manager/SRM/opinion actors, `idempotency.conflict`, `EQR_BASIS_CHANGED`, `CONCURRED` prerequisites, returning UUID string)
     - `auditWorkprogramSubmissionEvidence` and `auditManagerReviewEvidence` exported via `packages/server/src/modules/reporting/public.ts`.

3. **UI Endpoints & Governance Lifecycle Gate Wiring:**
   - Added `AuditCompletionUiController` (`packages/server/src/modules/reporting/audit-completion-ui-controller.ts`, registered in `apps/api/src/main.ts`) serving:
     - `POST /api/ui/engagements/:id/completion/workprogram-submission`
     - `POST /api/ui/engagements/:id/completion/workprogram-approval`
     - `POST /api/ui/engagements/:id/completion/srm`
     - `POST /api/ui/engagements/:id/completion/clearance`
     - `GET /api/ui/engagements/:id/completion/eqr-review-basis`
     - `POST /api/ui/engagements/:id/completion/eqr-decision` (wraps UUID in `{ value }` to match `apps/ui` `Api.command`)
     - `POST /api/ui/engagements/:id/completion/opinion`
   - Replaced all remaining hardcoded `fail(...)` blockers in `SUBMIT_FOR_REVIEW` and `APPROVE_MANAGER_REVIEW` inside `packages/server/src/modules/governance/lifecycle.ts` with real persisted checks via `../reporting/public.js`.
   - Refreshed `docs/parity/matrix.tsv` via `bun scripts/parity/matrix.ts` (786 HTTP candidates across 970 total rows).

## Verification Results (2026-12-18)

| Check | Outcome | Timing / Notes |
| --- | --- | --- |
| `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-gates-ui.integration.ts` | PASS (1/1) | 21.40s total (Testcontainers PostgreSQL 18.6; full progression `FIELDWORK_EXECUTION -> MANAGERIAL_REVIEW -> PARTNER_APPROVAL -> DELIVERABLE_RELEASE -> COMPLIANCE_COUNTDOWN -> ARCHIVED_READ_ONLY`, negative auth/independence/concurrency/idempotency checks, append-only DB triggers) |
| `bun scripts/run-bun-tests.ts --integration tests/lifecycle.integration.ts` | PASS (1/1) | 12.79s total (Testcontainers PostgreSQL 18.6) |
| `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-release-archive-ui.integration.ts` | PASS (1/1) | 14.96s total (Testcontainers PostgreSQL 18.6) |
| `bun --bun run verify:affected` | PASS | Boundaries + `tsc -b` + `tsconfig.tests.json` + `tsconfig.tools.json` + `ng build web` + `ng build ui` + 528/528 unit tests across 107 files (13.07s) |
| `bun --bun run lint` | PASS | `verify-tooling`, `eslint .`, `boundaries`, `skills:check`, `parity:check` (786 HTTP candidates, 970 total rows, 24 lifecycle steps) |
| `bun scripts/verify-ci-workflow.ts` | PASS | All integration suites covered once across CI shards |

## Remaining Honest Boundaries

- Per-procedure execution across all 165 source procedures (`WF-01`–`WF-20`) and phase due-at enforcement remain open for dedicated procedure-catalogue completion.
- Automated 60-day compliance archive scheduling and live Microsoft 365 / SharePoint / Purview external custody are separate remaining items.
