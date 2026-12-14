-- Reviewed client contact maintenance for the ported AuditSphere UI (source ClientMaintenanceWorkspace,
-- CONTACT kind). The source contact keeps a phone, title, signatory authority, approved scope, an
-- effective window and an active flag; dispatch and proposal acceptance only address a contact that is
-- active and effective now, as the source routing does.
ALTER TABLE "ClientContact" ADD COLUMN "phone" VARCHAR(32);
ALTER TABLE "ClientContact" ADD COLUMN "title" VARCHAR(100);
ALTER TABLE "ClientContact" ADD COLUMN "signatoryAuthority" VARCHAR(64);
ALTER TABLE "ClientContact" ADD COLUMN "approvedScope" TEXT;
ALTER TABLE "ClientContact" ADD COLUMN "validFrom" TIMESTAMPTZ(6);
ALTER TABLE "ClientContact" ADD COLUMN "validTo" TIMESTAMPTZ(6);
ALTER TABLE "ClientContact" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ClientContact" ADD CONSTRAINT "ClientContact_effective_check" CHECK ("validTo" IS NULL OR "validFrom" IS NULL OR "validTo" >= "validFrom");
ALTER TABLE "ClientContact" ADD CONSTRAINT "ClientContact_detail_check" CHECK (
  ("phone" IS NULL OR length("phone") > 0) AND ("title" IS NULL OR length("title") > 0) AND
  ("signatoryAuthority" IS NULL OR length("signatoryAuthority") > 0) AND
  ("approvedScope" IS NULL OR length("approvedScope") BETWEEN 1 AND 10000000));
