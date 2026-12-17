-- Manual identity binding (source RoleAdministrationService.EnsureUserAsync through POST
-- administration/access/bind-manual, docs/parity D-P63). A firm-wide Administrator records an exact Microsoft
-- identity (tenant and immutable object id) from an approved roster or a verified sign-in, so it can be reviewed and
-- given access. Each binding is append-only evidence; a person is a member of the firm's access workspace once the
-- firm holds a binding or a grant for them. A binding never grants access by itself.
CREATE TABLE "FirmIdentityBinding" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "tenantId" UUID NOT NULL,
  "objectId" UUID NOT NULL,
  "email" VARCHAR(320) NOT NULL,
  "displayName" VARCHAR(200) NOT NULL,
  "source" VARCHAR(20) NOT NULL,
  "created" BOOLEAN NOT NULL,
  "boundByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "boundAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "FirmIdentityBinding_values_check" CHECK (
    "source" IN ('APPROVED_ROSTER', 'VERIFIED_SIGN_IN') AND "boundByUserId" <> "userId" AND
    length(btrim("email")) BETWEEN 3 AND 320 AND length(btrim("displayName")) BETWEEN 1 AND 200)
);
CREATE INDEX "FirmIdentityBinding_firmId_userId_boundAt_idx" ON "FirmIdentityBinding"("firmId", "userId", "boundAt");

CREATE FUNCTION firm_identity_binding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE identity RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'identity bindings are append-only' USING ERRCODE = '55000';
  END IF;
  SELECT "tenantId", "entraObjectId" INTO identity FROM "User" WHERE id = NEW."userId";
  IF identity."tenantId" IS DISTINCT FROM NEW."tenantId" OR identity."entraObjectId" IS DISTINCT FROM NEW."objectId" THEN
    RAISE EXCEPTION 'a binding must name its user''s exact Microsoft identity' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER firm_identity_binding_guard BEFORE INSERT OR UPDATE OR DELETE ON "FirmIdentityBinding"
  FOR EACH ROW EXECUTE FUNCTION firm_identity_binding_guard();
CREATE TRIGGER firm_identity_binding_no_truncate BEFORE TRUNCATE ON "FirmIdentityBinding"
  FOR EACH STATEMENT EXECUTE FUNCTION firm_identity_binding_guard();
