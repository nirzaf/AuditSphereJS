BEGIN;

CREATE OR REPLACE FUNCTION validate_consolidation_correction_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.method <> 'FULLY_OWNED_SAME_CURRENCY' OR NEW."openingBasis" <> 'INITIAL_CONSOLIDATION'
    OR NOT EXISTS (
      SELECT FROM "ConsolidationScope" p
      JOIN "ComponentPin" c ON c."scopeId" = p.id AND c.id = NEW."supersedesComponentId"
      JOIN "PinApproval" a ON a."componentId" = c.id AND a."actorId" <> c."submittedByUserId"
      LEFT JOIN "PerimeterApproval" pa ON pa."scopeId" = p.id
      WHERE p.id = NEW."supersedesScopeVersionId" AND p."firmId" = NEW."firmId"
        AND p."groupId" = NEW."groupId" AND p."groupRevision" = NEW."groupRevision"
        AND p."clientId" = NEW."clientId" AND p."periodId" = NEW."periodId"
        AND p.method = NEW.method AND p."reportingCurrency" = NEW."reportingCurrency"
        AND p."openingBasis" = NEW."openingBasis" AND p.version < NEW.version
        AND c."ownershipPercent" = 100
        AND ((c."packId" IS NOT NULL AND c."packageId" IS NULL)
          OR (c."packageId" IS NOT NULL AND c."packId" IS NULL
            AND a."partnerDecisionId" IS NOT NULL AND pa."acceptanceId" IS NOT NULL
            AND internal_perimeter_current(p.id, pa."acceptanceId")))
    ) THEN RAISE EXCEPTION 'Invalid consolidation correction source'; END IF;
  RETURN NEW;
END;
$$;

-- Provenance alone does not make the predecessor's internal package a new submission.
CREATE FUNCTION require_new_internal_correction_package() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT FROM "ConsolidationScope" s
    JOIN "ComponentPin" prior ON prior.id = s."supersedesComponentId" AND prior."scopeId" = s."supersedesScopeVersionId"
    WHERE s.id = NEW."scopeId" AND prior."packageId" = NEW."packageId"
  ) THEN RAISE EXCEPTION 'A correction requires a separately reviewed replacement package'; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_correction_internal_package BEFORE INSERT ON "ComponentPin"
  FOR EACH ROW WHEN (NEW."packageId" IS NOT NULL) EXECUTE FUNCTION require_new_internal_correction_package();

COMMIT;
