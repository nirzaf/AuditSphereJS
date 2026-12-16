BEGIN;
CREATE TABLE "StatementRender" (
  id uuid PRIMARY KEY,
  "pinId" uuid NOT NULL REFERENCES "StatementPin"(id) ON DELETE RESTRICT,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  format varchar(4) NOT NULL CHECK (format = 'pdf'),
  identity jsonb NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  state varchar(10) NOT NULL DEFAULT 'QUEUED',
  bytes bytea, digest char(64), provenance jsonb,
  CHECK ((state IN ('QUEUED','FAILED') AND bytes IS NULL AND digest IS NULL AND provenance IS NULL) OR
    (state = 'COMPLETED' AND bytes IS NOT NULL AND digest IS NOT NULL AND provenance IS NOT NULL
     AND octet_length(bytes) BETWEEN 8 AND 20000000 AND substring(bytes FROM 1 FOR 5) = convert_to('%PDF-','UTF8')
     AND encode(sha256(bytes),'hex') = digest AND jsonb_typeof(provenance) = 'object'))
);
CREATE INDEX "StatementRender_state_createdAt_idx" ON "StatementRender"(state,"createdAt");
CREATE UNIQUE INDEX active_statement_render ON "StatementRender"("pinId",format) WHERE state <> 'FAILED';
CREATE TABLE "StatementArtifact" (
  "renderId" uuid PRIMARY KEY REFERENCES "StatementRender"(id) ON DELETE RESTRICT,
  "pinId" uuid NOT NULL REFERENCES "StatementPin"(id) ON DELETE RESTRICT,
  format varchar(4) NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("pinId",format)
);
CREATE FUNCTION guard_statement_render() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'QUEUED' OR NOT EXISTS (
      SELECT FROM "StatementPin" p JOIN "FinancialPackage" f ON f.id = p."packageId"
      WHERE p.id = NEW."pinId" AND p."rendererVersion" = 'auditspherejs.statement-pdf.v1'
        AND NEW.identity @> jsonb_build_object('rendererVersion',p."rendererVersion",'snapshotHash',p."snapshotHash",'packageId',f.id,
          'packageCalculationHash',f."calculationHash",'layoutId',p."layoutId",'layoutHash',p."layoutHash",'sourceHash',p."sourceHash")
    ) THEN RAISE EXCEPTION 'Invalid statement render source'; END IF;
  ELSIF OLD.state <> 'QUEUED' OR NEW.state NOT IN ('COMPLETED','FAILED') OR
    (NEW.id,NEW."pinId",NEW."actorId",NEW.format,NEW.identity,NEW."createdAt") IS DISTINCT FROM
    (OLD.id,OLD."pinId",OLD."actorId",OLD.format,OLD.identity,OLD."createdAt")
    THEN RAISE EXCEPTION 'Invalid statement render transition';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_statement_render BEFORE INSERT OR UPDATE ON "StatementRender"
  FOR EACH ROW EXECUTE FUNCTION guard_statement_render();
CREATE TRIGGER retain_statement_render BEFORE DELETE OR TRUNCATE ON "StatementRender"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE FUNCTION guard_statement_artifact() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "StatementRender" WHERE id = NEW."renderId" AND "pinId" = NEW."pinId"
    AND format = NEW.format AND state = 'COMPLETED') THEN RAISE EXCEPTION 'Unverified statement artifact'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_statement_artifact BEFORE INSERT ON "StatementArtifact"
  FOR EACH ROW EXECUTE FUNCTION guard_statement_artifact();
CREATE TRIGGER retain_statement_artifact BEFORE UPDATE OR DELETE OR TRUNCATE ON "StatementArtifact"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE VIEW pending_statement_snapshots AS
  SELECT r.id, p.snapshot FROM "StatementRender" r JOIN "StatementPin" p ON p.id = r."pinId" WHERE r.state = 'QUEUED';
COMMIT;
