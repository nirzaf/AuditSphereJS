-- Microsoft 365 installation bootstrap (source Microsoft365SetupSession and the BOOTSTRAP role-grant evidence,
-- docs/parity C03 and D-P55). One setup session per firm installation holds only digests of the deployment's
-- bootstrap proof and of the short-lived setup capability; the proof itself is never stored. Binding the first
-- firm-wide administrator records who was bound, under which Microsoft identity, and the grant it created.
CREATE TABLE "M365SetupSession" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "installationId" VARCHAR(200) NOT NULL,
  "bootstrapProofHash" CHAR(64) NOT NULL,
  "capabilityHash" CHAR(64) NOT NULL,
  "state" VARCHAR(16) NOT NULL,
  "revision" BIGINT NOT NULL DEFAULT 1,
  "claimedByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "claimedAt" TIMESTAMPTZ(6) NOT NULL,
  "expiresAt" TIMESTAMPTZ(6) NOT NULL,
  "consumedAt" TIMESTAMPTZ(6),
  CONSTRAINT "M365SetupSession_installation_key" UNIQUE ("firmId", "installationId"),
  CONSTRAINT "M365SetupSession_content_check" CHECK (
    "state" IN ('CLAIMED', 'ACTIVE', 'EXPIRED') AND
    length("installationId") BETWEEN 1 AND 200 AND "installationId" = btrim("installationId") AND
    "installationId" !~ '[[:cntrl:]]' AND
    "bootstrapProofHash" ~ '^[0-9a-f]{64}$' AND "capabilityHash" ~ '^[0-9a-f]{64}$' AND
    "revision" >= 1 AND "expiresAt" > "claimedAt" AND
    (("claimedByUserId" IS NULL) = ("consumedAt" IS NULL)))
);

-- A bound session keeps its administrator and the moment it was consumed.
CREATE FUNCTION m365_setup_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Microsoft 365 setup sessions are retained' USING ERRCODE = '55000';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."installationId" <> OLD."installationId" OR
     NEW."bootstrapProofHash" <> OLD."bootstrapProofHash" OR NEW."claimedAt" <> OLD."claimedAt" OR
     NEW."revision" < OLD."revision" OR
     (OLD."claimedByUserId" IS NOT NULL AND (NEW."claimedByUserId" IS DISTINCT FROM OLD."claimedByUserId" OR
       NEW."consumedAt" IS DISTINCT FROM OLD."consumedAt")) THEN
    RAISE EXCEPTION 'Microsoft 365 setup session identity is retained unchanged' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "M365SetupSession_guard" BEFORE UPDATE OR DELETE ON "M365SetupSession"
  FOR EACH ROW EXECUTE FUNCTION m365_setup_session_guard();

CREATE TABLE "M365AdministratorBootstrap" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "setupSessionId" UUID NOT NULL REFERENCES "M365SetupSession"("id") ON DELETE RESTRICT,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "roleGrantId" UUID NOT NULL REFERENCES "RoleGrant"("id") ON DELETE RESTRICT,
  "tenantId" UUID NOT NULL,
  "objectId" UUID NOT NULL,
  "recordedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "M365AdministratorBootstrap_session_key" UNIQUE ("setupSessionId"),
  CONSTRAINT "M365AdministratorBootstrap_grant_key" UNIQUE ("roleGrantId")
);
CREATE INDEX "M365AdministratorBootstrap_firm_idx" ON "M365AdministratorBootstrap" ("firmId", "recordedAt");

-- The bootstrap record is evidence: it is never changed or removed.
CREATE FUNCTION m365_administrator_bootstrap_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Microsoft 365 administrator bootstrap records are retained unchanged' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER "M365AdministratorBootstrap_guard" BEFORE UPDATE OR DELETE ON "M365AdministratorBootstrap"
  FOR EACH ROW EXECUTE FUNCTION m365_administrator_bootstrap_guard();
