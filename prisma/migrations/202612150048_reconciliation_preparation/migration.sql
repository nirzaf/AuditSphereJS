BEGIN;
-- CreateTable
CREATE TABLE "RetainedReconciliationPreparation" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "reconciliationId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reason" VARCHAR(4000) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "RetainedReconciliationPreparation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RetainedReconciliationPreparation_firmId_reconciliationId_key" ON "RetainedReconciliationPreparation"("firmId", "reconciliationId");

-- CreateIndex
CREATE UNIQUE INDEX "RetainedReconciliationPreparation_firmId_actorId_requestId_key" ON "RetainedReconciliationPreparation"("firmId", "actorId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "RetainedReconciliation_firmId_id_key" ON "RetainedReconciliation"("firmId", "id");

-- AddForeignKey
ALTER TABLE "RetainedReconciliationPreparation" ADD CONSTRAINT "RetainedReconciliationPreparation_firmId_reconciliationId_fkey" FOREIGN KEY ("firmId", "reconciliationId") REFERENCES "RetainedReconciliation"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "RetainedReconciliationPreparation" ADD CONSTRAINT retained_preparation_hash CHECK ("requestHash" ~ '^[a-fA-F0-9]{64}$');
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedReconciliationPreparation"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
