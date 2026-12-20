BEGIN;

-- The opening trigger independently checks adjacency, approval and the current run.
-- Correction provenance also requires the *same* opening as the replaced scope.
CREATE OR REPLACE FUNCTION validate_consolidation_correction_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.method NOT IN ('FULLY_OWNED_SAME_CURRENCY', 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1') OR NEW."openingBasis" NOT IN ('INITIAL_CONSOLIDATION', 'APPROVED_PRIOR_SCOPE')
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
        AND p."priorScopeVersionId" IS NOT DISTINCT FROM NEW."priorScopeVersionId"
        AND p."openingRunHash" IS NOT DISTINCT FROM NEW."openingRunHash"
        AND c."ownershipPercent" = 100
        AND (NEW.method = 'FULLY_OWNED_SAME_CURRENCY' OR (
          pa."acceptanceId" IS NOT NULL AND c."packId" IS NOT NULL
          AND p."translationPolicyVersionId" = NEW."translationPolicyVersionId"
          AND p."exchangeRateSetVersionId" = NEW."exchangeRateSetVersionId"
          AND p."translationRateDate" = NEW."translationRateDate"
          AND p."translationRateType" = NEW."translationRateType"
        ))
        AND ((c."packId" IS NOT NULL AND c."packageId" IS NULL)
          OR (c."packageId" IS NOT NULL AND c."packId" IS NULL
            AND a."partnerDecisionId" IS NOT NULL AND pa."acceptanceId" IS NOT NULL
            AND internal_perimeter_current(p.id, pa."acceptanceId")))
    ) THEN RAISE EXCEPTION 'Invalid consolidation correction source'; END IF;
  RETURN NEW;
END;
$$;

COMMIT;
