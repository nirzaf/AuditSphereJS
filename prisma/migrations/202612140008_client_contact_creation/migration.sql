-- Reviewed client contact creation for the ported AuditSphere UI (source ClientContactCreationWorkspace).

-- The source's "primary contact" is one per client. This application's isPrimary marks the primary
-- contact for a dispatch routing role (one per client and role), which document dispatch relies on,
-- so the client-level primary is kept separately and the two never overwrite each other (decision D-P6).
ALTER TABLE "ClientContact" ADD COLUMN "clientPrimary" BOOLEAN NOT NULL DEFAULT false;

-- The source's contact role is free text ("Finance Director"). It is kept in "contactRole"; "role"
-- stays the dispatch routing role and becomes optional, so a contact created from the UI is not a
-- dispatch recipient until someone gives it a routing role. Dispatch contacts keep their stricter
-- name and email rules; other contacts follow the source's rules.
ALTER TABLE "ClientContact" ADD COLUMN "contactRole" TEXT;
ALTER TABLE "ClientContact" ALTER COLUMN "role" DROP NOT NULL;
ALTER TABLE "ClientContact" DROP CONSTRAINT "ClientContact_name_check";
ALTER TABLE "ClientContact" DROP CONSTRAINT "ClientContact_email_check";
ALTER TABLE "ClientContact" ADD CONSTRAINT "ClientContact_name_check" CHECK (
  length("name") <= 200 AND length("name") >= CASE WHEN "role" IS NULL THEN 1 ELSE 2 END);
ALTER TABLE "ClientContact" ADD CONSTRAINT "ClientContact_email_check" CHECK (
  length("email") <= 254 AND "email" ~ CASE WHEN "role" IS NULL THEN '^[^@[:space:]]+@[^@[:space:]]+$' ELSE '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' END);
ALTER TABLE "ClientContact" ADD CONSTRAINT "ClientContact_routing_check" CHECK ("role" IS NOT NULL OR "contactRole" IS NOT NULL);
ALTER TABLE "ClientContact" ADD CONSTRAINT "ClientContact_contactRole_check" CHECK ("contactRole" IS NULL OR length("contactRole") BETWEEN 1 AND 200);
CREATE UNIQUE INDEX client_contact_client_primary_idx ON "ClientContact" ("clientId") WHERE "clientPrimary";
CREATE UNIQUE INDEX "ClientContact_firmId_clientId_id_key" ON "ClientContact"("firmId", "clientId", "id");

CREATE TABLE "ClientContactCreation" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "contactId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorGeneration" VARCHAR(64) NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" CHAR(64) NOT NULL,
    "previousGeneration" BIGINT NOT NULL,
    "resultGeneration" BIGINT NOT NULL,
    "fields" JSONB NOT NULL,
    "previousPrimary" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "ClientContactCreation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientContactCreation_hash_check" CHECK ("requestHash" ~ '^[0-9a-f]{64}$' AND "reviewBasis" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "ClientContactCreation_generation_check" CHECK ("previousGeneration" >= 1 AND "resultGeneration" = "previousGeneration" + 1)
);

CREATE UNIQUE INDEX "ClientContactCreation_contactId_key" ON "ClientContactCreation"("contactId");
CREATE UNIQUE INDEX "ClientContactCreation_firmId_actorId_requestId_key" ON "ClientContactCreation"("firmId", "actorId", "requestId");

ALTER TABLE "ClientContactCreation" ADD CONSTRAINT "ClientContactCreation_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "ClientContact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientContactCreation" ADD CONSTRAINT "ClientContactCreation_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- The receipt names the contact's own firm and client, never another's.
ALTER TABLE "ClientContactCreation" ADD CONSTRAINT "ClientContactCreation_contact_scope_fkey" FOREIGN KEY ("firmId", "clientId", "contactId") REFERENCES "ClientContact"("firmId", "clientId", "id") ON DELETE RESTRICT;

-- Receipts are immutable once written.
CREATE FUNCTION prevent_client_contact_creation_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Client contact creation receipts are append-only'; END;
$$;
CREATE TRIGGER client_contact_creation_append_only BEFORE UPDATE OR DELETE ON "ClientContactCreation"
FOR EACH ROW EXECUTE FUNCTION prevent_client_contact_creation_mutation();
