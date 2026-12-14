-- Access-path evidence for the 2026-12-14 index migration. Runs on scratch TEMP tables
-- shaped like the queried columns, at a realistic multi-year volume, so it never touches
-- business tables. Each query is copied from the service that issues it.
\pset pager off
SET client_min_messages = warning;
SELECT setseed(0.42);

-- practice/invoices.ts: aggregate/count of payments for one invoice (payment record, void).
CREATE TEMP TABLE bench_invoice_payment AS
SELECT gen_random_uuid() AS id, ('00000000-0000-4000-8000-' || lpad((g % 40000)::text, 12, '0'))::uuid AS "invoiceId", (random() * 1000)::numeric(20,2) AS amount, repeat('x', 80) AS reference
FROM generate_series(1, 200000) g;
-- governance/lifecycle.ts and commercial/proposals.ts: latest risk clearances per engagement.
CREATE TEMP TABLE bench_risk_clearance AS
SELECT gen_random_uuid() AS id, ('00000000-0000-4000-8000-' || lpad((g % 20000)::text, 12, '0'))::uuid AS "engagementId", now() - (g || ' minutes')::interval AS "clearedAt", repeat('r', 120) AS reason
FROM generate_series(1, 100000) g;
-- fieldwork/service.ts: approved materiality assessments citing a superseded publication.
CREATE TEMP TABLE bench_materiality AS
SELECT gen_random_uuid() AS id, ('00000000-0000-4000-8000-' || lpad((g % 30000)::text, 12, '0'))::uuid AS "publicationId", (ARRAY['DRAFT','APPROVED','REJECTED'])[1 + g % 3] AS status, repeat('m', 200) AS payload
FROM generate_series(1, 90000) g;
-- practice/ledger.ts: draft journals left in a period before it closes.
CREATE TEMP TABLE bench_practice_journal AS
SELECT gen_random_uuid() AS id, '11111111-1111-4111-8111-111111111111'::uuid AS "firmId", ('00000000-0000-4000-8000-' || lpad((g % 120)::text, 12, '0'))::uuid AS "periodId", (ARRAY['POSTED','POSTED','POSTED','DRAFT'])[1 + g % 4] AS status, current_date - (g % 3650) AS "accountingDate", repeat('j', 80) AS memo
FROM generate_series(1, 300000) g;
CREATE INDEX ON bench_practice_journal ("firmId", status, "accountingDate");
ANALYZE bench_invoice_payment; ANALYZE bench_risk_clearance; ANALYZE bench_materiality; ANALYZE bench_practice_journal;

\echo '== BEFORE'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT sum(amount) FROM bench_invoice_payment WHERE "invoiceId" = '00000000-0000-4000-8000-000000000042';
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT * FROM bench_risk_clearance WHERE "engagementId" = '00000000-0000-4000-8000-000000000042' ORDER BY "clearedAt" DESC LIMIT 5;
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM bench_materiality WHERE "publicationId" = '00000000-0000-4000-8000-000000000042' AND status = 'APPROVED';
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT count(*) FROM bench_practice_journal WHERE "firmId" = '11111111-1111-4111-8111-111111111111' AND "periodId" = '00000000-0000-4000-8000-000000000042' AND status = 'DRAFT';

CREATE INDEX ON bench_invoice_payment ("invoiceId");
CREATE INDEX ON bench_risk_clearance ("engagementId", "clearedAt" DESC);
CREATE INDEX ON bench_materiality ("publicationId", status);
CREATE INDEX ON bench_practice_journal ("firmId", "periodId", status);
ANALYZE bench_invoice_payment; ANALYZE bench_risk_clearance; ANALYZE bench_materiality; ANALYZE bench_practice_journal;

\echo '== AFTER'
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT sum(amount) FROM bench_invoice_payment WHERE "invoiceId" = '00000000-0000-4000-8000-000000000042';
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT * FROM bench_risk_clearance WHERE "engagementId" = '00000000-0000-4000-8000-000000000042' ORDER BY "clearedAt" DESC LIMIT 5;
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT id FROM bench_materiality WHERE "publicationId" = '00000000-0000-4000-8000-000000000042' AND status = 'APPROVED';
EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, SUMMARY ON) SELECT count(*) FROM bench_practice_journal WHERE "firmId" = '11111111-1111-4111-8111-111111111111' AND "periodId" = '00000000-0000-4000-8000-000000000042' AND status = 'DRAFT';
