BEGIN;

-- Historical targets have no provable activation. Preserve them without inferring one.
ALTER TABLE "M365SecondaryArchiveResource"
  ADD CONSTRAINT m365_sec_arch_scope_key UNIQUE ("firmId", id);
ALTER TABLE "RecordsArchiveCopyTarget"
  ADD COLUMN "archiveResourceId" uuid,
  ADD CONSTRAINT rec_arch_copy_tgt_resource_fk FOREIGN KEY ("firmId", "archiveResourceId")
    REFERENCES "M365SecondaryArchiveResource" ("firmId", id) ON DELETE RESTRICT ON UPDATE NO ACTION;

-- Keep pre-migration operations readable, but require exact custody for new ones.
CREATE OR REPLACE FUNCTION require_client_archive_copy_target() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "RecordsArchiveCopyTarget" t
    JOIN "M365SecondaryArchiveResource" r ON r.id = t."archiveResourceId" AND r."firmId" = t."firmId"
      AND r."tenantId"::text = t."tenantId" AND r."siteId" = t."siteId"
      AND r."driveId" = t."driveId" AND r."rootFolderId" = t."libraryRootItemId"
    WHERE t.id = NEW."targetRevisionId" AND t."firmId" = NEW."firmId" AND t."clientId" = NEW."clientId"
  ) THEN
    RAISE EXCEPTION 'Archive copy target must belong to the archive client and match its activation' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
