-- Indexes for query paths that had no supporting index (evidence: docs/evidence/PERF-01/handoff.md).
-- All four tables are append-mostly and small at go-live, so plain CREATE INDEX inside the
-- migration transaction is acceptable; on a large production table use CREATE INDEX CONCURRENTLY
-- in a separately reviewed migration instead.

-- governance/lifecycle.ts gate and commercial/proposals.ts: latest clearances per engagement.
CREATE INDEX "RiskClearance_engagementId_clearedAt_idx" ON "RiskClearance"("engagementId", "clearedAt" DESC);

-- practice/invoices.ts: payment totals and counts per invoice when recording or voiding.
CREATE INDEX "InvoicePayment_invoiceId_idx" ON "InvoicePayment"("invoiceId");

-- fieldwork/service.ts: approved assessments that cite a superseded balance publication.
CREATE INDEX "MaterialityAssessment_publicationId_status_idx" ON "MaterialityAssessment"("publicationId", "status");

-- practice/ledger.ts: draft journals remaining in a period before it closes.
CREATE INDEX "PracticeJournal_firmId_periodId_status_idx" ON "PracticeJournal"("firmId", "periodId", "status");
