BEGIN;

CREATE OR REPLACE FUNCTION validate_perimeter_approval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  required integer;
  sid uuid := NEW."scopeId";
BEGIN
  PERFORM lock_current_perimeter(NEW."scopeId");
  IF NOT EXISTS (SELECT FROM "ConsolidationScope" s JOIN "GroupProfile" p ON p."groupId" = s."groupId"
    JOIN "GroupAcceptance" a ON a."profileId" = p.id AND a.stage = 'METHOD_OWNER_APPROVAL'
    WHERE s.id = NEW."scopeId" AND s."createdByUserId" <> NEW."actorId" AND a.id = NEW."acceptanceId"
      AND s.method = p.method AND s."reportingCurrency" = p.currency AND s.method IN ('FULLY_OWNED_SAME_CURRENCY','ASSET_TRANSFER_ELIMINATION_V1','ACQUISITION_NCI_V1','OWNERSHIP_CHANGE_V1','NESTED_GROUP_V1','CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1'))
    OR EXISTS (SELECT FROM "ConsolidationOwnership" WHERE "scopeId" = NEW."scopeId")
    THEN RAISE EXCEPTION 'Independent approved method required'; END IF;
  SELECT count(DISTINCT m."clientId") INTO required FROM "ConsolidationScope" s
    JOIN "ClientReportingPeriod" r ON r.id = s."periodId" JOIN "ConsolidationMember" m ON m."groupId" = s."groupId"
    WHERE s.id = NEW."scopeId" AND m."effectiveFrom" <= r."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= r."startDate");
  IF EXISTS (SELECT FROM "ConsolidationScope" WHERE id = sid AND method = 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1') THEN
    IF required = 0 OR required <> (SELECT count(*) FROM "ComponentPin" WHERE "scopeId" = sid)
      OR consolidation_period_misaligned(sid)
      OR NOT EXISTS (
        SELECT FROM "ConsolidationScope" s
        JOIN "ClientReportingPeriod" r ON r.id = s."periodId"
        JOIN "GroupAcceptance" a ON a.id = NEW."acceptanceId"
        JOIN "GroupProfile" g ON g.id = a."profileId"
        JOIN "ComponentPin" c ON c."scopeId" = s.id
        JOIN "ExternalPack" p ON p.id = c."packId"
        WHERE s.id = sid AND s."openingBasis" = 'INITIAL_CONSOLIDATION'
          AND s."translationRateType" = 'CLOSING' AND s."translationRateDate" = r."endDate"
          AND upper(g.framework) = upper(r.basis) AND p."reportingCurrency" <> s."reportingCurrency")
      OR EXISTS (
        SELECT FROM "ConsolidationScope" s
        JOIN "ClientReportingPeriod" r ON r.id = s."periodId"
        JOIN "ConsolidationMember" m ON m."groupId" = s."groupId"
        LEFT JOIN "ComponentPin" c ON c."scopeId" = s.id AND c."clientId" = m."clientId"
        LEFT JOIN "PinApproval" a ON a."componentId" = c.id
        LEFT JOIN "ExternalPack" p ON p.id = c."packId" AND p."scopeId" = s.id AND p."clientId" = m."clientId"
        LEFT JOIN "ComponentTranslation" t ON t."componentId" = c.id
        LEFT JOIN "TranslationReview" v ON v."componentId" = t."componentId" AND v.digest = t.digest
          AND v."actorId" <> t."createdByUserId"
        WHERE s.id = sid AND m."effectiveFrom" <= r."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= r."startDate")
          AND (m."controlMethod" <> 'CONTROLLED' OR m."ownershipPercent" <> 100 OR m."economicInterestPercent" <> 100
            OR m."effectiveFrom" > r."startDate" OR m."effectiveTo" < r."endDate" OR c."ownershipPercent" <> 100
            OR a."componentId" IS NULL OR p.id IS NULL OR p."packDigest" <> c."packageHash"
            OR (p."reportingCurrency" <> s."reportingCurrency" AND v."componentId" IS NULL)))
    THEN RAISE EXCEPTION 'Controlled aligned components and reviewed translations required'; END IF;
    RETURN NEW;
  END IF;
  IF required = 0 OR required <> (SELECT count(*) FROM "ComponentPin" c JOIN "PinApproval" a ON a."componentId" = c.id
    JOIN "ExternalPack" p ON p.id = c."packId" JOIN "ConsolidationScope" s ON s.id = c."scopeId"
    WHERE s.id = NEW."scopeId" AND p."reportingCurrency" = s."reportingCurrency")
    THEN RAISE EXCEPTION 'Approved components required'; END IF;
  RETURN NEW;
END;
$$;

-- Compare the complete multiset of foreign balances (including a non-zero
-- reserve) with the reviewed rows. A balanced substitution must still fail.
CREATE FUNCTION check_translated_run_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target text;
BEGIN
  SELECT "reportingCurrency" INTO target FROM "ConsolidationScope"
    WHERE id = NEW."scopeId" AND method = 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1';
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW."engineVersion" <> 'auditsphere.consolidation-engine.fx.v1' OR EXISTS (
    WITH reviewed AS (
      SELECT c.id::text AS component, t.digest::text AS digest, t."resultJson"::jsonb AS result
      FROM "ComponentPin" c JOIN "ComponentTranslation" t ON t."componentId" = c.id
      JOIN "TranslationReview" r ON r."componentId" = c.id AND r.digest = t.digest
      WHERE c."scopeId" = NEW."scopeId"
    ), expected AS (
      SELECT component, digest, l->>'id', l->>'taxonomyCode', l->>'translated', l->>'observationId', l->>'purpose', l->>'rate', l->>'rateDate'
      FROM reviewed CROSS JOIN LATERAL jsonb_array_elements(result->'lines') l
      UNION ALL
      SELECT component, digest, 'CTA:' || digest, 'CTA_RESERVE', result->>'closingReserve', result->>'closingObservationId',
        'CLOSING', result->>'closingRate', result->>'closingDate'
      FROM reviewed WHERE result->>'closingReserve' <> '0.000000'
    ), supplied AS (
      SELECT l->>'componentId', l#>>'{translation,digest}', l->>'sourceLineId', l->>'taxonomyCode', l->>'amount',
        l#>>'{translation,observationId}', l#>>'{translation,purpose}', l#>>'{translation,rate}', l#>>'{translation,rateDate}'
      FROM jsonb_array_elements(NEW.lines) l
      WHERE l ? 'translation' OR l->>'componentId' IN (SELECT component FROM reviewed)
    )
    (TABLE expected EXCEPT ALL TABLE supplied) UNION ALL (TABLE supplied EXCEPT ALL TABLE expected)
  ) OR EXISTS (SELECT FROM jsonb_array_elements(NEW.lines) l WHERE l->>'currency' IS DISTINCT FROM target
    OR (upper(l->>'taxonomyCode') = 'CTA_RESERVE' AND NOT (l ? 'translation')))
  THEN RAISE EXCEPTION 'Run lines must match the reviewed translation'; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_translated_run BEFORE INSERT ON "ConsolidationRun"
  FOR EACH ROW EXECUTE FUNCTION check_translated_run_lines();

COMMIT;
