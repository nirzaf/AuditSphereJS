# C17 — Complete Revision 2.3 20-Area / 165-Procedure Audit Work Programme Catalogue (`WF-01`–`WF-20`, `M2-05`, `M3-05`, `AC-12`, `AC-22`) (2026-12-18)

## Scope Delivered

1. **Pure Domain Catalogue (`packages/server/src/modules/fieldwork/workprogram-catalog.ts`):**
   - Preserves all **20 audit areas** (`WF-01` Planning & Risk Assessment through `WF-20` Final Completion & Audit Report) and all **165 source procedures** (`WF-01-01`..`WF-20-10`) verbatim in source order (`WORKPROGRAM_CATALOG_CODE = 'REV23-STD-AUDIT'`, `WORKPROGRAM_CATALOG_VERSION = 1`).
   - Enforces the Revision 2.3 phase-due split:
     - `PLANNING_APPROVAL`: **9** (`WF-01-01`..`WF-01-09`)
     - `FIELDWORK_SUBMISSION`: **113** (`WF-02`..`WF-15`)
     - `PRE_SIGNING_REVIEW`: **42** (`WF-16`..`WF-19`, `WF-20-01`..`WF-20-09`)
     - `POST_SIGNING_BEFORE_RELEASE`: **1** (`WF-20-10`)
   - Computes deterministic SHA-256 catalog fingerprint (`workprogramCatalogDigest`) and pure phase-readiness evaluation (`evaluatePhaseReadiness`) with zero DB/HTTP/provider dependencies (`ARCH-01`).

2. **PostgreSQL Append-Only Persistence (`prisma/migrations/202612180193_audit_workprogram_catalogue/migration.sql`):**
   - Added `"AuditWorkprogramAdoption"`, `"AuditWorkprogramProcedure"`, and `"AuditWorkprogramProcedureEvent"` with `prevent_transition_mutation()` (`BEFORE UPDATE OR DELETE OR TRUNCATE`) triggers, `CHECK` constraints, and scoped foreign keys.
   - Granted `SELECT, INSERT` on all 3 tables to `auditsphere_api` in `packages/server/scripts/provision-local-roles.ts`.

3. **Domain Service & UI Controller (`packages/server/src/modules/fieldwork/workprogram-service.ts`, `workprogram-ui-controller.ts`):**
   - `GET /api/ui/engagements/:id/workprogram` (`getEngagementWorkprogram`)
   - `POST /api/ui/engagements/:id/workprogram/adopt` (`adoptAuditWorkprogram`, idempotent on matching SHA-256)
   - `POST /api/ui/engagements/:id/workprogram/procedures/ad-hoc` (`addAdHocProcedure`)
   - `POST /api/ui/engagements/:id/workprogram/procedures/:code/applicability` (`setProcedureApplicability`, Reviewer/Approver only with rationale)
   - `POST /api/ui/engagements/:id/workprogram/procedures/:code/submit` (`submitProcedureWork`, refuses `NOT_APPLICABLE`)
   - `POST /api/ui/engagements/:id/workprogram/procedures/:code/review` (`reviewProcedureWork`, enforces `WORKPROGRAM_SELF_REVIEW_FORBIDDEN`, supports `ACCEPT` -> `REVIEWED` and `RETURN` -> `RETURNED`)

## Verification Results (2026-12-18)

| Check | Outcome | Timing / Notes |
| --- | --- | --- |
| `bun test tests/workprogram-catalog.test.ts` | PASS (2/2) | 43 assertions (20 areas, 165 unique ordered codes, 9 + 113 + 42 + 1 phase split, SHA-256 digest & pure phase evaluation) |
| `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-workprogram-catalogue-ui.integration.ts` | PASS (1/1) | 20.64s total (Testcontainers PostgreSQL 18.6; real Fastify HTTP + StaffSessionGuard; idempotent adoption of 165 procedures, tailoring role separation, submit/return/resubmit/accept, `WORKPROGRAM_SELF_REVIEW_FORBIDDEN`, ad-hoc `ADHOC-QFC-01` -> 166 procedures, phase readiness counts, cross-firm 403, append-only DB triggers) |
| `bun --bun run verify:affected` | PASS | Boundaries + `tsc -b` + `tsconfig.tests.json` + `tsconfig.tools.json` + `ng build web` + `ng build ui` + 530/530 unit tests across 108 files (22.88s) |
| `bun --bun run lint` | PASS | `verify-tooling`, `eslint .`, `boundaries`, `skills:check`, `parity:check` (786 HTTP candidates, 970 total rows, 24 lifecycle steps) |
| `bun scripts/verify-ci-workflow.ts` | PASS | All integration suites covered once across CI shards (`audit-workprogram-catalogue-ui.integration.ts` in shard `2`) |

## Remaining Honest Boundaries

- Existing Angular UI screens (`apps/ui/src/app/features/audit/plan.ts`, `fieldwork.ts`, `completion.ts`) continue to call their existing procedure endpoints; connecting the new `/api/ui/engagements/:id/workprogram/*` routes directly into Angular UI components or automatic EQR applicability configuration remains a separate UI wiring step if required.
- Live Microsoft 365 / SharePoint provider-backed evidence uploads remain bounded by external tenant credentials.
