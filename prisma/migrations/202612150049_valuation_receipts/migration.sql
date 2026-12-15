BEGIN;
-- CreateTable
CREATE TABLE "RetainedValuationPreparation" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "reconciliationId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "evidenceId" UUID NOT NULL,
    "reason" VARCHAR(4000) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "RetainedValuationPreparation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RetainedValuationPreparation_firmId_actorId_requestId_key" ON "RetainedValuationPreparation"("firmId", "actorId", "requestId");

-- AddForeignKey
ALTER TABLE "RetainedValuationPreparation" ADD CONSTRAINT "RetainedValuationPreparation_firmId_reconciliationId_fkey" FOREIGN KEY ("firmId", "reconciliationId") REFERENCES "RetainedReconciliation"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "RetainedValuationPreparation" ADD CONSTRAINT retained_valuation_scope
  CHECK ("requestHash" ~ '^[a-fA-F0-9]{64}$' AND kind IN ('ECL', 'INVENTORY'));
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedValuationPreparation"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
