# C17 — Slice 8 Accounting Period Maintenance, Opening Bridges, Restatements & Operational Opening Successors Evidence (2026-12-18)

## Scope Delivered
Implemented and verified all 14 remaining Accounting HTTP routes against PostgreSQL 18.6 (Testcontainers) and Fastify:

1. `GET /api/ui/accounting/period-maintenance/clients/:id` — closed periods with immutable financial package prefixes and restatement list.
2. `GET /api/ui/accounting/period-maintenance/clients/:clientId/context` — `decodeMaintenanceContext` payload for period roll-forward and IAS 8 restatements.
3. `POST /api/ui/accounting/period-maintenance/clients/:clientId/preview` — `decodeMaintenancePreview` for `ROLL_FORWARD`, `CREATE_RESTATEMENT`, and `APPROVE_RESTATEMENT` with non-self-review enforcement and exact `approvalDetail`.
4. `POST /api/ui/accounting/period-maintenance/clients/:clientId/actions` — `decodeMaintenanceReceipt` actor-owned idempotent command execution (`PeriodMaintenanceCommandReceipt`).
5. `GET /api/ui/accounting/period-maintenance/clients/:clientId/receipts/:requestId` — `decodeMaintenanceLookup` exact receipt recovery.
6. `GET /api/ui/accounting/clients/:id/periods/:periodId/sources` — `decodeSources` immutable `FinancialPackage` listing bound to closed period revision & currency.
7. `POST /api/ui/accounting/clients/:id/opening-bridges/:bridgeId/approve` — append-only independent approval (`ClientOpeningBridgeReview`) of a `ClientPeriodRollforwardReceipt`.
8. `POST /api/ui/accounting/clients/:id/restatements` — append-only IAS 8 post-close restatement (`ClientPeriodRestatement`) requiring distinct original and revised financial packages and hashes.
9. `POST /api/ui/accounting/restatements/:id/approve` — append-only independent approval (`ClientPeriodRestatementApproval`) enforcing segregation of duties.
10. `GET /api/ui/accounting/clients/:clientId/operational-opening-successors/catalog/:periodId` — `decodeSuccessorCatalog` predecessor period and accepted dataset discovery.
11. `POST /api/ui/accounting/clients/:clientId/operational-opening-successors/preview` — `decodeSuccessorPreview` balanced `Decimal6` debit/credit opening lines, AR/AP control accounts, and manifest/population hashes.
12. `POST /api/ui/accounting/clients/:clientId/operational-opening-successors/create` — idempotent append-only `OperationalOpeningSuccessor` with `native-opening-successor.v1` `proofJson` & `proofHash`.
13. `GET /api/ui/accounting/clients/:clientId/operational-opening-successors/:openingId` — `decodeSuccessorView` retained opening balance, proof verification, and currentness status.
14. `POST /api/ui/accounting/clients/:clientId/operational-opening-successors/:openingId/approve` — idempotent append-only independent approval (`OperationalOpeningSuccessorApproval`).

## Database Migration & Security
- `prisma/migrations/202612180198_accounting_period_maintenance_bridges_restatements_successors/migration.sql`
- All 6 new tables carry `prevent_transition_mutation()` `BEFORE UPDATE OR DELETE` triggers and scoped foreign keys, with guarded `auditsphere_api` / `auditsphere_report` grants in both the migration and `packages/server/scripts/provision-local-roles.ts`.

## Verification Commands & Observed Results
- `bun --bun run build:server` -> passed (0 TypeScript errors).
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/accounting-maintenance-successors-ui.integration.ts` -> **1 pass, 0 fail** (16.43s test / 18.17s total against Testcontainers `postgres:18.6`).
- `bun scripts/parity/matrix.ts` -> **835 HTTP candidates, 970 total rows** (+14 routes from 821).
- `bun scripts/verify-ci-workflow.ts` -> passed.
