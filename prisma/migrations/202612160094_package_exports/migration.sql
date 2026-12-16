BEGIN;
ALTER TABLE "PackageTextRender" DROP CONSTRAINT "PackageTextRender_version_check",
  ADD CONSTRAINT package_export_version CHECK (version IN ('financial-package-text.v1',
    'financial-package-xlsx.v1','financial-package-xlsx-controlled.v1','financial-package-docx.v1','financial-package-pdf.v1')),
  ADD CONSTRAINT package_export_signature CHECK (state <> 'COMPLETED' OR version = 'financial-package-text.v1' OR
    CASE WHEN version = 'financial-package-pdf.v1' THEN substring(bytes FROM 1 FOR 5) = decode('255044462d','hex')
      ELSE substring(bytes FROM 1 FOR 4) = decode('504b0304','hex') END);

-- A package has at most one successful, immutable text render. Every export derives from it.
CREATE FUNCTION require_package_text() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "PackageTextRender" t WHERE t."packageId" = NEW."packageId"
    AND t.version = 'financial-package-text.v1' AND t.state = 'COMPLETED')
  THEN RAISE EXCEPTION 'Missing canonical package text' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER require_package_text BEFORE INSERT ON "PackageTextRender" FOR EACH ROW
  WHEN (NEW.version <> 'financial-package-text.v1') EXECUTE FUNCTION require_package_text();
COMMIT;
