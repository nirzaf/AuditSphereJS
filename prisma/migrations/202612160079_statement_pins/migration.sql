CREATE TABLE "StatementPin" (
  id uuid PRIMARY KEY,
  "packageId" uuid NOT NULL REFERENCES "FinancialPackage"(id) ON DELETE RESTRICT,
  "layoutId" uuid NOT NULL REFERENCES "StatementLayout"(id) ON DELETE RESTRICT,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "sourceHash" char(64) NOT NULL CHECK ("sourceHash" ~ '^[a-f0-9]{64}$'),
  "layoutHash" char(64) NOT NULL CHECK ("layoutHash" ~ '^[a-f0-9]{64}$'),
  "snapshotHash" char(64) NOT NULL,
  "revisionHash" char(64) NOT NULL CHECK ("revisionHash" ~ '^[a-f0-9]{64}$'),
  "builderVersion" varchar(100) NOT NULL,
  "rendererVersion" varchar(100) NOT NULL,
  "displayPolicy" varchar(500) NOT NULL,
  snapshot bytea NOT NULL CHECK (octet_length(snapshot) BETWEEN 1 AND 8388608 AND encode(sha256(snapshot),'hex') = "snapshotHash"),
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("packageId","revisionHash")
);
CREATE INDEX "StatementPin_packageId_createdAt_id_idx" ON "StatementPin" ("packageId","createdAt",id);
CREATE TRIGGER retain_statement_pin BEFORE UPDATE OR DELETE OR TRUNCATE ON "StatementPin"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION verify_statement_pin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE draft jsonb := convert_from(NEW.snapshot,'UTF8')::jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT FROM "FinancialPackage" p JOIN "FinancialPackageBuild" b ON b."operationId" = p."operationId"
    JOIN "StatementLayout" l ON l."firmId" = b."firmId" AND l."clientId" = b."clientId"
    JOIN "PackageCashLineage" c ON c."packageId" = p.id
    WHERE p.id = NEW."packageId" AND p."statementSources" IS NOT NULL AND l.id = NEW."layoutId"
      AND l.status = 'PUBLISHED' AND l."layoutHash" = NEW."layoutHash" AND l."frameworkPolicy" = b.request->>'framework'
      AND (SELECT r.decision FROM "PackageCashReview" r WHERE r."packageId" = p.id ORDER BY r.sequence DESC LIMIT 1) = 'APPROVED'
      AND draft @> jsonb_build_object('status','UNAPPROVED_DRAFT','canPin',false,'manifest',jsonb_build_object(
        'packageId',p.id,'calculationHash',p."calculationHash",'layoutVersionId',l.id,'layoutHash',l."layoutHash",
        'builderVersion',NEW."builderVersion",'displayPolicy',NEW."displayPolicy",'noteSourceManifestHash',NEW."sourceHash"))
  ) THEN RAISE EXCEPTION 'invalid statement pin evidence'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER verify_statement_pin BEFORE INSERT ON "StatementPin" FOR EACH ROW EXECUTE FUNCTION verify_statement_pin();
