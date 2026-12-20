BEGIN;

CREATE TABLE "ComponentTranslation" (
  "componentId" UUID PRIMARY KEY REFERENCES "PinApproval"("componentId") ON DELETE RESTRICT,
  "resultJson" TEXT NOT NULL,
  digest CHAR(64) NOT NULL,
  "createdByUserId" UUID NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (digest = encode(sha256(convert_to("resultJson", 'UTF8')), 'hex'))
);

CREATE TABLE "TranslationReview" (
  "componentId" UUID PRIMARY KEY REFERENCES "ComponentTranslation"("componentId") ON DELETE RESTRICT,
  digest CHAR(64) NOT NULL,
  "actorId" UUID NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "approvedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE FUNCTION guard_component_translation() RETURNS trigger LANGUAGE plpgsql AS $$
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
      AND s.method = 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1' AND s."openingBasis" = 'INITIAL_CONSOLIDATION'
      AND payload->>'version' = 'INITIAL_EXTERNAL_TRANSLATION_V1'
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

CREATE TRIGGER validate_translation BEFORE INSERT ON "ComponentTranslation"
  FOR EACH ROW EXECUTE FUNCTION guard_component_translation();
CREATE TRIGGER validate_translation BEFORE INSERT ON "TranslationReview"
  FOR EACH ROW EXECUTE FUNCTION guard_component_translation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ComponentTranslation"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "TranslationReview"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

COMMIT;
