-- Microsoft 365 automatic workspace provisioning on Partner engagement activation (source
-- EngagementWorkspaceProvisioningHandler, PbcRepositoryProvisioningService.ApplyEngagementBindingAsync, RepositoryBinding
-- and IntegrationCapability; docs/parity C03 and D-P58). The client workspace records where its folder was created; the
-- engagement repository binding records the exact tested PBC intake folder and the result of its disposable
-- upload, read-back and delete test.
ALTER TABLE "ClientWorkspace"
  ADD COLUMN "connectionRevisionId" UUID REFERENCES "M365ConnectionRevision"("id") ON DELETE RESTRICT,
  ADD COLUMN "folderTemplateVersionId" UUID REFERENCES "M365FolderTemplateVersion"("id") ON DELETE RESTRICT,
  ADD COLUMN "tenantId" UUID,
  ADD COLUMN "siteId" VARCHAR(500),
  ADD COLUMN "driveId" VARCHAR(500),
  ADD COLUMN "rootFolderId" VARCHAR(500),
  ADD COLUMN "remoteItemId" VARCHAR(500),
  ADD COLUMN "lastErrorCode" VARCHAR(120),
  ADD CONSTRAINT "ClientWorkspace_binding_check" CHECK (
    "state" <> 'READY' OR ("connectionRevisionId" IS NOT NULL AND "folderTemplateVersionId" IS NOT NULL AND "tenantId" IS NOT NULL AND
      length(btrim(coalesce("siteId", ''))) >= 1 AND length(btrim(coalesce("driveId", ''))) >= 1 AND
      length(btrim(coalesce("rootFolderId", ''))) >= 1 AND length(btrim(coalesce("remoteItemId", ''))) >= 1 AND "lastVerifiedAt" IS NOT NULL)),
  ADD CONSTRAINT "ClientWorkspace_error_check" CHECK ("lastErrorCode" IS NULL OR "lastErrorCode" ~ '^[a-z0-9][a-z0-9.-]{0,119}$');
-- One remote client folder belongs to one client: a name collision is disambiguated, never merged.
CREATE UNIQUE INDEX "ClientWorkspace_remote_folder_key" ON "ClientWorkspace" ("tenantId", "driveId", "remoteItemId")
  WHERE "remoteItemId" IS NOT NULL;

CREATE TABLE "M365RepositoryBinding" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL,
  "clientId" UUID NOT NULL,
  "engagementId" UUID NOT NULL,
  "clientWorkspaceId" UUID NOT NULL REFERENCES "ClientWorkspace"("id") ON DELETE RESTRICT,
  "connectionRevisionId" UUID NOT NULL REFERENCES "M365ConnectionRevision"("id") ON DELETE RESTRICT,
  "tenantId" UUID NOT NULL,
  "siteId" VARCHAR(500) NOT NULL,
  "driveId" VARCHAR(500) NOT NULL,
  "rootFolderId" VARCHAR(500) NOT NULL,
  "engagementFolderId" VARCHAR(500) NOT NULL,
  "classification" VARCHAR(16) NOT NULL,
  "desiredAccess" VARCHAR(16) NOT NULL,
  "observedAccess" VARCHAR(16) NOT NULL,
  "capabilityProfile" VARCHAR(32) NOT NULL,
  "healthStatus" VARCHAR(16) NOT NULL,
  "testedAt" TIMESTAMPTZ(6) NOT NULL,
  "testedPermissions" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "M365RepositoryBinding_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId")
    REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT,
  CONSTRAINT "M365RepositoryBinding_working_key" UNIQUE ("firmId", "engagementId", "classification", "capabilityProfile"),
  CONSTRAINT "M365RepositoryBinding_content_check" CHECK (
    "classification" = 'working' AND "desiredAccess" = 'read-write' AND "observedAccess" IN ('read-write', 'none') AND
    "capabilityProfile" = 'selected-site' AND "healthStatus" IN ('VERIFIED', 'FAILED') AND
    ("healthStatus" = 'VERIFIED') = ("observedAccess" = 'read-write') AND
    length(btrim("siteId")) >= 1 AND length(btrim("driveId")) >= 1 AND length(btrim("rootFolderId")) >= 1 AND
    length(btrim("engagementFolderId")) >= 1 AND jsonb_typeof("testedPermissions") = 'object' AND "testedAt" >= "createdAt")
);

-- The tested target never changes: only a later test of the same folder updates the observed access and health.
CREATE FUNCTION m365_repository_binding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Microsoft 365 repository bindings are retained' USING ERRCODE = '55000';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."clientId" <> OLD."clientId" OR NEW."engagementId" <> OLD."engagementId" OR
     NEW."clientWorkspaceId" <> OLD."clientWorkspaceId" OR NEW."tenantId" <> OLD."tenantId" OR NEW."siteId" <> OLD."siteId" OR
     NEW."driveId" <> OLD."driveId" OR NEW."rootFolderId" <> OLD."rootFolderId" OR NEW."engagementFolderId" <> OLD."engagementFolderId" OR
     NEW."classification" <> OLD."classification" OR NEW."desiredAccess" <> OLD."desiredAccess" OR
     NEW."capabilityProfile" <> OLD."capabilityProfile" OR NEW."createdAt" <> OLD."createdAt" OR NEW."testedAt" < OLD."testedAt" THEN
    RAISE EXCEPTION 'Microsoft 365 repository bindings keep their tested target' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "M365RepositoryBinding_guard" BEFORE UPDATE OR DELETE ON "M365RepositoryBinding"
  FOR EACH ROW EXECUTE FUNCTION m365_repository_binding_guard();

-- One automatic provisioning operation per activated engagement.
CREATE UNIQUE INDEX "background_operations_workspace_target" ON "background_operations" ("firmId", "engagementId")
  WHERE "type" = 'ProvisionEngagementWorkspace.v1';
