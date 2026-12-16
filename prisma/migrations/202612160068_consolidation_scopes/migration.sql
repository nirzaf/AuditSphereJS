BEGIN;
ALTER TABLE "ConsolidationGrant" DROP CONSTRAINT "ConsolidationGrant_check";
ALTER TABLE "ConsolidationGrant" ADD CONSTRAINT "ConsolidationGrant_check"
  CHECK (role IN ('READ','PREPARE','MANAGE') AND "expiresAt" > "grantedAt");
-- CreateTable
CREATE TABLE "ConsolidationScope" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "groupRevision" INTEGER NOT NULL,
    "clientId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "reportingCurrency" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "openingBasis" TEXT NOT NULL,
    "exchangeRateSetVersionId" UUID,
    "translationPolicyVersionId" UUID,
    "translationRateDate" DATE,
    "translationRateType" TEXT NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsolidationScope_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConsolidationScope_groupId_periodId_version_key" ON "ConsolidationScope"("groupId", "periodId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ConsolidationScope_firmId_groupId_id_key" ON "ConsolidationScope"("firmId", "groupId", "id");

-- AddForeignKey
ALTER TABLE "ConsolidationScope" ADD CONSTRAINT "ConsolidationScope_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationScope" ADD CONSTRAINT "ConsolidationScope_firmId_groupId_fkey" FOREIGN KEY ("firmId", "groupId") REFERENCES "ConsolidationGroup"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationScope" ADD CONSTRAINT "ConsolidationScope_firmId_clientId_periodId_fkey" FOREIGN KEY ("firmId", "clientId", "periodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ConsolidationScope" ADD CONSTRAINT "ConsolidationScope_exchangeRateSetVersionId_fkey" FOREIGN KEY ("exchangeRateSetVersionId") REFERENCES "CurrencyApproval"("configurationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsolidationScope" ADD CONSTRAINT "ConsolidationScope_translationPolicyVersionId_fkey" FOREIGN KEY ("translationPolicyVersionId") REFERENCES "CurrencyApproval"("configurationId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ConsolidationScope"
  ADD CHECK ("groupRevision" > 1 AND version > 0 AND "reportingCurrency" ~ '^[A-Z]{3}$'),
  ADD CHECK ("openingBasis" = 'INITIAL_CONSOLIDATION'),
  ADD CHECK ((method = 'FULLY_OWNED_SAME_CURRENCY' AND "exchangeRateSetVersionId" IS NULL
    AND "translationPolicyVersionId" IS NULL AND "translationRateDate" IS NULL AND "translationRateType" = '')
    OR (method = 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1' AND "exchangeRateSetVersionId" IS NOT NULL
    AND "translationPolicyVersionId" IS NOT NULL AND "translationRateDate" IS NOT NULL
    AND "translationRateType" IN ('CLOSING', 'AVERAGE', 'HISTORICAL')));

CREATE FUNCTION check_consolidation_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."groupRevision" <> (SELECT 1 + count(*) FROM "ConsolidationMember" WHERE "groupId" = NEW."groupId")
     OR NOT EXISTS (
       SELECT FROM "ClientReportingPeriod" p JOIN "ConsolidationMember" m
         ON m."firmId" = p."firmId" AND m."clientId" = p."clientId"
       WHERE p.id = NEW."periodId" AND p."firmId" = NEW."firmId" AND m."groupId" = NEW."groupId"
         AND p."startDate" > DATE '0001-01-01' AND p."startDate" <= p."endDate"
         AND m."effectiveFrom" <= p."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= p."startDate")
     ) THEN RAISE EXCEPTION 'Ineligible consolidation perimeter'; END IF;
  IF NEW."exchangeRateSetVersionId" IS NOT NULL AND (
    NOT EXISTS (SELECT FROM "CurrencyConfiguration" WHERE id = NEW."exchangeRateSetVersionId"
      AND "firmId" = NEW."firmId" AND kind = 'SET')
    OR NOT EXISTS (SELECT FROM "CurrencyConfiguration" WHERE id = NEW."translationPolicyVersionId"
      AND "firmId" = NEW."firmId" AND kind = 'POLICY' AND "presentationCurrency" = NEW."reportingCurrency")
  ) THEN RAISE EXCEPTION 'Invalid consolidation currency basis'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER validate_scope BEFORE INSERT ON "ConsolidationScope" FOR EACH ROW EXECUTE FUNCTION check_consolidation_scope();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ConsolidationScope" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
