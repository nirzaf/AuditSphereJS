-- The second SharePoint archive gets its own setup record and its own checks, beside the library for the daily work.
BEGIN;
-- One row for every saved location. The newest row of a firm is its archive library; a change is a new row.
CREATE TABLE "M365ArchiveLibrary" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL REFERENCES "Firm"(id) ON DELETE RESTRICT,
 revision bigint NOT NULL,
 "tenantId" uuid NOT NULL,
 "siteUrl" varchar(2048) NOT NULL,"siteId" varchar(500) NOT NULL,"driveId" varchar(500) NOT NULL,"rootFolderId" varchar(500) NOT NULL,
 "savedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "savedAt" timestamptz(6) NOT NULL,
 CONSTRAINT m365_archive_library_revision UNIQUE ("firmId",revision),
 CONSTRAINT m365_archive_library_scope UNIQUE ("firmId",id),
 CONSTRAINT m365_archive_library_content CHECK (revision >= 1 AND "siteUrl" ~* '^https://[^/@[:space:]]+' AND
  btrim("siteId") <> '' AND btrim("driveId") <> '' AND btrim("rootFolderId") <> '' AND
  concat("siteUrl","siteId","driveId","rootFolderId") !~ '[[:cntrl:]]')
);
-- Every check of a location. The newest one counts, so a refused or unfinished check ends an earlier pass.
CREATE TABLE "M365ArchiveLibraryCheck" (
 id uuid PRIMARY KEY,
 "firmId" uuid NOT NULL,"libraryId" uuid NOT NULL,
 "connectionRevisionId" uuid NOT NULL REFERENCES "M365ConnectionRevision"(id) ON DELETE RESTRICT,
 "consentAttemptId" uuid NOT NULL REFERENCES "M365TenantConsentAttempt"(id) ON DELETE RESTRICT,
 state varchar(8) NOT NULL,
 "diagnosticCode" varchar(100) NOT NULL,
 "observedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
 "observedAt" timestamptz(6) NOT NULL,
 CONSTRAINT m365_archive_check_library_fkey FOREIGN KEY ("firmId","libraryId") REFERENCES "M365ArchiveLibrary"("firmId",id) ON DELETE RESTRICT,
 CONSTRAINT m365_archive_check_content CHECK (state IN ('STARTED','VERIFIED','REFUSED') AND btrim("diagnosticCode") <> '' AND
  (state = 'VERIFIED') = ("diagnosticCode" = 'exact-resource-and-control-denial'))
);
CREATE INDEX m365_archive_check_newest ON "M365ArchiveLibraryCheck" ("firmId","libraryId","observedAt" DESC,id DESC);
CREATE TRIGGER m365_archive_library_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "M365ArchiveLibrary" FOR EACH STATEMENT EXECUTE FUNCTION public.m365_append_only_guard();
CREATE TRIGGER m365_archive_check_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "M365ArchiveLibraryCheck" FOR EACH STATEMENT EXECUTE FUNCTION public.m365_append_only_guard();
COMMIT;
