BEGIN;

-- Prior firm targets have no proven client. Keep them and their operations intact.
ALTER TABLE "RecordsArchiveCopyTarget"
  ADD COLUMN "clientId" uuid,
  ADD CONSTRAINT rec_arch_copy_tgt_client_fk FOREIGN KEY ("firmId", "clientId")
    REFERENCES "Client" ("firmId", id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  DROP CONSTRAINT rec_arch_copy_tgt_rev_key,
  ADD CONSTRAINT rec_arch_copy_tgt_client_rev_key UNIQUE NULLS NOT DISTINCT ("firmId", "clientId", "targetRevision");

-- An ordinary composite FK over all operations would invalidate retained firm-only history.
-- Targets are immutable. Check the exact client on every new operation.
CREATE FUNCTION require_client_archive_copy_target() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "RecordsArchiveCopyTarget"
    WHERE id = NEW."targetRevisionId" AND "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
  ) THEN
    RAISE EXCEPTION 'Archive copy target must belong to the archive client' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rec_arch_copy_client_target
  BEFORE INSERT ON "RecordsArchiveCopyOperation"
  FOR EACH ROW EXECUTE FUNCTION require_client_archive_copy_target();

COMMIT;
