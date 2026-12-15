BEGIN;
-- CreateTable
CREATE TABLE "RetainedPeriodTask" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "engagementId" UUID,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "assigneeUserId" UUID,
    "dueDate" DATE,
    "phase" TEXT NOT NULL,
    "mappingVersionId" UUID,
    "fsliCode" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "completedAt" TIMESTAMPTZ(6),

    CONSTRAINT "RetainedPeriodTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetainedPbcRequest" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "objective" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "area" TEXT NOT NULL,
    "clientOwnerUserId" UUID NOT NULL,
    "firmOwnerUserId" UUID NOT NULL,
    "reviewerUserId" UUID NOT NULL,
    "dueDate" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "revision" BIGINT NOT NULL,
    "acceptedByUserId" UUID,
    "acceptedAt" TIMESTAMPTZ(6),
    "latestAcceptanceReceiptId" UUID,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "RetainedPbcRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetainedReconciliation" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "bookId" UUID,
    "area" TEXT NOT NULL,
    "trialBalanceDatasetId" UUID,
    "importBatchId" UUID,
    "accountSelection" TEXT NOT NULL,
    "asOfDate" DATE NOT NULL,
    "agingBasis" TEXT NOT NULL,
    "agingBucketRuleVersion" TEXT NOT NULL,
    "sourceTotal" DECIMAL(19,6) NOT NULL,
    "glTotal" DECIMAL(19,6) NOT NULL,
    "residual" DECIMAL(19,6) NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "revision" BIGINT NOT NULL,
    "supersedesReconciliationId" UUID,
    "inputGeneration" BIGINT NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "reviewedByUserId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "reviewedAt" TIMESTAMPTZ(6),

    CONSTRAINT "RetainedReconciliation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetainedReconciliationProof" (
    "id" UUID NOT NULL,
    "reconciliationId" UUID NOT NULL,
    "formulaVersion" TEXT NOT NULL,
    "sourceTotal" DECIMAL(19,6) NOT NULL,
    "glTotal" DECIMAL(19,6) NOT NULL,
    "itemsSignedTotal" DECIMAL(19,6) NOT NULL,
    "residual" DECIMAL(19,6) NOT NULL,
    "isReconciled" BOOLEAN NOT NULL,
    "itemCount" INTEGER NOT NULL,
    "itemManifestDigest" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "inputGeneration" BIGINT NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "RetainedReconciliationProof_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RetainedPeriodTask_periodId_id_idx" ON "RetainedPeriodTask"("periodId", "id");

-- CreateIndex
CREATE INDEX "RetainedPbcRequest_clientId_periodStart_periodEnd_id_idx" ON "RetainedPbcRequest"("clientId", "periodStart", "periodEnd", "id");

-- CreateIndex
CREATE INDEX "RetainedReconciliation_periodId_id_idx" ON "RetainedReconciliation"("periodId", "id");

-- CreateIndex
CREATE INDEX "RetainedReconciliationProof_reconciliationId_createdAt_id_idx" ON "RetainedReconciliationProof"("reconciliationId", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "RetainedPeriodTask" ADD CONSTRAINT "RetainedPeriodTask_firmId_clientId_periodId_fkey" FOREIGN KEY ("firmId", "clientId", "periodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RetainedPeriodTask" ADD CONSTRAINT "RetainedPeriodTask_firmId_clientId_engagementId_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RetainedPbcRequest" ADD CONSTRAINT "RetainedPbcRequest_firmId_clientId_engagementId_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RetainedReconciliation" ADD CONSTRAINT "RetainedReconciliation_firmId_clientId_periodId_fkey" FOREIGN KEY ("firmId", "clientId", "periodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RetainedReconciliation" ADD CONSTRAINT "RetainedReconciliation_firmId_clientId_engagementId_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RetainedReconciliationProof" ADD CONSTRAINT "RetainedReconciliationProof_reconciliationId_fkey" FOREIGN KEY ("reconciliationId") REFERENCES "RetainedReconciliation"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "RetainedPbcRequest" ADD CONSTRAINT retained_pbc_range CHECK ("periodStart" <= "periodEnd" AND revision >= 0);
ALTER TABLE "RetainedReconciliation" ADD CONSTRAINT retained_revision CHECK (revision >= 0 AND "inputGeneration" >= 0);
ALTER TABLE "RetainedReconciliationProof" ADD CONSTRAINT retained_proof_count CHECK ("itemCount" >= 0 AND "inputGeneration" >= 0);
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedPbcRequest" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedPeriodTask" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedReconciliation" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedReconciliationProof" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
