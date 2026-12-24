-- R23-D08: a client downloads the released documents until the file closes. Whoever forgot the password or lost the phone
-- in that time can still get a new sign-in link by e-mail. Only the engagement condition differs from 202612240005.
BEGIN;
CREATE OR REPLACE FUNCTION public.start_client_login_link(p_digest text, p_now timestamptz, p_expires timestamptz)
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
        AND m."archivedAt" IS NULL AND e.state <> 'ARCHIVED_READ_ONLY' AND (e.state <> 'COMPLIANCE_COUNTDOWN'
          OR EXISTS (SELECT FROM public."AuditDeliverableRelease" r WHERE r."engagementId" = e.id))) THEN 'ENGAGEMENT_CLOSED'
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
COMMIT;
