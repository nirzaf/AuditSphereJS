BEGIN;
CREATE TABLE "ComponentPin" (
  id uuid PRIMARY KEY,
  "packId" uuid NOT NULL REFERENCES "ExternalPack"(id) ON DELETE RESTRICT,
  "scopeId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "packageHash" char(64) NOT NULL,
  "submittedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "submittedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ComponentPin_packId_key" ON "ComponentPin" ("packId");
CREATE UNIQUE INDEX "ComponentPin_scopeId_clientId_key" ON "ComponentPin" ("scopeId","clientId");
CREATE TABLE "PinApproval" (
  "componentId" uuid PRIMARY KEY REFERENCES "ComponentPin"(id) ON DELETE RESTRICT,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "approvedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE FUNCTION validate_component_pin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'PinApproval' THEN
    SELECT "packId" INTO source_id FROM "ComponentPin"
      WHERE id = NEW."componentId" AND "submittedByUserId" <> NEW."actorId";
  ELSE
    SELECT id INTO source_id FROM "ExternalPack" WHERE id = NEW."packId"
      AND "scopeId" = NEW."scopeId" AND "clientId" = NEW."clientId" AND "packDigest" = NEW."packageHash";
  END IF;
  PERFORM f.id FROM "Firm" f JOIN "ExternalPack" p ON f.id = p."firmId" WHERE p.id = source_id FOR UPDATE OF f;
  IF NOT EXISTS (SELECT FROM "ExternalPack" p JOIN "ConsolidationScope" s ON s.id = p."scopeId"
    WHERE p.id = source_id AND s."groupRevision" = (SELECT 1 + count(*) FROM "ConsolidationMember" WHERE "groupId" = s."groupId")
      AND EXISTS (SELECT FROM "ExternalPackDecision" WHERE "packId" = source_id AND action = 'APPROVE')
      AND EXISTS (SELECT FROM "ExternalPackDecision" WHERE "packId" = source_id AND action = 'RECONCILE'))
    THEN RAISE EXCEPTION 'Component requires a current approved pack and independent review'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_pin BEFORE INSERT ON "ComponentPin" FOR EACH ROW EXECUTE FUNCTION validate_component_pin();
CREATE TRIGGER check_approval BEFORE INSERT ON "PinApproval" FOR EACH ROW EXECUTE FUNCTION validate_component_pin();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ComponentPin" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "PinApproval" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
