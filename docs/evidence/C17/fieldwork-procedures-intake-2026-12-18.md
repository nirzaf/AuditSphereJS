# C17 — Slice 7 Fieldwork Procedures, Subsequent Match & Schedule Intake Evidence (2026-12-18)

## Scope Delivered
Implemented and verified all 15 remaining Fieldwork UI HTTP routes against PostgreSQL 18.6 (Testcontainers) and Fastify:

1. `PUT /api/ui/engagements/:id/fieldwork/ad-hoc/:procedureId` — append-only ad-hoc procedure wording revision (`AuditProcedureTailoring`) on planned/open `ADHOC-*` procedures without workpapers; rejects standard canonical procedures (`409`).
2. `POST /api/ui/procedures/:id/tailor` — controlled effective-wording tailoring revision preserving original text, idempotent on `(firmId, actorUserId, commandId)`, returns `409 generation.stale` on revision drift.
3. `POST /api/ui/procedures/:id/evidence` — append-only link (`AuditProcedureEvidence`) from verified finalized/stored `DocumentUploadSession` in the same engagement to a procedure; rejects duplicate links (`409`).
4. `POST /api/ui/selection-items/:id/subsequent-match` — append-only subsequent settlement match (`AuditSelectionSubsequentMatch`) with `Decimal6` classification (`UNMATCHED` / `PARTIALLY_MATCHED` / `MATCHED`) and optimistic `expectedRevision` concurrency.
5. `GET /api/ui/engagements/:id/fieldwork/schedule-intake/options` — bounded accepted PBC listing receipts (`FieldworkScheduleSourceReceipt`) and accepted trial-balance decisions (`PeriodSourceDecision`).
6. `GET /api/ui/engagements/:id/fieldwork/schedule-intake/pbc/:receiptId/headers` — lexical CSV header discovery (`audit-client-listing-csv.v1` via `audit-schedule-csv.ts`).
7. `GET /api/ui/engagements/:id/fieldwork/schedule-intake/trial-balances/:decisionId/accounts` — bounded control account balances from `PeriodDatasetRow`.
8. `POST /api/ui/engagements/:id/fieldwork/schedule-intake/capture/preview` — exact CSV parsing, per-account control reconciliation, `manifestHash`, and `requestHash`.
9. `POST /api/ui/engagements/:id/fieldwork/schedule-intake/capture/actions` — append-only schedule capture (`FieldworkScheduleIntake` + `FieldworkScheduleIntakeRow`) with exact idempotency and stale-hash rejection.
10. `GET /api/ui/engagements/:id/fieldwork/schedule-intake/capture/receipts/:requestId` — actor-owned exact receipt recovery.
11. `GET /api/ui/engagements/:id/fieldwork/schedule-intake/review-candidates` — reviewer-scoped unreviewed captured schedule queue.
12. `GET /api/ui/engagements/:id/fieldwork/schedule-intake/schedules/:scheduleId/review/source-rows` — `captureHash`-pinned paged retained CSV rows.
13. `POST /api/ui/engagements/:id/fieldwork/schedule-intake/schedules/:scheduleId/review/preview` — independent review preview enforcing source currency, reconciliation completeness, and non-self-review.
14. `POST /api/ui/engagements/:id/fieldwork/schedule-intake/schedules/:scheduleId/review/actions` — append-only independent review decision (`FieldworkScheduleIntakeReview`) with segregation of duties and idempotency.
15. `GET /api/ui/engagements/:id/fieldwork/schedule-intake/review/receipts/:requestId` — actor-owned independent review receipt recovery.

## Database Migration & Security
- `prisma/migrations/202612180196_fieldwork_procedures_subsequent_match_schedule_intake/migration.sql`
- All 7 new tables carry `prevent_transition_mutation()` `BEFORE UPDATE OR DELETE` triggers and scoped foreign keys, with explicit `auditsphere_api` and `auditsphere_report` grants in both the migration and `packages/server/scripts/provision-local-roles.ts`.

## Verification Commands & Observed Results
- `bun --bun run build:server` -> passed (0 TypeScript errors).
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/fieldwork-procedures-intake-ui.integration.ts` -> **1 pass, 0 fail** (12.58s test / 14.51s total against Testcontainers `postgres:18.6`).
- `bun scripts/parity/matrix.ts` -> **821 HTTP candidates, 970 total rows** (+15 routes from 806).
- `bun scripts/verify-ci-workflow.ts` -> passed.
