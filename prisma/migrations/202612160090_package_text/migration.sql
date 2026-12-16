BEGIN;
CREATE TABLE "PackageTextRender" (
  id uuid PRIMARY KEY,
  "packageId" uuid NOT NULL REFERENCES "FinancialPackage"(id) ON DELETE RESTRICT,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  version text NOT NULL DEFAULT 'financial-package-text.v1' CHECK (version = 'financial-package-text.v1'),
  state text NOT NULL DEFAULT 'QUEUED' CHECK (state IN ('QUEUED','COMPLETED','FAILED')),
  bytes bytea, digest char(64),
  "createdAt" timestamptz(6) NOT NULL DEFAULT now(), "finishedAt" timestamptz(6),
  CHECK ((state = 'QUEUED') = ("finishedAt" IS NULL)),
  CHECK (CASE WHEN state = 'COMPLETED' THEN bytes IS NOT NULL AND octet_length(bytes) > 0
    AND digest IS NOT NULL AND encode(sha256(bytes),'hex') = digest ELSE bytes IS NULL AND digest IS NULL END)
);
CREATE UNIQUE INDEX package_text_current ON "PackageTextRender" ("packageId",version) WHERE state <> 'FAILED';
CREATE INDEX "PackageTextRender_state_createdAt_idx" ON "PackageTextRender"(state,"createdAt");
CREATE TRIGGER retain_package_text BEFORE DELETE OR TRUNCATE ON "PackageTextRender"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION guard_package_text() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE engagement uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'QUEUED' THEN RAISE EXCEPTION 'Expected queued package text'; END IF;
  ELSIF OLD.state <> 'QUEUED' OR NEW.state = 'QUEUED' OR
    (OLD.id,OLD."packageId",OLD."actorId",OLD.version,OLD."createdAt") IS DISTINCT FROM
    (NEW.id,NEW."packageId",NEW."actorId",NEW.version,NEW."createdAt")
  THEN RAISE EXCEPTION 'Invalid package text transition'; END IF;
  SELECT b."engagementId" INTO STRICT engagement FROM public."FinancialPackage" p
    JOIN public."FinancialPackageBuild" b ON b."operationId" = p."operationId"
    JOIN public.background_operations o ON o.id = b."operationId" AND o.state = 'COMPLETED'
    WHERE p.id = NEW."packageId";
  INSERT INTO public."AuditEvent" (id,"engagementId","actorKind",action,"correlationId","resourceType","resourceId","resourceVersion",payload)
    VALUES (gen_random_uuid(),engagement,'SERVICE','PACKAGE_TEXT_' || NEW.state,NEW.id::text,'FinancialPackage',NEW."packageId"::text,1,
      jsonb_build_object('requestedBy',NEW."actorId",'version',NEW.version,'digest',NEW.digest));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_package_text() FROM PUBLIC;
CREATE TRIGGER check_package_text BEFORE INSERT OR UPDATE ON "PackageTextRender" FOR EACH ROW EXECUTE FUNCTION guard_package_text();
COMMIT;
