BEGIN;
-- AlterTable
ALTER TABLE "ComponentPin" ADD COLUMN     "currency" CHAR(3),
ADD COLUMN     "mappingVersion" UUID,
ADD COLUMN     "ownershipPercent" DECIMAL(9,6) NOT NULL DEFAULT 100,
ADD COLUMN     "packageId" UUID,
ADD COLUMN     "periodBasis" TEXT,
ADD COLUMN     "taxonomyVersion" TEXT,
ALTER COLUMN "packId" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "ComponentPin" ADD CONSTRAINT "ComponentPin_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "ConsolidationScope"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ComponentPin" ADD CONSTRAINT "ComponentPin_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ComponentPin" ADD CONSTRAINT "ComponentPin_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "FinancialPackage"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "ComponentPin" ADD CONSTRAINT component_source CHECK (
  ("packId" IS NOT NULL AND num_nonnulls("packageId","currency","periodBasis","taxonomyVersion","mappingVersion") = 0 AND "ownershipPercent" = 100)
  OR ("packId" IS NULL AND num_nonnulls("packageId","currency","periodBasis","taxonomyVersion","mappingVersion") = 5 AND "ownershipPercent" BETWEEN 0 AND 100)
);

-- Keep the required checks synchronized with reporting/package-validation.ts.
CREATE VIEW validated_component_packages WITH (security_invoker = true) AS
SELECT p.id AS "packageId", p."createdAt", p."calculationHash", p.currency, b."firmId", b."clientId",
  b."engagementId", c.name AS "clientLegalName", r.basis AS "periodBasis",
  t.name AS "taxonomyVersion", b."mappingId" AS "mappingVersion"
FROM "FinancialPackage" p
JOIN "FinancialPackageBuild" b ON b."operationId" = p."operationId"
JOIN background_operations o ON o.id = b."operationId" AND o.type = 'BuildFinancialPackage.v1' AND o.state = 'COMPLETED'
JOIN "Client" c ON c.id = b."clientId" AND c."firmId" = b."firmId"
JOIN "PeriodMapping" m ON m.id = b."mappingId" AND m."firmId" = b."firmId" AND m."engagementId" = b."engagementId" AND m."clientId" = b."clientId"
JOIN "TaxonomyVersion" t ON t.id = m."taxonomyId" AND t."firmId" = b."firmId"
JOIN "PeriodSourceDecision" d ON d.id = m."decisionId"
JOIN "ClientReportingPeriod" r ON r.id = d."periodId" AND r."clientId" = b."clientId"
WHERE p."supplementaryHash" IS NOT NULL AND o.result->>'id' = p.id::text AND o.result->>'calculationHash' = p."calculationHash"
AND CASE WHEN jsonb_typeof(p.validations) = 'array' THEN
  NOT EXISTS (SELECT FROM jsonb_array_elements(p.validations) v
    WHERE jsonb_typeof(v->'code') IS DISTINCT FROM 'string' OR jsonb_typeof(v->'passed') IS DISTINCT FROM 'boolean')
  AND NOT EXISTS (SELECT FROM unnest(ARRAY[
    'TB_BALANCED', 'MAPPING_COMPLETE', 'ADJUSTMENTS_REPRODUCIBLE', 'PACKAGE_BALANCED',
    'STATEMENT_CROSS_CAST', 'ACCOUNTING_EQUATION', 'EQUITY_ROLLFORWARD', 'EQUITY_PROFIT',
    'COMPARATIVE_CONSISTENCY', 'NOTE_TO_FACE_TOTALS', 'CASH_FLOW_SOURCE_LINEAGE'
  ]) expected(code) WHERE (SELECT count(*) <> 1 OR NOT bool_and(v->'passed' = 'true'::jsonb)
    FROM jsonb_array_elements(p.validations) v WHERE v->>'code' = expected.code))
ELSE false END;

CREATE OR REPLACE FUNCTION validate_component_pin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'PinApproval' THEN
    SELECT "packId" INTO source_id FROM "ComponentPin"
      WHERE id = NEW."componentId" AND "submittedByUserId" <> NEW."actorId";
    IF source_id IS NULL AND EXISTS (SELECT FROM "ComponentPin" WHERE id = NEW."componentId" AND "packageId" IS NOT NULL)
      THEN RAISE EXCEPTION 'Independent review of the exact package composition is required'; END IF;
  ELSIF NEW."packageId" IS NOT NULL THEN
    PERFORM lock_current_perimeter(NEW."scopeId");
    IF NOT EXISTS (SELECT FROM validated_component_packages p
      JOIN "ConsolidationScope" s ON s."firmId" = p."firmId" AND s.id = NEW."scopeId"
      JOIN "ClientReportingPeriod" r ON r.id = s."periodId"
      JOIN "ConsolidationMember" m ON m."groupId" = s."groupId" AND m."clientId" = p."clientId"
      WHERE p."packageId" = NEW."packageId" AND p."clientId" = NEW."clientId"
        AND p."calculationHash" = NEW."packageHash" AND p.currency = NEW.currency AND ((s."translationPolicyVersionId" IS NULL AND p.currency = s."reportingCurrency")
          OR EXISTS (SELECT FROM "CurrencyConfiguration" cfg JOIN "CurrencyApproval" a ON a."configurationId" = cfg.id
            WHERE cfg.id = s."translationPolicyVersionId" AND cfg."firmId" = s."firmId"
            AND p.currency IN (cfg."functionalCurrency", cfg."presentationCurrency")))
        AND p."periodBasis" = NEW."periodBasis" AND p."taxonomyVersion" = NEW."taxonomyVersion"
        AND p."mappingVersion" = NEW."mappingVersion"
        AND (NEW."ownershipPercent" = 100 OR s.method IN ('ACQUISITION_NCI_V1','OWNERSHIP_CHANGE_V1','ASSET_TRANSFER_ELIMINATION_V1','NESTED_GROUP_V1','FOREIGN_CURRENCY_RESERVE_V1'))
        AND m."effectiveFrom" <= r."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= r."startDate"))
      THEN RAISE EXCEPTION 'Current validated member package required'; END IF;
    RETURN NEW;
  ELSE
    SELECT id INTO source_id FROM "ExternalPack" WHERE id = NEW."packId"
      AND "scopeId" = NEW."scopeId" AND "clientId" = NEW."clientId" AND "packDigest" = NEW."packageHash";
  END IF;
  PERFORM f.id FROM "Firm" f JOIN "ExternalPack" p ON f.id = p."firmId" WHERE p.id = source_id FOR UPDATE OF f;
  IF NOT EXISTS (SELECT FROM "ExternalPack" p JOIN "ConsolidationScope" s ON s.id = p."scopeId"
    WHERE p.id = source_id AND s."groupRevision" = (SELECT 1 + count(*) FROM "ConsolidationMember" WHERE "groupId" = s."groupId")
      AND EXISTS (SELECT FROM "ExternalPackDecision" WHERE "packId" = source_id AND action = 'APPROVE')
      AND EXISTS (SELECT FROM "ExternalPackDecision" WHERE "packId" = source_id AND action = 'RECONCILE'))
    THEN RAISE EXCEPTION 'Component requires a current approved pack and independent review'; END IF;
  RETURN NEW;
END;
$$;
COMMIT;
