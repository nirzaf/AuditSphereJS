BEGIN;
ALTER TABLE "StatementRender"
  DROP CONSTRAINT "StatementRender_format_check",
  DROP CONSTRAINT "StatementRender_check",
  ADD CONSTRAINT "StatementRender_format_check" CHECK (format IN ('pdf','xlsx','docx')),
  ADD CONSTRAINT "StatementRender_check" CHECK ((state IN ('QUEUED','FAILED') AND bytes IS NULL AND digest IS NULL AND provenance IS NULL) OR
    (state = 'COMPLETED' AND bytes IS NOT NULL AND digest IS NOT NULL AND provenance IS NOT NULL
     AND octet_length(bytes) BETWEEN 8 AND 20000000 AND
       ((format = 'pdf' AND substring(bytes FROM 1 FOR 5) = convert_to('%PDF-','UTF8')) OR
        (format IN ('xlsx','docx') AND substring(bytes FROM 1 FOR 4) = decode('504b0304','hex')))
     AND encode(sha256(bytes),'hex') = digest AND jsonb_typeof(provenance) = 'object'));
CREATE OR REPLACE FUNCTION guard_statement_render() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'QUEUED' OR NOT EXISTS (
      SELECT FROM "StatementPin" p JOIN "FinancialPackage" f ON f.id = p."packageId"
      WHERE p.id = NEW."pinId" AND
        (p."rendererVersion" = 'auditspherejs.statement-office.v1' OR
         (p."rendererVersion" = 'auditspherejs.statement-pdf-xlsx.v1' AND NEW.format IN ('pdf','xlsx')) OR
         (p."rendererVersion" = 'auditspherejs.statement-pdf.v1' AND NEW.format = 'pdf'))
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
COMMIT;
