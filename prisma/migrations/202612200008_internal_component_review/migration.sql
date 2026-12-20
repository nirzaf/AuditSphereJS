BEGIN;

-- The partner decision identifies one immutable review chain and sealed composition.
ALTER TABLE "PinApproval" ADD COLUMN "partnerDecisionId" uuid
  REFERENCES "PackageDecision"(id) ON UPDATE NO ACTION ON DELETE RESTRICT;

CREATE FUNCTION validate_internal_component_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sid uuid;
BEGIN
  SELECT "scopeId" INTO sid FROM "ComponentPin" WHERE id = NEW."componentId";
  PERFORM lock_current_perimeter(sid);
  IF NOT EXISTS (
    SELECT FROM "ComponentPin" c
    JOIN "ConsolidationScope" s ON s.id = c."scopeId"
    JOIN "ClientReportingPeriod" r ON r.id = s."periodId"
    JOIN validated_component_packages p ON p."firmId" = s."firmId" AND p."packageId" = c."packageId"
    JOIN LATERAL (SELECT x.id FROM "StatementComposition" x JOIN "StatementPin" sp ON sp.id = x."pinId"
      WHERE sp."packageId" = c."packageId" ORDER BY x."selectedAt" DESC, x.id DESC LIMIT 1) composition ON true
    JOIN LATERAL (SELECT * FROM "PackageDecision" WHERE "packageId" = c."packageId"
      ORDER BY sequence DESC LIMIT 1) partner ON partner."compositionId" = composition.id
    JOIN LATERAL (SELECT * FROM "PackageDecision" WHERE "compositionId" = composition.id AND stage = 'ACCOUNTING_REVIEW'
      ORDER BY sequence DESC LIMIT 1) accounting ON accounting."packageId" = c."packageId"
    JOIN LATERAL (SELECT * FROM "PackageDecision" WHERE "compositionId" = composition.id AND stage = 'MANAGEMENT_APPROVAL'
      ORDER BY sequence DESC LIMIT 1) management ON management."packageId" = c."packageId"
    WHERE c.id = NEW."componentId" AND c."submittedByUserId" <> NEW."actorId"
      AND c."packId" IS NULL AND c."ownershipPercent" = 100 AND s.method = 'FULLY_OWNED_SAME_CURRENCY'
      AND NOT EXISTS (SELECT FROM "PerimeterApproval" WHERE "scopeId" = s.id)
      AND p."clientId" = c."clientId" AND p.currency = c.currency AND c.currency = s."reportingCurrency"
      AND p."calculationHash" = c."packageHash" AND p."taxonomyVersion" = c."taxonomyVersion"
      AND p."mappingVersion" = c."mappingVersion" AND p."periodBasis" = c."periodBasis"
      AND p."periodStart" = to_char(r."startDate", 'YYYY-MM-DD') AND p."periodEnd" = to_char(r."endDate", 'YYYY-MM-DD')
      AND upper(p."periodBasis") = upper(r.basis)
      AND partner.id = NEW."partnerDecisionId" AND partner.stage = 'PARTNER_APPROVAL'
      AND partner.decision = 'APPROVED' AND accounting.decision = 'APPROVED' AND management.decision = 'APPROVED'
      AND management.sequence < accounting.sequence AND accounting.sequence < partner.sequence
      AND accounting."actorId" <> partner."actorId" AND accounting."evidenceMode" = 'SIGNED_IN'
      AND partner."evidenceMode" = 'SIGNED_IN'
  ) THEN RAISE EXCEPTION 'Independent review of the exact package composition is required'; END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER check_approval BEFORE INSERT ON "PinApproval"
  FOR EACH ROW WHEN (NEW."partnerDecisionId" IS NULL) EXECUTE FUNCTION validate_component_pin();
CREATE TRIGGER check_internal_approval BEFORE INSERT ON "PinApproval"
  FOR EACH ROW WHEN (NEW."partnerDecisionId" IS NOT NULL) EXECUTE FUNCTION validate_internal_component_review();

-- Matching still consumes only reviewed external sources until internal execution supports replay.
CREATE FUNCTION restrict_internal_matches() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM "ComponentPin" WHERE "scopeId" = NEW."scopeId" AND "packageId" IS NOT NULL
    AND "clientId" IN (NEW."sellerClientId", NEW."buyerClientId"))
    THEN RAISE EXCEPTION 'Internal component matching is unavailable'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_internal_match BEFORE INSERT ON "IntercompanyMatch"
  FOR EACH ROW WHEN (NOT NEW."outsidePerimeterReview") EXECUTE FUNCTION restrict_internal_matches();
COMMIT;
