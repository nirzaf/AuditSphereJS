BEGIN;
-- CreateTable
CREATE TABLE "RetainedJournalRisk" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "transactionId" UUID NOT NULL,
    "ruleCode" VARCHAR(100) NOT NULL,
    "reason" TEXT NOT NULL,
    "score" DECIMAL(19,6) NOT NULL,
    "selectedForTesting" BOOLEAN NOT NULL,
    "managementExplanation" TEXT NOT NULL,
    "corroborationReference" TEXT NOT NULL,
    "status" VARCHAR(100) NOT NULL,
    "disposition" TEXT NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "createdByUserId" UUID,
    "reviewedByUserId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "reviewedAt" TIMESTAMPTZ(6),

    CONSTRAINT "RetainedJournalRisk_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RetainedJournalRisk_batchId_transactionId_idx" ON "RetainedJournalRisk"("batchId", "transactionId");

-- AddForeignKey
ALTER TABLE "RetainedJournalRisk" ADD CONSTRAINT "RetainedJournalRisk_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ClientLedgerBatch"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedJournalRisk"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
