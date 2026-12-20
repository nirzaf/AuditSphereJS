BEGIN;
ALTER TABLE "ConsolidationScope"
  DROP CONSTRAINT "ConsolidationScope_openingBasis_check",
  ADD COLUMN "priorScopeVersionId" UUID,
  ADD COLUMN "openingRunHash" CHAR(64),
  ADD CONSTRAINT "ConsolidationScope_priorScopeVersionId_openingRunHash_fkey"
    FOREIGN KEY ("priorScopeVersionId", "openingRunHash") REFERENCES "ConsolidationRun" ("scopeId", "runHash")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT valid_opening_basis CHECK (
    ("openingBasis" = 'INITIAL_CONSOLIDATION' AND "priorScopeVersionId" IS NULL AND "openingRunHash" IS NULL)
    OR ("openingBasis" = 'APPROVED_PRIOR_SCOPE' AND method = 'FULLY_OWNED_SAME_CURRENCY'
      AND "priorScopeVersionId" IS NOT NULL AND "openingRunHash" IS NOT NULL)
  );

CREATE FUNCTION validate_domestic_opening() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM "ConsolidationScope" p
      JOIN "PerimeterApproval" a ON a."scopeId" = p.id
      JOIN "ClientReportingPeriod" before_period ON before_period.id = p."periodId"
      JOIN "ClientReportingPeriod" after_period ON after_period.id = NEW."periodId"
      JOIN LATERAL (SELECT id, "runHash" FROM "ConsolidationRun" WHERE "scopeId" = p.id
        ORDER BY "createdAt" DESC, id DESC LIMIT 1) r ON r."runHash" = NEW."openingRunHash"
      JOIN "RunApproval" ra ON ra."runId" = r.id
    WHERE p.id = NEW."priorScopeVersionId" AND p."firmId" = NEW."firmId"
      AND p."groupId" = NEW."groupId" AND p."groupRevision" = NEW."groupRevision"
      AND p."clientId" = NEW."clientId" AND p.method = NEW.method
      AND p."reportingCurrency" = NEW."reportingCurrency"
      AND before_period.basis = after_period.basis AND before_period."endDate" + 1 = after_period."startDate"
  ) THEN RAISE EXCEPTION 'An approved adjacent domestic opening run is required'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_domestic_opening BEFORE INSERT ON "ConsolidationScope"
  FOR EACH ROW WHEN (NEW."priorScopeVersionId" IS NOT NULL) EXECUTE FUNCTION validate_domestic_opening();

CREATE FUNCTION validate_opening_manifest() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM "ConsolidationScope" s WHERE s.id = NEW."scopeId" AND s."priorScopeVersionId" IS NOT NULL
    AND (NEW."engineVersion" <> 'auditsphere.consolidation-engine.opening.v1'
      OR split_part(NEW."inputManifest", E'\n', 6) <> 'PRIOR|' || s."priorScopeVersionId"::text || '|' || s."openingRunHash"))
    THEN RAISE EXCEPTION 'Run manifest must bind the approved opening'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_opening_manifest BEFORE INSERT ON "ConsolidationRun"
  FOR EACH ROW EXECUTE FUNCTION validate_opening_manifest();
COMMIT;
