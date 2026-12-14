# PERF-01: hot-path indexes (2026-12-14)

## Finding

A catalogue query on the migrated local database (PostgreSQL 18.6) found 87 foreign keys without an index whose leading columns match them. Most are actor columns (`createdBy`, `actorId`) that are never filtered on, and the engagement-scoped list queries are already served by `engagementId`-leading indexes. Cross-checking every `findMany`/`findFirst`/`count`/`aggregate` filter in `packages/server/src` against `pg_indexes` left four query paths with no supporting index:

| Query (source) | Missing index |
| :--- | :--- |
| `riskClearance.findFirst/findMany where engagementId order by clearedAt desc` (`governance/lifecycle.ts:178`, run on lifecycle gates; `commercial/proposals.ts:121`) | `RiskClearance(engagementId, clearedAt DESC)` |
| `invoicePayment.aggregate/count where invoiceId` (`practice/invoices.ts:194, 289`) | `InvoicePayment(invoiceId)` |
| `materialityAssessment.findMany where publicationId, status` (`fieldwork/service.ts:243`) | `MaterialityAssessment(publicationId, status)` |
| `practiceJournal.count where firmId, periodId, status` (`practice/ledger.ts:218`) | `PracticeJournal(firmId, periodId, status)` |

## Change

`prisma/schema.prisma` gains the four `@@index` declarations; `prisma/migrations/202612140003_hot_path_indexes/migration.sql` creates them with Prisma's default names, so `prisma migrate diff` reports no drift for them (pre-existing, unrelated rename drift is unchanged).

## Measurement

`index-access-paths.sql` builds scratch TEMP tables shaped like the queried columns at multi-year volume (200k payments over 40k invoices, 100k clearances over 20k engagements, 90k assessments, 300k journals over 120 periods) and runs each production query with `EXPLAIN (ANALYZE, BUFFERS)` before and after the index. Full output: `index-access-paths.out.txt`.

| Query | Before | After |
| :--- | ---: | ---: |
| Payments for one invoice | Seq Scan, 20.20 ms | Index Scan, 0.068 ms |
| Latest 5 clearances for one engagement | Seq Scan + sort, 11.42 ms | Index (bitmap) scan, 0.059 ms |
| Approved assessments citing one publication | Seq Scan, 12.11 ms | Index Scan, 0.024 ms |
| Draft journals in one period | Bitmap scan of 75,000 firm rows, 23.69 ms | Index Only Scan, 0.027 ms |

Commands: `docker compose exec -T postgres psql -U auditsphere -d auditsphere -q < docs/evidence/PERF-01/index-access-paths.sql`; then `bun --bun run db:migrate`, `bun --bun run build:server`, `bun --bun run test` (179 pass) and `bun scripts/run-bun-tests.mjs --integration tests/practice-ledger.integration.ts tests/risk.integration.ts tests/lifecycle.integration.ts tests/billing-gates.integration.ts tests/materiality-persistence.integration.ts` (5 files pass).

## Limitations

Timings are from synthetic scratch tables on a cloud development container, not production data. The remaining unindexed actor foreign keys only matter if users are ever deleted (they are deactivated, not deleted), so they were left alone rather than adding write cost to every insert.
