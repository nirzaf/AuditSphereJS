-- docs/parity D-P69: a client contact can have several engagements open, for example this year's audit and the next one.
-- The portal shows one of them at a time, and its terms are accepted for each engagement.

-- The engagement a signed-in client works in. Empty until the client chooses one: the portal then shows the one opened last.
ALTER TABLE "PortalSession" ADD COLUMN "portalMembershipId" uuid,
  ADD CONSTRAINT "PortalSession_membership_fkey" FOREIGN KEY ("portalUserId", "portalMembershipId")
    REFERENCES "PortalMembership"("portalUserId", id) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- An observed sign-in is still retained once for each firm and person. An acceptance of the terms is retained once for
-- each place on an engagement, that place's version and the exact text.
DROP INDEX "PortalFirstSignInReceipt_firmId_portalUserId_key";
CREATE UNIQUE INDEX "PortalFirstSignInReceipt_observed_key" ON "PortalFirstSignInReceipt"("firmId", "portalUserId")
  WHERE "identityPath" <> 'UNOBSERVED';
CREATE INDEX "PortalFirstSignInReceipt_portalUserId_membershipId_idx" ON "PortalFirstSignInReceipt"("portalUserId", "membershipId");

CREATE OR REPLACE FUNCTION validate_native_portal_terms_consent() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE r public."PortalFirstSignInReceipt"%ROWTYPE;
        xact numeric := mod(pg_current_xact_id()::text::numeric,4294967296);
BEGIN
  SELECT t.* INTO r FROM public."PortalFirstSignInReceipt" t
    WHERE t.id=NEW."receiptId" AND t."portalUserId"=NEW."portalUserId" AND t."identityPath"='UNOBSERVED'
      AND t."observedSignInAt" IS NULL AND t.xmin::text::numeric=xact;
  IF NOT FOUND THEN RAISE EXCEPTION 'A new exact local terms receipt is required' USING ERRCODE='23514'; END IF;
  -- Two acceptances of one person wait for each other here, so the second one sees the first.
  PERFORM 1 FROM public."PortalUser" u WHERE u.id=r."portalUserId" FOR NO KEY UPDATE;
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
  IF EXISTS (SELECT 1 FROM public."NativePortalTermsConsent" t JOIN public."PortalFirstSignInReceipt" x ON x.id=t."receiptId"
      WHERE x."portalUserId"=r."portalUserId" AND x."membershipId"=r."membershipId"
        AND (t."membershipVersion",t."termsDigest")=(NEW."membershipVersion",NEW."termsDigest"))
    THEN RAISE EXCEPTION 'These terms are already accepted for this engagement' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;

-- One row even when a contact accepted a second text: the latest acceptance under which a request was published.
CREATE OR REPLACE FUNCTION native_management_letter_audience(f uuid, c uuid, g uuid, m uuid) RETURNS jsonb
 LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
 SELECT jsonb_build_object('membershipId',p.id,'membershipVersion',p.version,'userId',p."portalUserId",'receiptId',t."receiptId",'termsDigest',t."termsDigest",
   'label',u.email)
 FROM public."PortalMembership" p JOIN public."PortalUser" u ON u.id=p."portalUserId" AND u.active AND NOT u."mustChangePassword"
 JOIN public."PortalFirstSignInReceipt" r ON (r."firmId",r."clientId",r."engagementId",r."membershipId",r."portalUserId")=(f,c,g,p.id,u.id)
 JOIN public."NativePortalTermsConsent" t ON (t."receiptId",t."portalUserId",t."membershipVersion")=(r.id,u.id,p.version)
 WHERE (p."firmId",p."clientId",p."engagementId",p.id)=(f,c,g,m) AND p."advanceClearedAt"<=CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
  AND p."revokedAt" IS NULL AND p."releasedAt" IS NULL AND p."archivedAt" IS NULL AND r."identityPath"='UNOBSERVED'
  AND EXISTS(SELECT FROM public."NativeSharedPbcEvent" b WHERE
     (b."firmId",b."clientId",b."engagementId",b."recipientMembershipId",b."recipientMembershipVersion",b."recipientUserId",b."termsReceiptId",b."termsDigest",b.action)=
     (f,c,g,p.id,p.version,u.id,t."receiptId",t."termsDigest",'PUBLISH'))
 ORDER BY r."completedAt" DESC, r.id DESC LIMIT 1
$$;
