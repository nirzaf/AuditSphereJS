BEGIN;
ALTER TABLE "PackageDecision"
  ALTER COLUMN "actorId" DROP NOT NULL,
  ADD COLUMN "portalMembershipId" uuid,
  ADD COLUMN "portalUserId" uuid,
  ADD FOREIGN KEY ("portalUserId","portalMembershipId") REFERENCES "PortalMembership"("portalUserId",id) MATCH FULL ON DELETE RESTRICT,
  ADD CONSTRAINT package_decision_principal CHECK (
    ("portalMembershipId" IS NOT NULL) = (stage = 'MANAGEMENT_APPROVAL' AND "evidenceMode" = 'SIGNED_IN')
    AND num_nonnulls("actorId","portalMembershipId") = 1);
CREATE FUNCTION guard_package_portal() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "PortalMembership" m JOIN "PortalUser" u ON u.id = m."portalUserId"
      JOIN "FinancialPackageBuild" b USING ("firmId","clientId","engagementId")
      JOIN "FinancialPackage" p ON p."operationId" = b."operationId"
      WHERE p.id = NEW."packageId" AND m.id = NEW."portalMembershipId" AND u.id = NEW."portalUserId" AND u.active AND NOT u."mustChangePassword"
        AND m."advanceClearedAt" IS NOT NULL AND m."revokedAt" IS NULL AND m."archivedAt" IS NULL AND m."releasedAt" IS NULL)
    THEN RAISE EXCEPTION 'Invalid portal decision scope' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_package_portal BEFORE INSERT ON "PackageDecision" FOR EACH ROW
  WHEN (NEW."portalMembershipId" IS NOT NULL) EXECUTE FUNCTION guard_package_portal();
COMMIT;
