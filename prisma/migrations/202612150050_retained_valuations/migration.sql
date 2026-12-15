BEGIN;
-- CreateTable
CREATE TABLE "RetainedValuation" (
    "proposedJournalId" UUID,
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "reconciliationId" UUID NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "status" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL,
    "inputGeneration" BIGINT NOT NULL,
    "reconciliationSourceHash" VARCHAR(64) NOT NULL,
    "assumptionsHash" VARCHAR(64) NOT NULL,
    "method" VARCHAR(100) NOT NULL,
    "methodologyVersion" VARCHAR(100) NOT NULL,
    "asOfDate" DATE NOT NULL,
    "eligibleExposure" DECIMAL(19,6),
    "probabilityOfDefault" DECIMAL(19,6),
    "lossGivenDefault" DECIMAL(19,6),
    "managementOverlay" DECIMAL(19,6),
    "managementExpectedLoss" DECIMAL(19,6),
    "quantity" DECIMAL(19,6),
    "unitCost" DECIMAL(19,6),
    "nrvPerUnit" DECIMAL(19,6),
    "obsolescenceReserve" DECIMAL(19,6),
    "bookedAmount" DECIMAL(19,6) NOT NULL,
    "calculatedAmount" DECIMAL(19,6) NOT NULL,
    "difference" DECIMAL(19,6) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "reviewedByUserId" UUID,
    "reviewedAt" TIMESTAMPTZ(6),

    CONSTRAINT "RetainedValuation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RetainedValuation_firmId_reconciliationId_kind_idx" ON "RetainedValuation"("firmId", "reconciliationId", "kind");

-- AddForeignKey
ALTER TABLE "RetainedValuation" ADD CONSTRAINT "RetainedValuation_firmId_reconciliationId_fkey" FOREIGN KEY ("firmId", "reconciliationId") REFERENCES "RetainedReconciliation"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "RetainedValuation" ADD CONSTRAINT retained_valuation_shape CHECK (
  version > 0 AND "inputGeneration" BETWEEN 0 AND 9007199254740991 AND (
    (kind = 'ECL' AND num_nonnulls("eligibleExposure", "probabilityOfDefault", "lossGivenDefault", "managementOverlay", "managementExpectedLoss") = 5
      AND num_nonnulls(quantity, "unitCost", "nrvPerUnit", "obsolescenceReserve") = 0) OR
    (kind = 'INVENTORY' AND method = 'LOWER_COST_NRV_V1'
      AND num_nonnulls("eligibleExposure", "probabilityOfDefault", "lossGivenDefault", "managementOverlay", "managementExpectedLoss") = 0
      AND num_nonnulls(quantity, "unitCost", "nrvPerUnit", "obsolescenceReserve") = 4)
  )
);
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedValuation"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
