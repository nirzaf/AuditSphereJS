-- Purpose-specific correspondence routing for the ported AuditSphere UI (source ClientContactRouting).
-- A routing names one contact of its own client for one correspondence purpose over an optional date
-- range. It is never edited: assigning a new primary demotes the earlier primary, and revocation
-- records who revoked it, when and why. These routings are separate from the dispatch routing role on
-- ClientContact (decision D-P6).
CREATE TABLE "ClientContactRouting" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "clientContactId" UUID NOT NULL,
    "purpose" VARCHAR(32) NOT NULL,
    "effectiveFrom" DATE,
    "effectiveTo" DATE,
    "isPrimaryForPurpose" BOOLEAN NOT NULL,
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedBy" UUID,
    "revokedAt" TIMESTAMPTZ(6),
    "revocationReason" TEXT,
    CONSTRAINT "ClientContactRouting_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientContactRouting_purpose_check" CHECK ("purpose" IN ('COMMERCIAL', 'FINANCE', 'AUDIT_FIELDWORK', 'COMPLETION')),
    CONSTRAINT "ClientContactRouting_effective_check" CHECK ("effectiveTo" IS NULL OR "effectiveFrom" IS NULL OR "effectiveTo" >= "effectiveFrom"),
    CONSTRAINT "ClientContactRouting_revocation_check" CHECK (
      ("revokedAt" IS NULL AND "revokedBy" IS NULL AND "revocationReason" IS NULL) OR
      ("revokedAt" IS NOT NULL AND "revokedBy" IS NOT NULL AND length("revocationReason") BETWEEN 1 AND 2000))
);

CREATE INDEX "ClientContactRouting_firmId_clientId_purpose_idx" ON "ClientContactRouting"("firmId", "clientId", "purpose") WHERE "revokedAt" IS NULL;
-- One current primary recipient per client and purpose (the source keeps this by locking; here the database holds it too).
CREATE UNIQUE INDEX "ClientContactRouting_primary_key" ON "ClientContactRouting"("firmId", "clientId", "purpose") WHERE "revokedAt" IS NULL AND "isPrimaryForPurpose";
CREATE INDEX "ClientContactRouting_clientContactId_idx" ON "ClientContactRouting"("clientContactId");

ALTER TABLE "ClientContactRouting" ADD CONSTRAINT "ClientContactRouting_firmId_clientId_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- A routing names a contact of its own firm and client, never another's.
ALTER TABLE "ClientContactRouting" ADD CONSTRAINT "ClientContactRouting_contact_scope_fkey" FOREIGN KEY ("firmId", "clientId", "clientContactId") REFERENCES "ClientContact"("firmId", "clientId", "id") ON DELETE RESTRICT;
ALTER TABLE "ClientContactRouting" ADD CONSTRAINT "ClientContactRouting_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientContactRouting" ADD CONSTRAINT "ClientContactRouting_revokedBy_fkey" FOREIGN KEY ("revokedBy") REFERENCES "User"("id") ON DELETE RESTRICT;

-- A routing is history: it is never deleted, only demoted from primary while current, or revoked once.
CREATE FUNCTION guard_client_contact_routing_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Client contact routings are retained history'; END IF;
  IF OLD."revokedAt" IS NOT NULL THEN RAISE EXCEPTION 'A revoked client contact routing is immutable'; END IF;
  IF (NEW."id", NEW."firmId", NEW."clientId", NEW."clientContactId", NEW."purpose", NEW."effectiveFrom", NEW."effectiveTo", NEW."createdBy", NEW."createdAt")
     IS DISTINCT FROM (OLD."id", OLD."firmId", OLD."clientId", OLD."clientContactId", OLD."purpose", OLD."effectiveFrom", OLD."effectiveTo", OLD."createdBy", OLD."createdAt")
     OR (NEW."isPrimaryForPurpose" AND NOT OLD."isPrimaryForPurpose") THEN
    RAISE EXCEPTION 'A client contact routing can only be demoted or revoked';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER client_contact_routing_history BEFORE UPDATE OR DELETE ON "ClientContactRouting"
FOR EACH ROW EXECUTE FUNCTION guard_client_contact_routing_change();
