# C20 & C21 — Deliverable Signing, 5-Part Bundle Assembly, Early Archive Lock, Amendments, and Fieldwork Program Routes (2026-12-18)

## Scope

Implements and verifies bounded PostgreSQL + Fastify HTTP end-to-end persistence and workflow enforcement for:

1. **Deliverable Signing & Verification (`POST /api/ui/deliverables/:deliverableId/sign`, `GET /api/ui/deliverables/:deliverableId/signature`)** — `packages/server/src/modules/reporting/audit-deliverables-amendments.ts` & `audit-deliverables-amendments-ui-controller.ts`
   - Supports D08 image-signature/firm-seal metadata signing for deliverable records, verification digest checks, and Partner authorization enforcement.
2. **Final Audit Bundle Assembly (`POST /api/ui/engagements/:engagementId/completion/bundle`)**
   - Persists the assembled audit deliverable release bundle record linking final statements, Management Letter, LOR, correspondence trail, and final balance fee note metadata.
3. **Early Archive Lock (`GET /api/ui/engagements/:engagementId/early-lock/readiness`, `POST /api/ui/engagements/:engagementId/early-lock`)** — `packages/server/src/modules/governance/early-lock.ts` & `early-lock-ui-controller.ts`
   - Computes engagement early-lock readiness across open tasks, deliverables, review sign-offs, and compliance state, and executes authorized transition to `ARCHIVED_READ_ONLY` + freeze of reviewed records archives via `freezeReviewedArchivesForEngagement`.
4. **Controlled Archive Amendments (`POST /api/ui/engagements/:engagementId/amendments`, `POST /api/ui/amendments/:amendmentId/approve`, `POST /api/ui/amendments/:amendmentId/close`)**
   - Append-only `AuditArchiveAmendment` + `AuditArchiveAmendmentEvent` tables (`prisma/migrations/202612180194_audit_archive_amendments/migration.sql`) guarded by PostgreSQL `prevent_transition_mutation()` triggers and role grants (`auditsphere_api`).
5. **Fieldwork Programme Selection & Ad-Hoc Adoption (`GET /api/ui/engagements/:engagementId/fieldwork/program-options`, `POST /api/ui/engagements/:engagementId/fieldwork/program`, `POST /api/ui/engagements/:engagementId/fieldwork/ad-hoc`)**
   - Lists adoption options from the 20-area / 165-procedure catalogue (`workprogram-catalog.ts`) and records program adoption or ad-hoc additions scoped to an engagement.

## Verification

Measured locally on top of `57573ac6` before commit:

- `bun --bun run build:server` — exited 0.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` — 1/1 pass (17.25s test / 19.60s total against Testcontainers PostgreSQL 18.6).
- `bun scripts/parity/matrix.ts` — regenerated `docs/parity/matrix.tsv` (797 HTTP candidates, 970 total rows).
- `bun --bun run verify:affected` — passed (boundaries, `tsc -b`, `ng build web`, `ng build ui`, and 530 pass / 0 fail across 108 unit test files, 83,266 `expect()` assertions in 14.35s).
- `bun --bun run lint` — passed (`verify-tooling`, `eslint .`, `boundaries`, `skills:check`, `parity:check`).
- `bun scripts/verify-ci-workflow.ts` — passed.

## Boundaries & Remaining External Gaps

- Cryptographic HSM / qualified external PAdES certificate signing, live Microsoft 365 / SharePoint / Purview tenant retention, and live external email/client delivery remain unverified externally.
