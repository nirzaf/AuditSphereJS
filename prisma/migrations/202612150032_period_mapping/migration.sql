BEGIN;
-- CreateTable
CREATE TABLE "PeriodMapping" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "decisionId" UUID NOT NULL,
    "allocationCount" INTEGER NOT NULL,
    "chartId" UUID NOT NULL,
    "taxonomyId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "generation" BIGINT NOT NULL,
    "baseMappingId" UUID,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewRevision" CHAR(64) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "PeriodMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PeriodMappingAllocation" (
    "mappingId" UUID NOT NULL,
    "sourceAccountCode" VARCHAR(100) NOT NULL,
    "destinationCode" VARCHAR(100) NOT NULL,
    "statementSection" VARCHAR(100) NOT NULL,
    "fraction" DECIMAL(7,6) NOT NULL,
    "rationale" VARCHAR(2000) NOT NULL,
    "auditArea" VARCHAR(100),
    "residualPolicy" TEXT NOT NULL DEFAULT 'LAST_DESTINATION',

    CONSTRAINT "PeriodMappingAllocation_pkey" PRIMARY KEY ("mappingId","sourceAccountCode","destinationCode")
);

-- CreateTable
CREATE TABLE "PeriodMappingReview" (
    "mappingId" UUID NOT NULL,
    "reviewedByUserId" UUID NOT NULL,
    "reviewedAt" TIMESTAMPTZ(6) NOT NULL,
    "reviewRevision" CHAR(64) NOT NULL,

    CONSTRAINT "PeriodMappingReview_pkey" PRIMARY KEY ("mappingId")
);

