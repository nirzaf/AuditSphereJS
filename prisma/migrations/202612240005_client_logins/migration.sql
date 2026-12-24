-- R23-D08: each contact of a client has a named login, for their own company only. Administrators open, renew and end
-- it, and paying the advance opens the audit liaison's (docs/parity D-P70).
BEGIN;
ALTER TABLE public."PortalUser" ADD COLUMN "firmId" uuid, ADD COLUMN "clientId" uuid, ADD COLUMN "clientContactId" uuid;
ALTER TABLE public."PortalUser"
  ADD CONSTRAINT "PortalUser_contact_check" CHECK (num_nonnulls("firmId", "clientId", "clientContactId") IN (0, 3)),
  ADD CONSTRAINT "PortalUser_contact_fkey" FOREIGN KEY ("firmId", "clientId", "clientContactId")
    REFERENCES public."ClientContact" ("firmId", "clientId", id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX "PortalUser_active_contact_key" ON public."PortalUser" ("clientContactId") WHERE active;

-- The company of a login and of its places can never differ. A login from before this migration names no contact.
CREATE FUNCTION public.guard_portal_login_company() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'PortalUser' THEN
    PERFORM FROM public."PortalMembership" m WHERE m."portalUserId" = NEW.id AND NEW."clientId" IS NOT NULL
      AND (m."firmId", m."clientId") IS DISTINCT FROM (NEW."firmId", NEW."clientId");
  ELSE
    PERFORM FROM public."PortalUser" u WHERE u.id = NEW."portalUserId" AND u."clientId" IS NOT NULL
      AND (u."firmId", u."clientId") IS DISTINCT FROM (NEW."firmId", NEW."clientId");
  END IF;
  IF FOUND THEN RAISE EXCEPTION 'A client login belongs to one company'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER portal_login_company BEFORE UPDATE OF "firmId", "clientId" ON public."PortalUser"
  FOR EACH ROW EXECUTE FUNCTION public.guard_portal_login_company();
CREATE TRIGGER portal_login_company BEFORE INSERT OR UPDATE OF "portalUserId", "firmId", "clientId" ON public."PortalMembership"
  FOR EACH ROW EXECUTE FUNCTION public.guard_portal_login_company();

-- A login has a company of its own now, so the names in this earlier rule for a client's decision on a financial package
-- became ambiguous. Only the join differs from 202612160088.
CREATE OR REPLACE FUNCTION public.guard_package_portal() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "PortalMembership" m JOIN "PortalUser" u ON u.id = m."portalUserId"
      JOIN "FinancialPackageBuild" b ON (b."firmId", b."clientId", b."engagementId") = (m."firmId", m."clientId", m."engagementId")
      JOIN "FinancialPackage" p ON p."operationId" = b."operationId"
      WHERE p.id = NEW."packageId" AND m.id = NEW."portalMembershipId" AND u.id = NEW."portalUserId" AND u.active AND NOT u."mustChangePassword"
        AND m."advanceClearedAt" IS NOT NULL AND m."revokedAt" IS NULL AND m."archivedAt" IS NULL AND m."releasedAt" IS NULL)
    THEN RAISE EXCEPTION 'Invalid portal decision scope' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

-- One row for each sign-in link that was asked for. The link itself is made when the e-mail is sent and is stored
-- nowhere; PortalCredentialToken keeps its digest.
CREATE TABLE public."ClientLoginLink" (
  id uuid PRIMARY KEY,
  "portalUserId" uuid NOT NULL,
  "portalMembershipId" uuid NOT NULL,
  "requestedBy" uuid NOT NULL REFERENCES public."User" (id) ON DELETE RESTRICT,
  state varchar(12) NOT NULL DEFAULT 'QUEUED'
    CHECK (state IN ('QUEUED', 'SENDING', 'SENT', 'REFUSED', 'UNKNOWN', 'HANDED_OVER', 'WITHDRAWN')),
  code varchar(120),
  "providerReceipt" varchar(500),
  "createdAt" timestamptz(6) NOT NULL DEFAULT now(),
  "leaseExpiresAt" timestamptz(6),
  "completedAt" timestamptz(6),
  FOREIGN KEY ("portalUserId", "portalMembershipId") REFERENCES public."PortalMembership" ("portalUserId", id) ON DELETE RESTRICT,
  CHECK ((state IN ('QUEUED', 'SENDING')) = ("completedAt" IS NULL)),
  CHECK ((state = 'SENDING') = ("leaseExpiresAt" IS NOT NULL)),
  CHECK ((state IN ('REFUSED', 'UNKNOWN')) = (code IS NOT NULL)),
  CHECK (state = 'SENT' OR "providerReceipt" IS NULL)
);
CREATE UNIQUE INDEX "ClientLoginLink_waiting_key" ON public."ClientLoginLink" ("portalUserId") WHERE state IN ('QUEUED', 'SENDING');
CREATE INDEX "ClientLoginLink_login_idx" ON public."ClientLoginLink" ("portalUserId", "createdAt" DESC);

-- The worker reads neither contacts nor credentials. These functions give it one e-mail at a time.
CREATE FUNCTION public.client_login_link_waiting() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT FROM public."ClientLoginLink" WHERE state = 'QUEUED')
$$;

