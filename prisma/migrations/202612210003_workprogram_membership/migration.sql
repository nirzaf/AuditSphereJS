-- Historical submissions did not capture a separate membership digest.
-- Preserve them as recorded, including during a rolling application upgrade.
ALTER TABLE "AuditWorkprogramSubmission"
  ADD COLUMN "membershipDigest" varchar(64)
  CHECK ("membershipDigest" IS NULL OR "membershipDigest" ~ '^[0-9a-f]{64}$');
