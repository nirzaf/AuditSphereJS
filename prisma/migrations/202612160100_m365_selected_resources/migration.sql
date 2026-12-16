-- Microsoft 365 selected SharePoint resources and folder templates (source FolderTemplateVersion and
-- FirmWorkspaceConfiguration, docs/parity C03 and D-P57). A template version is immutable once saved and may be approved
-- once; a working-site configuration is immutable except that it stops being the default for future clients.
CREATE TABLE "M365FolderTemplateVersion" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "purpose" VARCHAR(32) NOT NULL,
  "version" BIGINT NOT NULL,
  "manifestJson" TEXT NOT NULL,
  "manifestDigest" CHAR(64) NOT NULL,
  "createdByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "approvedByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "approvedAt" TIMESTAMPTZ(6),
  CONSTRAINT "M365FolderTemplateVersion_version_key" UNIQUE ("firmId", "purpose", "version"),
  CONSTRAINT "M365FolderTemplateVersion_content_check" CHECK (
    "purpose" IN ('CLIENT_WORKSPACE', 'ENGAGEMENT_WORKSPACE') AND "version" >= 1 AND
    length("manifestJson") BETWEEN 1 AND 20000 AND "manifestDigest" ~ '^[0-9a-f]{64}$' AND
    (("approvedAt" IS NULL) = ("approvedByUserId" IS NULL)) AND ("approvedAt" IS NULL OR "approvedAt" >= "createdAt"))
);

CREATE TABLE "M365FirmWorkspaceConfiguration" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "connectionRevisionId" UUID NOT NULL REFERENCES "M365ConnectionRevision"("id") ON DELETE RESTRICT,
  "tenantId" UUID NOT NULL,
  "siteId" VARCHAR(500) NOT NULL,
  "driveId" VARCHAR(500) NOT NULL,
  "rootFolderId" VARCHAR(500) NOT NULL,
  "displayUrl" VARCHAR(2048) NOT NULL,
  "accessProfile" VARCHAR(32) NOT NULL,
  "folderTemplateVersionId" UUID NOT NULL REFERENCES "M365FolderTemplateVersion"("id") ON DELETE RESTRICT,
  "defaultForFutureClients" BOOLEAN NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "M365FirmWorkspaceConfiguration_connection_key" UNIQUE ("connectionRevisionId"),
  CONSTRAINT "M365FirmWorkspaceConfiguration_content_check" CHECK (
    "accessProfile" IN ('APP_MEDIATED', 'DIRECT_STAFF_COLLABORATION') AND "displayUrl" ~* '^https://[^/@[:space:]]+' AND
    length(btrim("siteId")) >= 1 AND length(btrim("driveId")) >= 1 AND length(btrim("rootFolderId")) >= 1)
);
CREATE UNIQUE INDEX "M365FirmWorkspaceConfiguration_default_key" ON "M365FirmWorkspaceConfiguration" ("firmId")
  WHERE "defaultForFutureClients";

CREATE FUNCTION m365_folder_template_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Microsoft 365 folder templates are retained' USING ERRCODE = '55000';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."purpose" <> OLD."purpose" OR NEW."version" <> OLD."version" OR
     NEW."manifestJson" <> OLD."manifestJson" OR NEW."manifestDigest" <> OLD."manifestDigest" OR
     NEW."createdByUserId" <> OLD."createdByUserId" OR NEW."createdAt" <> OLD."createdAt" OR
     (OLD."approvedAt" IS NOT NULL AND (NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt" OR
       NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId")) THEN
    RAISE EXCEPTION 'Microsoft 365 folder templates are immutable and approved once' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "M365FolderTemplateVersion_guard" BEFORE UPDATE OR DELETE ON "M365FolderTemplateVersion"
  FOR EACH ROW EXECUTE FUNCTION m365_folder_template_version_guard();

CREATE FUNCTION m365_firm_workspace_configuration_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Microsoft 365 working-site configurations are retained' USING ERRCODE = '55000';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."connectionRevisionId" <> OLD."connectionRevisionId" OR
     NEW."tenantId" <> OLD."tenantId" OR NEW."siteId" <> OLD."siteId" OR NEW."driveId" <> OLD."driveId" OR
     NEW."rootFolderId" <> OLD."rootFolderId" OR NEW."displayUrl" <> OLD."displayUrl" OR
     NEW."accessProfile" <> OLD."accessProfile" OR NEW."folderTemplateVersionId" <> OLD."folderTemplateVersionId" OR
     NEW."createdAt" <> OLD."createdAt" OR (NEW."defaultForFutureClients" AND NOT OLD."defaultForFutureClients") THEN
    RAISE EXCEPTION 'Microsoft 365 working-site configurations only stop being the default' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "M365FirmWorkspaceConfiguration_guard" BEFORE UPDATE OR DELETE ON "M365FirmWorkspaceConfiguration"
  FOR EACH ROW EXECUTE FUNCTION m365_firm_workspace_configuration_guard();
