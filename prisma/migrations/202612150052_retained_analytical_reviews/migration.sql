BEGIN;
-- CreateTable
CREATE TABLE "RetainedAnalyticalReview" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "comparisonPeriodId" UUID,
    "inputGeneration" BIGINT NOT NULL,
    "area" VARCHAR(100) NOT NULL,
    "measure" TEXT NOT NULL,
    "currentAmount" DECIMAL(19,6) NOT NULL,
    "priorAmount" DECIMAL(19,6) NOT NULL,
    "budgetAmount" DECIMAL(19,6),
    "ratio" DECIMAL(19,6),
    "currency" CHAR(3) NOT NULL,
    "denominatorBasis" TEXT NOT NULL,
    "formulaVersion" TEXT NOT NULL,
    "movementFlags" TEXT NOT NULL,
    "seasonalityExplanation" TEXT NOT NULL,
    "inputSnapshotJson" TEXT NOT NULL,
    "inputHash" VARCHAR(64) NOT NULL,
    "explanation" TEXT NOT NULL,
    "reviewConclusion" TEXT NOT NULL,
    "status" VARCHAR(100) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "reviewedByUserId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "reviewedAt" TIMESTAMPTZ(6),

    CONSTRAINT "RetainedAnalyticalReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RetainedAnalyticalReview_firmId_engagementId_periodId_idx" ON "RetainedAnalyticalReview"("firmId", "engagementId", "periodId");

-- AddForeignKey
ALTER TABLE "RetainedAnalyticalReview" ADD CONSTRAINT "RetainedAnalyticalReview_firmId_clientId_engagementId_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RetainedAnalyticalReview" ADD CONSTRAINT "RetainedAnalyticalReview_firmId_clientId_periodId_fkey" FOREIGN KEY ("firmId", "clientId", "periodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RetainedAnalyticalReview" ADD CONSTRAINT "RetainedAnalyticalReview_firmId_clientId_comparisonPeriodI_fkey" FOREIGN KEY ("firmId", "clientId", "comparisonPeriodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "RetainedAnalyticalReview" ADD CONSTRAINT analytical_generation CHECK ("inputGeneration" BETWEEN 0 AND 9007199254740991);
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "RetainedAnalyticalReview"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
