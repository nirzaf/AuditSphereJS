-- A foreign component keeps its translation reserve from one approved period to the next.
-- Until now the next period could start only when every reserve was exactly zero.
BEGIN;
-- Every foreign component of the prior scope has an independently reviewed translation.
CREATE FUNCTION reviewed_translation_opening(sid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT count(*) > 0 AND bool_and(coalesce(
    t."resultJson"::jsonb ? 'closingReserve' AND v.digest = t.digest, false))
  FROM "ConsolidationScope" s JOIN "ComponentPin" c ON c."scopeId" = s.id
    JOIN "ExternalPack" e ON e.id = c."packId" AND e."reportingCurrency" <> s."reportingCurrency"
    LEFT JOIN "ComponentTranslation" t ON t."componentId" = c.id
    LEFT JOIN "TranslationReview" v ON v."componentId" = c.id
  WHERE s.id = sid AND s.method = 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1';
$$;

CREATE OR REPLACE FUNCTION validate_domestic_opening() RETURNS trigger LANGUAGE plpgsql AS $$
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
      AND (p.method = 'FULLY_OWNED_SAME_CURRENCY' OR (
        before_period.currency = after_period.currency AND p."translationPolicyVersionId" = NEW."translationPolicyVersionId"
        AND reviewed_translation_opening(p.id)))
      AND before_period.basis = after_period.basis AND before_period."endDate" + 1 = after_period."startDate"
  ) THEN
    IF NEW.method = 'FULLY_OWNED_SAME_CURRENCY' THEN
      RAISE EXCEPTION 'An approved adjacent domestic opening run is required';
    END IF;
    RAISE EXCEPTION 'An approved adjacent opening run is required with reviewed foreign translations';
  END IF;
  RETURN NEW;
END;
$$;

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
        WHERE s.id = sid AND (s."openingBasis" = 'INITIAL_CONSOLIDATION' OR reviewed_translation_opening(s."priorScopeVersionId"))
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
  IF EXISTS (SELECT FROM "ComponentPin" WHERE "scopeId" = sid AND "packageId" IS NOT NULL) THEN
    IF required = 0 OR NOT internal_perimeter_current(sid, NEW."acceptanceId")
      THEN RAISE EXCEPTION 'Approved current internal components required'; END IF;
    RETURN NEW;
  END IF;
  IF required = 0 OR required <> (SELECT count(*) FROM "ComponentPin" c JOIN "PinApproval" a ON a."componentId" = c.id
    JOIN "ExternalPack" p ON p.id = c."packId" JOIN "ConsolidationScope" s ON s.id = c."scopeId"
    WHERE s.id = NEW."scopeId" AND p."reportingCurrency" = s."reportingCurrency")
    THEN RAISE EXCEPTION 'Approved components required'; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION guard_component_translation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  payload jsonb;
  reviewer boolean := TG_TABLE_NAME = 'TranslationReview';
  uid uuid;
