BEGIN;
-- Called only for scopes with an internal package. Keep the original external checks intact.
CREATE FUNCTION internal_perimeter_current(sid uuid, acceptance uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT FROM "ConsolidationScope" s
    JOIN "ClientReportingPeriod" r ON r.id = s."periodId"
    JOIN "GroupAcceptance" ga ON ga.id = acceptance AND ga.stage = 'METHOD_OWNER_APPROVAL'
    JOIN "GroupProfile" g ON g.id = ga."profileId" AND g."groupId" = s."groupId"
      AND g."firmId" = s."firmId" AND g.method = s.method AND g.currency = s."reportingCurrency"
    WHERE s.id = sid AND s.method = 'FULLY_OWNED_SAME_CURRENCY' AND NOT consolidation_period_misaligned(sid)
      AND NOT EXISTS (
        SELECT FROM "ConsolidationMember" m
        LEFT JOIN "ComponentPin" c ON c."scopeId" = sid AND c."clientId" = m."clientId"
        LEFT JOIN "PinApproval" a ON a."componentId" = c.id
        LEFT JOIN "ExternalPack" e ON e.id = c."packId"
        LEFT JOIN validated_component_packages p ON p."packageId" = c."packageId"
        WHERE m."groupId" = s."groupId" AND m."effectiveFrom" <= r."endDate"
          AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= r."startDate")
          AND (m."controlMethod" <> 'CONTROLLED' OR m."ownershipPercent" <> 100 OR m."economicInterestPercent" <> 100
            OR m."effectiveFrom" > r."startDate" OR m."effectiveTo" < r."endDate" OR c."ownershipPercent" <> 100
            OR a."componentId" IS NULL OR a."actorId" = c."submittedByUserId"
            OR (c."packId" IS NOT NULL AND (e."reportingCurrency" IS DISTINCT FROM s."reportingCurrency"
              OR upper(e.framework) IS DISTINCT FROM upper(g.framework) OR e."packDigest" IS DISTINCT FROM c."packageHash"))
            OR (c."packageId" IS NOT NULL AND (p."calculationHash" IS DISTINCT FROM c."packageHash"
              OR p.currency IS DISTINCT FROM s."reportingCurrency" OR upper(p.framework) IS DISTINCT FROM upper(g.framework)
              OR a."partnerDecisionId" IS NULL OR a."partnerDecisionId" IS DISTINCT FROM
                (SELECT id FROM "PackageDecision" WHERE "packageId" = c."packageId" ORDER BY sequence DESC LIMIT 1)
              OR (SELECT "compositionId" FROM "PackageDecision" WHERE id = a."partnerDecisionId") IS DISTINCT FROM
                (SELECT x.id FROM "StatementComposition" x JOIN "StatementPin" sp ON sp.id = x."pinId"
                 WHERE sp."packageId" = c."packageId" ORDER BY x."selectedAt" DESC, x.id DESC LIMIT 1)))))
  );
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

-- Recheck both the current chain and exact signed allocations at run creation and approval.
CREATE FUNCTION check_internal_run_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sid uuid;
DECLARE supplied_lines jsonb;
BEGIN
  IF TG_TABLE_NAME = 'RunApproval' THEN
    SELECT "scopeId", lines INTO sid, supplied_lines FROM "ConsolidationRun" WHERE id = NEW."runId";
  ELSE
    sid := NEW."scopeId";
    supplied_lines := NEW.lines;
  END IF;
  IF NOT EXISTS (SELECT FROM "ComponentPin" WHERE "scopeId" = sid AND "packageId" IS NOT NULL) THEN RETURN NEW; END IF;
  PERFORM lock_current_perimeter(sid);
  IF NOT internal_perimeter_current(sid, (SELECT "acceptanceId" FROM "PerimeterApproval" WHERE "scopeId" = sid))
    OR EXISTS (
      WITH internal AS (
        SELECT c.id::text AS component, c."packageId", c."packageHash", a."partnerDecisionId", p.lines
        FROM "ComponentPin" c JOIN "PinApproval" a ON a."componentId" = c.id
        JOIN "FinancialPackage" p ON p.id = c."packageId" WHERE c."scopeId" = sid
      ), expected AS (
        SELECT component, "packageHash"::text, 'PACKAGE:' || "packageId" || ':' || "partnerDecisionId" || ':' || n,
          l->>'destinationCode', l->>'amount', l->>'currency'
        FROM internal CROSS JOIN LATERAL jsonb_array_elements(lines) WITH ORDINALITY AS line(l,n)
      ), supplied AS (
        SELECT l->>'componentId', l->>'packageHash', l->>'sourceLineId', l->>'taxonomyCode', l->>'amount', l->>'currency'
        FROM jsonb_array_elements(supplied_lines) l
        WHERE l->>'componentId' IN (SELECT component FROM internal) OR l->>'sourceLineId' LIKE 'PACKAGE:%'
      )
      (TABLE expected EXCEPT ALL TABLE supplied) UNION ALL (TABLE supplied EXCEPT ALL TABLE expected)
    ) THEN RAISE EXCEPTION 'Run must reproduce the reviewed internal package lines'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_internal_run BEFORE INSERT ON "ConsolidationRun"
  FOR EACH ROW EXECUTE FUNCTION check_internal_run_lines();
CREATE TRIGGER check_internal_run_approval BEFORE INSERT ON "RunApproval"
  FOR EACH ROW EXECUTE FUNCTION check_internal_run_lines();
COMMIT;
