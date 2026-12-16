BEGIN;
CREATE TABLE "StatementComposition" (
  id uuid PRIMARY KEY,
  "pinId" uuid NOT NULL UNIQUE REFERENCES "StatementPin"(id) ON DELETE RESTRICT,
  "manifestDigest" char(64) NOT NULL,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "selectedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Artifact receipts and completed renders are immutable and unique per pin and format.
CREATE FUNCTION guard_statement_composition() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE manifest text;
BEGIN
  SELECT format('{"Version":"statement-composition.v1","PresentationRevisionId":"%s","PackageCalculationHash":"%s","Formats":[%s]}',
    p.id, f."calculationHash",
    string_agg(format('{"Format":"%s","ArtifactId":"%s","ArtifactSha256Hex":"%s"}', a.format, r.id, r.digest),
      ',' ORDER BY required.position))
  INTO manifest FROM "StatementPin" p JOIN "FinancialPackage" f ON f.id = p."packageId"
  JOIN "StatementArtifact" a ON a."pinId" = p.id
  JOIN "StatementRender" r ON r.id = a."renderId" AND r.state = 'COMPLETED'
  JOIN (VALUES ('pdf',1),('docx',2),('xlsx',3)) required(kind,position) ON required.kind = a.format
  WHERE p.id = NEW."pinId" AND p."predecessorId" IS NOT NULL
    AND (a.format <> 'pdf' OR a."promotedFrom" = p."predecessorId")
  GROUP BY p.id, f."calculationHash" HAVING count(*) = 3;
  IF manifest IS NULL OR encode(sha256(convert_to(manifest,'UTF8')),'hex') <> NEW."manifestDigest"
    THEN RAISE EXCEPTION 'Invalid statement composition' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_statement_composition BEFORE INSERT ON "StatementComposition"
  FOR EACH ROW EXECUTE FUNCTION guard_statement_composition();
CREATE TRIGGER retain_statement_composition BEFORE UPDATE OR DELETE OR TRUNCATE ON "StatementComposition"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
