BEGIN;
-- CreateTable
CREATE TABLE "RetainedReconciliationItem" (
    "id" UUID NOT NULL,
    "reconciliationId" UUID NOT NULL,
    "stableItemId" VARCHAR(200) NOT NULL,
    "signedAmount" DECIMAL(19,6) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "itemDate" DATE,
    "reason" VARCHAR(4000) NOT NULL,
    "evidenceReference" VARCHAR(4000) NOT NULL,
    "disposition" VARCHAR(100) NOT NULL,
    "dateBasis" VARCHAR(100) NOT NULL,
    "agingBucket" VARCHAR(100) NOT NULL,
    "isCredit" BOOLEAN NOT NULL,
    "settlementDate" DATE,
    "settlementReference" VARCHAR(4000) NOT NULL,
    "linkedJournalId" UUID,
    "linkedJournalRevision" BIGINT,

    CONSTRAINT "RetainedReconciliationItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RetainedReconciliationItem_reconciliationId_id_idx" ON "RetainedReconciliationItem"("reconciliationId", "id");

-- AddForeignKey
ALTER TABLE "RetainedReconciliationItem" ADD CONSTRAINT "RetainedReconciliationItem_reconciliationId_fkey" FOREIGN KEY ("reconciliationId") REFERENCES "RetainedReconciliation"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedReconciliationItem"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
