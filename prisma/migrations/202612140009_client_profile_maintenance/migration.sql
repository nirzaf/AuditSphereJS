-- Source PracticeClient profile fields maintained through the reviewed profile workspace.
ALTER TABLE "Client" ADD COLUMN "commercialName" TEXT;
ALTER TABLE "Client" ADD COLUMN "registrationNumber" TEXT;
ALTER TABLE "Client" ADD COLUMN "jurisdiction" TEXT;
ALTER TABLE "Client" ADD COLUMN "restrictedProfile" TEXT;

CREATE TABLE "ClientMaintenanceReceipt" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "contactId" UUID,
    "operationKind" VARCHAR(16) NOT NULL,
    "actorId" UUID NOT NULL,
    "actorGeneration" VARCHAR(64) NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" CHAR(64) NOT NULL,
    "previousGeneration" BIGINT NOT NULL,
    "resultGeneration" BIGINT NOT NULL,
    "beforeJson" TEXT NOT NULL,
    "afterJson" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "ClientMaintenanceReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientMaintenanceReceipt_kind_check" CHECK (
      ("operationKind" = 'PROFILE' AND "contactId" IS NULL) OR ("operationKind" = 'CONTACT' AND "contactId" IS NOT NULL)),
    CONSTRAINT "ClientMaintenanceReceipt_hash_check" CHECK ("requestHash" ~ '^[0-9a-f]{64}$' AND "reviewBasis" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "ClientMaintenanceReceipt_generation_check" CHECK ("previousGeneration" >= 1 AND "resultGeneration" = "previousGeneration" + 1),
    CONSTRAINT "ClientMaintenanceReceipt_json_check" CHECK (char_length("beforeJson") <= 10000000 AND char_length("afterJson") <= 10000000)
);

CREATE UNIQUE INDEX "ClientMaintenanceReceipt_firmId_actorId_requestId_key" ON "ClientMaintenanceReceipt"("firmId", "actorId", "requestId");
CREATE INDEX "ClientMaintenanceReceipt_firmId_clientId_idx" ON "ClientMaintenanceReceipt"("firmId", "clientId");

ALTER TABLE "ClientMaintenanceReceipt" ADD CONSTRAINT "ClientMaintenanceReceipt_firmId_clientId_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ClientMaintenanceReceipt" ADD CONSTRAINT "ClientMaintenanceReceipt_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- A contact receipt names a contact of its own firm and client, never another's.
ALTER TABLE "ClientMaintenanceReceipt" ADD CONSTRAINT "ClientMaintenanceReceipt_contact_scope_fkey" FOREIGN KEY ("firmId", "clientId", "contactId") REFERENCES "ClientContact"("firmId", "clientId", "id") ON DELETE RESTRICT;

-- Receipts are immutable once written.
CREATE FUNCTION prevent_client_maintenance_receipt_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Client maintenance receipts are append-only'; END;
$$;
CREATE TRIGGER client_maintenance_receipt_append_only BEFORE UPDATE OR DELETE ON "ClientMaintenanceReceipt"
FOR EACH ROW EXECUTE FUNCTION prevent_client_maintenance_receipt_mutation();
