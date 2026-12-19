BEGIN;
-- AC-36 / M3-08: reject a component whose reporting period or accounting basis does not align
-- with the consolidation scope period. The view appends the reporting period identity and dates
-- (from the PeriodMapping -> PeriodSourceDecision -> ClientReportingPeriod chain) and the build's
-- framework; the existing 11 columns keep their names, order and types so readers are unchanged.
CREATE OR REPLACE VIEW validated_component_packages WITH (security_invoker = true) AS
SELECT p.id AS "packageId", p."createdAt", p."calculationHash", p.currency, b."firmId", b."clientId",
  b."engagementId", c.name AS "clientLegalName", r.basis AS "periodBasis",
  t.name AS "taxonomyVersion", b."mappingId" AS "mappingVersion",
  r.id AS "periodId", to_char(r."startDate", 'YYYY-MM-DD') AS "periodStart",
  to_char(r."endDate", 'YYYY-MM-DD') AS "periodEnd", b.request->>'framework' AS "framework"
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

-- True when any pinned component's period assets do not align with its scope reporting period.
CREATE OR REPLACE FUNCTION consolidation_period_misaligned(target_scope uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
    FROM "ComponentPin" c
    JOIN "ConsolidationScope" s ON s.id = c."scopeId"
    JOIN "ClientReportingPeriod" r ON r.id = s."periodId"
    LEFT JOIN "ExternalPack" e ON e.id = c."packId"
    LEFT JOIN validated_component_packages v ON v."packageId" = c."packageId"
    WHERE c."scopeId" = target_scope
      AND (
        (e.id IS NOT NULL AND (
          e."periodStart" <> r."startDate" OR e."periodEnd" <> r."endDate"
          OR upper(e.framework) <> upper(r.basis)))
        OR (v."packageId" IS NOT NULL AND (
          v."periodStart" <> to_char(r."startDate", 'YYYY-MM-DD')
          OR v."periodEnd" <> to_char(r."endDate", 'YYYY-MM-DD')
          OR upper(v."periodBasis") <> upper(r.basis)))
      )
  );
$$;

-- Pin acceptance is now gated on the exact reporting period dates and accounting basis. The
-- existing checks and their messages are preserved; incompatible periods get the dedicated reason.
CREATE OR REPLACE FUNCTION validate_component_pin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source_id uuid;
DECLARE target_package uuid;
DECLARE target_scope uuid;
BEGIN
  IF TG_TABLE_NAME = 'PinApproval' THEN
    SELECT "packId", "packageId", "scopeId" INTO source_id, target_package, target_scope
      FROM "ComponentPin" WHERE id = NEW."componentId" AND "submittedByUserId" <> NEW."actorId";
    IF source_id IS NULL AND EXISTS (SELECT FROM "ComponentPin" WHERE id = NEW."componentId" AND "packageId" IS NOT NULL)
      THEN RAISE EXCEPTION 'Independent review of the exact package composition is required'; END IF;
  ELSIF NEW."packageId" IS NOT NULL THEN
    target_package := NEW."packageId";
    target_scope := NEW."scopeId";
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
  ELSE
    SELECT id INTO source_id FROM "ExternalPack" WHERE id = NEW."packId"
      AND "scopeId" = NEW."scopeId" AND "clientId" = NEW."clientId" AND "packDigest" = NEW."packageHash";
    target_scope := NEW."scopeId";
  END IF;

  IF source_id IS NOT NULL THEN
    PERFORM f.id FROM "Firm" f JOIN "ExternalPack" p ON f.id = p."firmId" WHERE p.id = source_id FOR UPDATE OF f;
    IF NOT EXISTS (SELECT FROM "ExternalPack" p JOIN "ConsolidationScope" s ON s.id = p."scopeId"
      WHERE p.id = source_id AND s."groupRevision" = (SELECT 1 + count(*) FROM "ConsolidationMember" WHERE "groupId" = s."groupId")
        AND EXISTS (SELECT FROM "ExternalPackDecision" WHERE "packId" = source_id AND action = 'APPROVE')
        AND EXISTS (SELECT FROM "ExternalPackDecision" WHERE "packId" = source_id AND action = 'RECONCILE'))
      THEN RAISE EXCEPTION 'Component requires a current approved pack and independent review'; END IF;
    IF NOT EXISTS (SELECT FROM "ExternalPack" p JOIN "ConsolidationScope" s ON s.id = p."scopeId"
      JOIN "ClientReportingPeriod" r ON r.id = s."periodId"
      WHERE p.id = source_id AND p."periodStart" = r."startDate" AND p."periodEnd" = r."endDate"
        AND upper(p.framework) = upper(r.basis))
      THEN RAISE EXCEPTION 'Incompatible component period: the external pack period and framework must match the consolidation period dates and accounting basis'; END IF;
    RETURN NEW;
  END IF;

  IF target_package IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM validated_component_packages p
      JOIN "ConsolidationScope" s ON s."firmId" = p."firmId" AND s.id = target_scope
      JOIN "ClientReportingPeriod" r ON r.id = s."periodId"
      WHERE p."packageId" = target_package
        AND p."periodStart" = to_char(r."startDate", 'YYYY-MM-DD')
        AND p."periodEnd" = to_char(r."endDate", 'YYYY-MM-DD')
        AND upper(p."periodBasis") = upper(r.basis))
      THEN RAISE EXCEPTION 'Incompatible component period: the validated package period must match the consolidation period dates and accounting basis'; END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Component requires a current approved pack and independent review';
END;
$$;

-- A run is the last gate before group journals/reports. Recheck already-pinned legacy rows too.
CREATE OR REPLACE FUNCTION validate_consolidation_run() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sid uuid;
BEGIN
  IF TG_TABLE_NAME = 'RunApproval' THEN
    SELECT "scopeId" INTO sid FROM "ConsolidationRun" WHERE id = NEW."runId" AND "createdByUserId" <> NEW."actorId";
    IF sid IS NULL THEN RAISE EXCEPTION 'Independent run approval required'; END IF;
  ELSE
    sid := NEW."scopeId";
    IF EXISTS (SELECT FROM jsonb_array_elements(NEW.lines) l WHERE
      coalesce(l->>'amount','') !~ '^-?[0-9]{1,13}[.][0-9]{6}$' OR coalesce(btrim(l->>'taxonomyCode'),'') = '')
      OR (SELECT sum((l->>'amount')::numeric) FROM jsonb_array_elements(NEW.lines) l) <> 0
      THEN RAISE EXCEPTION 'Unbalanced run'; END IF;
  END IF;
  PERFORM lock_current_perimeter(sid);
  IF NOT EXISTS (SELECT FROM "PerimeterApproval" WHERE "scopeId" = sid)
    OR EXISTS (SELECT FROM "IntercompanyMatch" m WHERE m."scopeId" = sid AND m."matchMode" = 'GROUPED'
      AND NOT EXISTS (SELECT FROM "MatchApproval" a WHERE a."matchId" = m.id))
    THEN RAISE EXCEPTION 'Run requires approved perimeter and complete matching'; END IF;
  IF consolidation_period_misaligned(sid) THEN
    RAISE EXCEPTION 'Incompatible component period: every pinned component must match the consolidation period dates and accounting basis';
  END IF;
  RETURN NEW;
END;
$$;
COMMIT;