BEGIN
  IF reviewer THEN
    uid := NEW."actorId";
    SELECT t."resultJson"::jsonb INTO payload FROM "ComponentTranslation" t
      WHERE t."componentId" = NEW."componentId" AND t.digest = NEW.digest AND t."createdByUserId" <> uid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Independent review of the exact translation required'; END IF;
  ELSE
    uid := NEW."createdByUserId";
    payload := NEW."resultJson"::jsonb;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "ComponentPin" p
    JOIN "ConsolidationScope" s ON s.id = p."scopeId"
    JOIN "ExternalPack" e ON e.id = p."packId" AND e."scopeId" = s.id AND e."clientId" = p."clientId"
    JOIN "ConsolidationGrant" g ON g."groupId" = s."groupId" AND g."firmId" = s."firmId" AND g."userId" = uid
    JOIN "User" u ON u.id = uid AND u.active
    WHERE p.id = NEW."componentId" AND p."packageHash" = e."packDigest"
      AND g."grantedAt" <= now() AND (g."expiresAt" IS NULL OR g."expiresAt" > now())
      AND NOT EXISTS (SELECT FROM "ConsolidationRevocation" r WHERE r."grantId" = g.id)
      AND ((g.role = 'MANAGE' AND u.role IN ('APPROVER','REVIEWER')) OR
           (NOT reviewer AND g.role = 'PREPARE' AND u.role IN ('PREPARER','APPROVER','REVIEWER')))
      AND NOT EXISTS (SELECT FROM "PerimeterApproval" a WHERE a."scopeId" = s.id)
      AND s."groupRevision" = 1 + (SELECT count(*) FROM "ConsolidationMember" m WHERE m."groupId" = s."groupId")
      AND s.method = 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1'
      AND ((s."openingBasis" = 'INITIAL_CONSOLIDATION' AND payload->>'version' = 'INITIAL_EXTERNAL_TRANSLATION_V1'
          AND payload->>'openingReserve' = '0.000000')
        OR (s."openingBasis" = 'APPROVED_PRIOR_SCOPE' AND payload->>'openingRunHash' = s."openingRunHash"
          AND reviewed_translation_opening(s."priorScopeVersionId")
          -- A zero reserve keeps the earlier version. Any other reserve must be the one carried from the prior period.
          AND CASE payload->>'version'
            WHEN 'ZERO_OPENING_TRANSLATION_V1' THEN payload->>'openingReserve' = '0.000000'
            WHEN 'CARRIED_OPENING_TRANSLATION_V1' THEN payload->>'openingReserve' <> '0.000000'
              AND payload->>'openingReserve' = payload#>>'{openingSource,closingReserve}'
            ELSE false END))
      AND payload->>'scopeId' = s.id::text AND payload->>'componentId' = p.id::text
      AND payload->>'groupRevision' = s."groupRevision"::text
      AND payload->>'packId' = e.id::text AND payload->>'packDigest' = e."packDigest"
      AND payload->>'policyId' = s."translationPolicyVersionId"::text
      AND payload->>'setId' = s."exchangeRateSetVersionId"::text
      AND payload->>'fromCurrency' = e."reportingCurrency" AND payload->>'toCurrency' = s."reportingCurrency"
      AND jsonb_array_length(payload->'lines') = jsonb_array_length(e.lines)
      AND payload->>'functionalTotal' = '0.000000' AND payload->>'translatedTotal' = '0.000000'
  ) THEN RAISE EXCEPTION 'Current authorized component translation required'; END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION component_opening_source(pin_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('scopeId', prior.id, 'componentId', previous.id,
    'digest', t.digest, 'closingReserve', t."resultJson"::jsonb->>'closingReserve')
  FROM "ComponentPin" pin
  JOIN "ExternalPack" pack ON pack.id = pin."packId"
  JOIN "ConsolidationScope" s ON s.id = pin."scopeId"
  JOIN "ConsolidationScope" prior ON prior.id = s."priorScopeVersionId"
    AND prior."firmId" = s."firmId" AND prior."groupId" = s."groupId"
  JOIN "ConsolidationRun" r ON r."scopeId" = prior.id AND r."runHash" = s."openingRunHash"
  JOIN "RunApproval" approved ON approved."runId" = r.id
  JOIN "ComponentPin" previous ON previous."scopeId" = prior.id AND previous."clientId" = pin."clientId"
  JOIN "ComponentTranslation" t ON t."componentId" = previous.id
  JOIN "TranslationReview" review ON review."componentId" = previous.id AND review.digest = t.digest
  WHERE pin.id = pin_id AND t."resultJson"::jsonb->>'fromCurrency' = pack."reportingCurrency"
    AND t."resultJson"::jsonb->>'toCurrency' = s."reportingCurrency"
    AND EXISTS (SELECT FROM jsonb_array_elements(r.lines) line
      WHERE line->>'componentId' = previous.id::text AND line#>>'{translation,digest}' = t.digest);
$$;

-- No function calls the zero-only check any more.
DROP FUNCTION zero_translation_opening(uuid);
COMMIT;
