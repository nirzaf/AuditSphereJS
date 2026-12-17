-- Portal-only local first-login proof. No password, bearer or provider identity retained.
CREATE TABLE "NativePortalPasswordRotation" (
  "portalUserId" uuid PRIMARY KEY REFERENCES "PortalUser"(id) ON DELETE RESTRICT,
  "oldSessionId" uuid NOT NULL UNIQUE,
  "newSessionId" uuid NOT NULL UNIQUE,
  "rotatedAt" timestamp(3) NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'UTC'),
  CHECK ("oldSessionId" <> "newSessionId")
);
ALTER TABLE "PortalFirstSignInReceipt" ALTER COLUMN "identityPath" SET DEFAULT 'UNOBSERVED';

CREATE TABLE "NativePortalTermsConsent" (
  "receiptId" uuid PRIMARY KEY REFERENCES "PortalFirstSignInReceipt"(id) ON DELETE RESTRICT,
  "portalUserId" uuid NOT NULL REFERENCES "NativePortalPasswordRotation"("portalUserId") ON DELETE RESTRICT,
  "portalSessionId" uuid NOT NULL,
  "membershipVersion" integer NOT NULL CHECK ("membershipVersion" > 0),
  "termsDigest" char(64) NOT NULL CHECK ("termsDigest" ~ '^[a-f0-9]{64}$')
);

CREATE FUNCTION validate_native_portal_rotation() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE xact numeric := mod(pg_current_xact_id()::text::numeric,4294967296);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public."PortalUser" u
      JOIN public."PortalSession" removed ON removed."portalUserId"=u.id AND removed.id=NEW."oldSessionId"
      JOIN public."PortalSession" fresh ON fresh."portalUserId"=u.id AND fresh.id=NEW."newSessionId"
      WHERE u.id=NEW."portalUserId" AND u.active AND NOT u."mustChangePassword" AND u."passwordHash" IS NOT NULL
        AND removed."mustChangePassword" AND removed."revokedAt" IS NOT NULL AND removed."revokedAt"<removed."expiresAt"
        AND NOT fresh."mustChangePassword" AND fresh."revokedAt" IS NULL
        AND fresh."expiresAt">clock_timestamp() AT TIME ZONE 'UTC'
        AND u.xmin::text::numeric=xact AND removed.xmin::text::numeric=xact AND fresh.xmin::text::numeric=xact)
    THEN RAISE EXCEPTION 'A current same-transaction first login rotation is required' USING ERRCODE='23514';
  END IF;
  NEW."rotatedAt" := clock_timestamp() AT TIME ZONE 'UTC';
  RETURN NEW;
END $$;
CREATE TRIGGER native_portal_rotation_insert BEFORE INSERT ON "NativePortalPasswordRotation"
  FOR EACH ROW EXECUTE FUNCTION validate_native_portal_rotation();

CREATE FUNCTION validate_native_portal_terms_consent() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r public."PortalFirstSignInReceipt"%ROWTYPE;
        xact numeric := mod(pg_current_xact_id()::text::numeric,4294967296);
BEGIN
  SELECT t.* INTO r FROM public."PortalFirstSignInReceipt" t
    WHERE t.id=NEW."receiptId" AND t."portalUserId"=NEW."portalUserId" AND t."identityPath"='UNOBSERVED'
      AND t."observedSignInAt" IS NULL AND t.xmin::text::numeric=xact;
  IF NOT FOUND THEN RAISE EXCEPTION 'A new exact local terms receipt is required' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public."PortalUser" u
      JOIN public."PortalSession" s ON s."portalUserId"=u.id AND s.id=NEW."portalSessionId"
      JOIN public."PortalMembership" m ON m."portalUserId"=u.id AND m.id=r."membershipId"
      JOIN public."NativePortalPasswordRotation" p ON p."portalUserId"=u.id
      WHERE u.id=r."portalUserId" AND u.active AND NOT u."mustChangePassword"
        AND NOT s."mustChangePassword" AND s."revokedAt" IS NULL
        AND s."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' AND (s.id=p."newSessionId" OR s."createdAt">=p."rotatedAt")
        AND (m."firmId",m."clientId",m."engagementId",m.version)=(r."firmId",r."clientId",r."engagementId",NEW."membershipVersion")
        AND m."revokedAt" IS NULL AND m."releasedAt" IS NULL AND m."archivedAt" IS NULL
        AND m."advanceClearedAt" <= clock_timestamp() AT TIME ZONE 'UTC')
    THEN RAISE EXCEPTION 'Current exact local portal authority is required' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER native_portal_terms_consent_insert BEFORE INSERT ON "NativePortalTermsConsent"
  FOR EACH ROW EXECUTE FUNCTION validate_native_portal_terms_consent();

CREATE FUNCTION require_native_portal_terms_consent() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW."identityPath" = 'UNOBSERVED' AND NOT EXISTS (SELECT 1 FROM public."NativePortalTermsConsent" t
      WHERE t."receiptId"=NEW.id AND t."portalUserId"=NEW."portalUserId")
    THEN RAISE EXCEPTION 'New first sign-in receipts require exact local consent proof' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER native_portal_first_sign_in_requires_consent AFTER INSERT ON "PortalFirstSignInReceipt"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_native_portal_terms_consent();

CREATE TRIGGER native_portal_password_rotation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePortalPasswordRotation"
  FOR EACH STATEMENT EXECUTE FUNCTION portal_first_sign_in_receipt_immutable();
CREATE TRIGGER native_portal_terms_consent_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "NativePortalTermsConsent"
  FOR EACH STATEMENT EXECUTE FUNCTION portal_first_sign_in_receipt_immutable();
REVOKE ALL ON FUNCTION validate_native_portal_rotation(), validate_native_portal_terms_consent(), require_native_portal_terms_consent() FROM PUBLIC;

-- A row lock is needed for the dynamic membership. Do not grant the API
-- UPDATE on membership just to let it take a shared lock.
CREATE FUNCTION lock_local_portal_terms_membership(f uuid,c uuid,g uuid,u uuid,m uuid,v integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM 1 FROM public."PortalMembership" w
    WHERE (w."firmId",w."clientId",w."engagementId",w."portalUserId",w.id,w.version)=(f,c,g,u,m,v)
      AND w."revokedAt" IS NULL AND w."releasedAt" IS NULL AND w."archivedAt" IS NULL
      AND w."advanceClearedAt" <= (clock_timestamp() AT TIME ZONE 'UTC') FOR SHARE;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION lock_local_portal_terms_membership(uuid,uuid,uuid,uuid,uuid,integer) FROM PUBLIC;
