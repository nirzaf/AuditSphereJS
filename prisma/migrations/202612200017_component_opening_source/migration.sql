BEGIN;
-- One pin per client and scope. Resolve only the exact approved run selected at roll-forward.
CREATE FUNCTION component_opening_source(pin_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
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
    AND t."resultJson"::jsonb->>'closingReserve' = '0.000000'
    AND EXISTS (SELECT FROM jsonb_array_elements(r.lines) line
      WHERE line->>'componentId' = previous.id::text AND line#>>'{translation,digest}' = t.digest);
$$;

-- Preserve existing signed payloads. Require the proof for all newly submitted successors.
CREATE FUNCTION guard_component_opening_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  payload jsonb := NEW."resultJson"::jsonb;
  source jsonb;
BEGIN
  IF EXISTS (SELECT FROM "ComponentPin" p JOIN "ConsolidationScope" s ON s.id = p."scopeId"
      WHERE p.id = NEW."componentId" AND s."priorScopeVersionId" IS NOT NULL) THEN
    source := component_opening_source(NEW."componentId");
    IF source IS NULL OR payload->'openingSource' IS DISTINCT FROM source THEN
      RAISE EXCEPTION 'Approved component opening source required';
    END IF;
  ELSIF payload ? 'openingSource' THEN
    RAISE EXCEPTION 'Initial translations cannot carry an opening source';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER component_opening_source_required BEFORE INSERT ON "ComponentTranslation"
  FOR EACH ROW EXECUTE FUNCTION guard_component_opening_source();
COMMIT;