-- Checks the oldest waiting request again, and stores the digest of the link the worker just made in place of every
-- earlier link of that login. A row that is locked at this moment is left for the next pass.
CREATE FUNCTION public.start_client_login_link(p_digest text, p_now timestamptz, p_expires timestamptz)
RETURNS TABLE (id uuid, refusal text, email text, contact text, client text, firm text)
LANGUAGE plpgsql SECURITY DEFINER STRICT SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  link public."ClientLoginLink"%ROWTYPE;
  login public."PortalUser"%ROWTYPE;
  person public."ClientContact"%ROWTYPE;
  problem text;
BEGIN
  SELECT * INTO link FROM public."ClientLoginLink" l WHERE l.state = 'QUEUED' ORDER BY l."createdAt", l.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO login FROM public."PortalUser" u WHERE u.id = link."portalUserId" FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO person FROM public."ClientContact" c WHERE c.id = login."clientContactId";
  problem := CASE
    WHEN NOT login.active THEN 'LOGIN_ENDED'
    WHEN person.id IS NULL OR NOT person."isActive" OR person."validFrom" > p_now OR person."validTo" < p_now
      OR lower(btrim(person.email, E' \t\r\n')) <> login.email THEN 'CONTACT_CHANGED'
    WHEN NOT EXISTS (SELECT FROM public."PortalMembership" m JOIN public."Engagement" e ON e.id = m."engagementId"
      WHERE m.id = link."portalMembershipId" AND m."advanceClearedAt" IS NOT NULL AND m."revokedAt" IS NULL AND m."releasedAt" IS NULL
        AND m."archivedAt" IS NULL AND e.state NOT IN ('COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY')) THEN 'ENGAGEMENT_CLOSED'
  END;
  IF problem IS NOT NULL THEN
    UPDATE public."ClientLoginLink" l SET state = 'REFUSED', code = problem, "completedAt" = p_now WHERE l.id = link.id;
    RETURN QUERY SELECT link.id, problem, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  UPDATE public."PortalCredentialToken" t SET "consumedAt" = p_now AT TIME ZONE 'UTC'
    WHERE t."portalUserId" = login.id AND t.purpose = 'INVITATION' AND t."consumedAt" IS NULL;
  INSERT INTO public."PortalCredentialToken" (id, "portalUserId", "portalMembershipId", "tokenHash", purpose, "expiresAt", "createdAt")
    VALUES (gen_random_uuid(), login.id, link."portalMembershipId", p_digest, 'INVITATION', p_expires AT TIME ZONE 'UTC', p_now AT TIME ZONE 'UTC');
  UPDATE public."ClientLoginLink" l SET state = 'SENDING', "leaseExpiresAt" = p_now + interval '90 seconds' WHERE l.id = link.id;
  RETURN QUERY SELECT link.id, NULL::text, login.email, person.name, c.name, f.name
    FROM public."Client" c JOIN public."Firm" f ON f.id = c."firmId" WHERE c.id = person."clientId";
END;
$$;

CREATE FUNCTION public.finish_client_login_link(p_id uuid, p_state text, p_receipt text, p_code text, p_now timestamptz)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH done AS (
    UPDATE public."ClientLoginLink" SET state = p_state, "providerReceipt" = p_receipt, code = p_code, "completedAt" = p_now, "leaseExpiresAt" = NULL
      WHERE id = p_id AND state = 'SENDING' AND p_state IN ('SENT', 'REFUSED', 'UNKNOWN') RETURNING id)
  SELECT EXISTS (SELECT FROM done)
$$;

-- A worker that stopped while sending: the e-mail may have arrived. An administrator sends a new link, never the system.
CREATE FUNCTION public.expire_client_login_links(p_now timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH lost AS (
    UPDATE public."ClientLoginLink" SET state = 'UNKNOWN', code = 'OUTCOME_UNKNOWN', "completedAt" = p_now, "leaseExpiresAt" = NULL
      WHERE state = 'SENDING' AND "leaseExpiresAt" <= least(p_now, statement_timestamp()) RETURNING id)
  SELECT count(*)::integer FROM lost
$$;

REVOKE ALL ON FUNCTION public.client_login_link_waiting(), public.start_client_login_link(text, timestamptz, timestamptz),
  public.finish_client_login_link(uuid, text, text, text, timestamptz), public.expire_client_login_links(timestamptz) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT INSERT ON public."PortalUser", public."PortalMembership" TO auditsphere_api;
    GRANT UPDATE ("advanceClearedAt", "revokedAt", version) ON public."PortalMembership" TO auditsphere_api;
    GRANT SELECT, INSERT, UPDATE (state, "completedAt") ON public."ClientLoginLink" TO auditsphere_api;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_worker') THEN
    GRANT EXECUTE ON FUNCTION public.client_login_link_waiting(), public.start_client_login_link(text, timestamptz, timestamptz),
      public.finish_client_login_link(uuid, text, text, text, timestamptz), public.expire_client_login_links(timestamptz) TO auditsphere_worker;
  END IF;
END $$;
COMMIT;
