BEGIN;
ALTER TABLE "PlanningReceipt" DROP CONSTRAINT "PlanningReceipt_action_check",
  ADD CONSTRAINT "PlanningReceipt_action_check" CHECK (action IN ('CALCULATE_MATERIALITY','ROUND_MATERIALITY','APPROVE_MATERIALITY'));

ALTER TABLE "MaterialityAssessment"
  ALTER COLUMN "publicationId" DROP NOT NULL,
  ADD COLUMN "periodMappingId" uuid,
  ADD COLUMN "mappingVersion" integer,
  ADD COLUMN "datasetId" uuid,
  ADD COLUMN "datasetDigest" char(64),
  ADD COLUMN "explicitContext" boolean,
  ADD COLUMN "benchmarkRationale" varchar(4000),
  ADD COLUMN "qualitativeConsiderations" varchar(4000),
  ADD CONSTRAINT materiality_period_mapping_scope_fk FOREIGN KEY ("firmId","clientId","engagementId","periodMappingId")
    REFERENCES "PeriodMapping" ("firmId","clientId","engagementId",id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT materiality_mapping_review_fk FOREIGN KEY ("periodMappingId")
    REFERENCES "PeriodMappingReview" ("mappingId") ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT materiality_source_choice CHECK (
    ("publicationId" IS NOT NULL AND num_nonnulls("periodMappingId","mappingVersion","datasetId","datasetDigest",
      "explicitContext","benchmarkRationale","qualitativeConsiderations") = 0)
    OR ("publicationId" IS NULL AND "periodMappingId" IS NOT NULL AND "mappingVersion" IS NOT NULL
      AND "datasetId" IS NOT NULL AND "datasetDigest" IS NOT NULL AND "explicitContext" IS NOT NULL
      AND "benchmarkRationale" IS NOT NULL AND length(btrim("benchmarkRationale")) > 0
      AND "rawPlanningMateriality" IS NOT NULL AND "normalizationAdjustments" IS NULL AND "destinationCode" IS NULL
      AND "calculatedBy" IS DISTINCT FROM "approvedBy" AND "sadThreshold" > 0
      AND "sadThreshold" <= "tolerableError" AND "tolerableError" <= "planningMateriality"
      AND ("roundedFromId" IS NOT NULL OR "rawPlanningMateriality" = "planningMateriality")));

CREATE FUNCTION verify_period_materiality() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."periodMappingId" IS NOT NULL OR OLD."periodMappingId" IS NOT NULL) THEN
    IF OLD.status <> 'DRAFT' OR NEW.status <> 'APPROVED' OR
       (to_jsonb(NEW) - ARRAY['status','approvedAt','approvedBy']) IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['status','approvedAt','approvedBy']) THEN
      RAISE EXCEPTION 'Period materiality inputs are immutable';
    END IF;
  ELSIF TG_OP = 'INSERT' AND NEW."periodMappingId" IS NOT NULL THEN
    IF NEW.status <> 'DRAFT' OR NOT EXISTS (
      SELECT FROM "PeriodMapping" m JOIN "PeriodSourceDecision" s ON s.id = m."decisionId"
        JOIN "PeriodDataset" d ON d.id = s."datasetId"
      WHERE m.id = NEW."periodMappingId" AND m.version = NEW."mappingVersion"
        AND m."taxonomyId" = NEW."taxonomyVersionId" AND d.id = NEW."datasetId"
        AND d."normalizedDatasetDigest" = NEW."datasetDigest" AND d.currency = NEW.currency
        AND s."sourceIdentityHash" = NEW."datasetDigest" AND d."importState" = 'SEALED'
    ) THEN RAISE EXCEPTION 'Period materiality must cite the exact reviewed source'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER materiality_period_lineage BEFORE INSERT OR UPDATE ON "MaterialityAssessment"
FOR EACH ROW EXECUTE FUNCTION verify_period_materiality();
COMMIT;
