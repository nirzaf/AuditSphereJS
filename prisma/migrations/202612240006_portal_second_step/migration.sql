-- R23-D08: a client contact signs in with a password and a six-digit code from an app on their phone (docs/parity D-P71).
BEGIN;
-- The key of the app is derived from this id and a secret of the API, so nothing in the database can make a code.
CREATE TABLE public."PortalAuthenticator" (
  id uuid PRIMARY KEY,
  "portalUserId" uuid NOT NULL REFERENCES public."PortalUser" (id) ON DELETE RESTRICT,
  -- The key was shown to this sign-in only. Until a code confirms it, no other sign-in may use it.
  "sessionId" uuid NOT NULL REFERENCES public."PortalSession" (id) ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL DEFAULT now(),
  "confirmedAt" timestamptz(6),
  -- The 30-second step of the last accepted code. Every code works once.
  "lastUsedStep" integer,
  "failedCodes" integer NOT NULL DEFAULT 0 CHECK ("failedCodes" >= 0),
  "lastFailedAt" timestamptz(6),
  "revokedAt" timestamptz(6),
  "revokedBy" uuid REFERENCES public."User" (id) ON DELETE RESTRICT,
  reason varchar(500),
  CHECK ("confirmedAt" IS NULL OR "lastUsedStep" IS NOT NULL),
  CHECK ("failedCodes" = 0 OR "lastFailedAt" IS NOT NULL)
);
CREATE UNIQUE INDEX "PortalAuthenticator_live_key" ON public."PortalAuthenticator" ("portalUserId") WHERE "revokedAt" IS NULL;

CREATE FUNCTION public.guard_portal_authenticator() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF OLD."revokedAt" IS NOT NULL OR (OLD."confirmedAt" IS NOT NULL AND NEW."confirmedAt" IS DISTINCT FROM OLD."confirmedAt")
    OR (OLD.id, OLD."portalUserId", OLD."sessionId", OLD."createdAt") IS DISTINCT FROM (NEW.id, NEW."portalUserId", NEW."sessionId", NEW."createdAt")
    OR NEW."lastUsedStep" < OLD."lastUsedStep" OR (OLD."lastUsedStep" IS NOT NULL AND NEW."lastUsedStep" IS NULL) THEN
    RAISE EXCEPTION 'A sign-in app is confirmed once, ended once, and never accepts an earlier code';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER portal_authenticator_guard BEFORE UPDATE ON public."PortalAuthenticator"
  FOR EACH ROW EXECUTE FUNCTION public.guard_portal_authenticator();

-- Nobody has an app yet, so everyone chooses it, and a new password, with the next sign-in link.
UPDATE public."PortalSession" SET "revokedAt" = now() AT TIME ZONE 'UTC' WHERE "revokedAt" IS NULL;
UPDATE public."PortalUser" SET "mustChangePassword" = true WHERE NOT "mustChangePassword";

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT, UPDATE ("confirmedAt", "lastUsedStep", "failedCodes", "lastFailedAt", "revokedAt", "revokedBy", reason) ON public."PortalAuthenticator" TO auditsphere_api;
  END IF;
END $$;
COMMIT;
