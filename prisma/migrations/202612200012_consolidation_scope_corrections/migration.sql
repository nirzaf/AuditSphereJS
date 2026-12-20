BEGIN;

ALTER TABLE "ConsolidationScope"
  ADD COLUMN "supersedesScopeVersionId" UUID,
  ADD COLUMN "supersedesComponentId" UUID,
  ADD CONSTRAINT "ConsolidationScope_supersedesScopeVersionId_fkey" FOREIGN KEY ("supersedesScopeVersionId")
    REFERENCES "ConsolidationScope"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "ConsolidationScope_supersedesComponentId_fkey" FOREIGN KEY ("supersedesComponentId")
    REFERENCES "ComponentPin"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT complete_consolidation_correction_source
    CHECK (("supersedesScopeVersionId" IS NULL) = ("supersedesComponentId" IS NULL));

CREATE FUNCTION validate_consolidation_correction_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.method <> 'FULLY_OWNED_SAME_CURRENCY' OR NEW."openingBasis" <> 'INITIAL_CONSOLIDATION'
    OR NOT EXISTS (
      SELECT FROM "ConsolidationScope" p
      JOIN "ComponentPin" c ON c."scopeId" = p.id AND c.id = NEW."supersedesComponentId"
      JOIN "PinApproval" a ON a."componentId" = c.id AND a."actorId" <> c."submittedByUserId"
      WHERE p.id = NEW."supersedesScopeVersionId" AND p."firmId" = NEW."firmId"
        AND p."groupId" = NEW."groupId" AND p."groupRevision" = NEW."groupRevision"
        AND p."clientId" = NEW."clientId" AND p."periodId" = NEW."periodId"
        AND p.method = NEW.method AND p."reportingCurrency" = NEW."reportingCurrency"
        AND p."openingBasis" = NEW."openingBasis" AND p.version < NEW.version
        AND c."packId" IS NOT NULL AND c."packageId" IS NULL AND c."ownershipPercent" = 100
    ) THEN RAISE EXCEPTION 'Invalid consolidation correction source'; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_consolidation_correction_source BEFORE INSERT ON "ConsolidationScope"
  FOR EACH ROW WHEN (NEW."supersedesScopeVersionId" IS NOT NULL) EXECUTE FUNCTION validate_consolidation_correction_source();

COMMIT;