-- CreateIndex
CREATE UNIQUE INDEX "period_mapping_scope_key" ON "PeriodMapping"("firmId", "clientId", "engagementId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodMapping_firmId_engagementId_version_key" ON "PeriodMapping"("firmId", "engagementId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodMapping_firmId_createdByUserId_requestId_key" ON "PeriodMapping"("firmId", "createdByUserId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "period_selection_scope_key" ON "PeriodSourceDecision"("firmId", "clientId", "engagementId", "id");

-- AddForeignKey
ALTER TABLE "PeriodMapping" ADD CONSTRAINT "mapping_source_fk" FOREIGN KEY ("firmId", "clientId", "engagementId", "decisionId") REFERENCES "PeriodSourceDecision"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "PeriodMapping" ADD CONSTRAINT "mapping_chart_fk" FOREIGN KEY ("firmId", "clientId", "chartId") REFERENCES "ClientLedgerChart"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "PeriodMapping" ADD CONSTRAINT "mapping_taxonomy_fk" FOREIGN KEY ("firmId", "taxonomyId") REFERENCES "TaxonomyVersion"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "PeriodMapping" ADD CONSTRAINT "mapping_base_fk" FOREIGN KEY ("firmId", "clientId", "engagementId", "baseMappingId") REFERENCES "PeriodMapping"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "PeriodMapping" ADD CONSTRAINT "PeriodMapping_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodMappingAllocation" ADD CONSTRAINT "PeriodMappingAllocation_mappingId_fkey" FOREIGN KEY ("mappingId") REFERENCES "PeriodMapping"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodMappingReview" ADD CONSTRAINT "PeriodMappingReview_mappingId_fkey" FOREIGN KEY ("mappingId") REFERENCES "PeriodMapping"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodMappingReview" ADD CONSTRAINT "PeriodMappingReview_reviewedByUserId_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PeriodMapping" ADD CONSTRAINT mapping_version_shape CHECK (
  version > 0 AND generation > 0 AND "allocationCount" BETWEEN 1 AND 5000
  AND "requestHash" ~ '^[0-9a-f]{64}$' AND "reviewRevision" ~ '^[0-9a-f]{64}$'
);
ALTER TABLE "PeriodMappingAllocation" ADD CONSTRAINT mapping_allocation_shape CHECK (
  fraction > 0 AND fraction <= 1 AND btrim(rationale) <> '' AND "residualPolicy" = 'LAST_DESTINATION'
);
ALTER TABLE "PeriodMappingReview" ADD CONSTRAINT mapping_review_shape CHECK (
  "reviewRevision" ~ '^[0-9a-f]{64}$'
);

-- All rows must arrive with their parent. Once committed the exact count cannot grow.
CREATE FUNCTION check_mapping_snapshot() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  dataset uuid;
BEGIN
  SELECT s."datasetId" INTO STRICT dataset FROM "PeriodSourceDecision" s WHERE s.id = NEW."decisionId";
  IF NEW."baseMappingId" IS NOT NULL AND NOT EXISTS (
    SELECT FROM "PeriodMapping" b WHERE b.id = NEW."baseMappingId" AND b.version < NEW.version
      AND b."decisionId" = NEW."decisionId" AND b."chartId" = NEW."chartId" AND b."taxonomyId" = NEW."taxonomyId"
  ) THEN RAISE EXCEPTION 'Mapping lineage changed' USING ERRCODE = '23514'; END IF;
  IF (SELECT count(*) FROM "PeriodMappingAllocation" WHERE "mappingId" = NEW.id) <> NEW."allocationCount"
    OR EXISTS (
      SELECT FROM "PeriodMappingAllocation" a
      LEFT JOIN "TaxonomyLine" t ON t."taxonomyVersionId" = NEW."taxonomyId" AND t.code = a."destinationCode"
        AND t."statementSection" = a."statementSection"
      WHERE a."mappingId" = NEW.id AND t.id IS NULL
    ) OR EXISTS (
      SELECT FROM (SELECT "accountCode", sum(amount) AS balance FROM "PeriodDatasetRow"
        WHERE "datasetId" = dataset GROUP BY "accountCode") r
      FULL JOIN (SELECT "sourceAccountCode", sum(fraction) AS total FROM "PeriodMappingAllocation"
        WHERE "mappingId" = NEW.id GROUP BY "sourceAccountCode") a ON r."accountCode" = a."sourceAccountCode"
      WHERE r."accountCode" IS NULL OR (r.balance <> 0 AND a.total IS DISTINCT FROM 1)
    ) THEN RAISE EXCEPTION 'Incomplete or invalid mapping snapshot' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER complete_mapping AFTER INSERT ON "PeriodMapping"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_mapping_snapshot();

CREATE FUNCTION check_mapping_append() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (
    SELECT FROM (SELECT DISTINCT "mappingId" FROM inserted) i JOIN "PeriodMapping" m ON m.id = i."mappingId"
    WHERE m."allocationCount" < (SELECT count(*) FROM "PeriodMappingAllocation" a WHERE a."mappingId" = m.id)
  ) THEN RAISE EXCEPTION 'Mapping snapshot already complete' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER bound_mapping AFTER INSERT ON "PeriodMappingAllocation"
  REFERENCING NEW TABLE AS inserted FOR EACH STATEMENT EXECUTE FUNCTION check_mapping_append();

CREATE FUNCTION check_mapping_reviewer() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "PeriodMapping" m WHERE m.id = NEW."mappingId" AND m."createdByUserId" <> NEW."reviewedByUserId")
    THEN RAISE EXCEPTION 'Independent mapping reviewer required' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER independent_mapping BEFORE INSERT ON "PeriodMappingReview"
  FOR EACH ROW EXECUTE FUNCTION check_mapping_reviewer();
CREATE TRIGGER retain_mapping BEFORE UPDATE OR DELETE OR TRUNCATE ON "PeriodMapping"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_mapping_lines BEFORE UPDATE OR DELETE OR TRUNCATE ON "PeriodMappingAllocation"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_mapping_review BEFORE UPDATE OR DELETE OR TRUNCATE ON "PeriodMappingReview"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
