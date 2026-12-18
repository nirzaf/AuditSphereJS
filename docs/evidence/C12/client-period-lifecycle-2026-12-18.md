# C12 · External reporting-period activation, close, reopen and roll-forward (18 December 2026)

This is a bounded synthetic verification of **Steps P (Close reporting period) and R (Roll forward to the next period)** in the [practice-management lifecycle](../../../PRACTICE_MANAGEMENT_LIFECYCLE.md), extending [external-period readiness](../C17/external-period-maintenance-2026-12-17.md).

## What is verified

- **Schema & monotonic lifecycle guards:** Migration [`202612180191_client_period_lifecycle`](../../../prisma/migrations/202612180191_client_period_lifecycle/migration.sql) permits monotonic `ClientReportingPeriod` transitions (`DRAFT` → `ACTIVE` → `CLOSED` and `CLOSED` → `ACTIVE`) with strict `+1` revision increments, immutable basis/identity columns, append-only `ClientReportingPeriodEvent`, and append-only `ClientPeriodRollforwardReceipt` enforcing `priorClosing = currentOpening` at 6-decimal precision.
- **Activation, Close & Reopen:** [`client-period-lifecycle.ts`](../../../packages/server/src/modules/fieldwork/client-period-lifecycle.ts) and [`period-ui-controller.ts`](../../../packages/server/src/modules/fieldwork/period-ui-controller.ts) serve `POST /api/ui/accounting/clients/:id/periods/:periodId/{activate,close,reopen}` and `POST /api/ui/accounting/clients/:id/rollforward`. Activation requires an accepted `PeriodSourceDecision`; close requires `APPROVER` role, zero active holds, accepted source decisions, and zero unapproved `RetainedReconciliation` rows; reopen is blocked once a successor period moves beyond `DRAFT`.
- **Verified Roll-Forward (`P → R`):** Requires a `CLOSED` predecessor, matching revision, non-overlapping successor dates (`start > prior.endDate`), and exact `Decimal6` equality between `priorClosing` and `currentOpening`, creating a linked `DRAFT` successor and immutable `ClientPeriodRollforwardReceipt`.

## Commands and observed results

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/client-period-lifecycle-ui.integration.ts` — passed **1/1** in **17.13 s** (**18.91 s** wall) on Testcontainers PostgreSQL 18.6 + live NestJS/Fastify HTTP.

## Explicit boundaries and non-claims

- Uses synthetic firms, clients, datasets, and disposable Testcontainers PostgreSQL 18.6 only.
- Does **not** cover native bookkeeping period close/roll-forward (separate profile mode), automated opening-bridge approval workflows, full financial-statement package delivery receipts (`Q`), or live tenant deployment.
