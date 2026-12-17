-- Administrator oversight access evidence (source AdministratorOversightAccessEvidence and
-- administrator_oversight_access_events, docs/parity D-P64). One immutable row for each registered read-only
-- oversight projection a firm-wide Administrator was authorized to see. It holds no query text or document content.
CREATE TABLE "AdministratorOversightAccessEvent" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "actorUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "sessionEpoch" BIGINT NOT NULL,
  "requestId" UUID NOT NULL,
  "operation" VARCHAR(100) NOT NULL,
  "resourceKind" VARCHAR(30) NOT NULL,
  "resourceId" UUID,
  "outcome" VARCHAR(30) NOT NULL DEFAULT 'DISCLOSURE_AUTHORIZED',
  "authorizedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "AdministratorOversightAccessEvent_values_check" CHECK (
    "sessionEpoch" >= 1 AND length("operation") BETWEEN 1 AND 100 AND
    "resourceKind" IN ('FIRM', 'INVOICE', 'GROUP', 'CONSOLIDATION_SCOPE', 'EXTERNAL_PACK') AND
    (("resourceKind" = 'FIRM' AND "resourceId" IS NULL) OR ("resourceKind" <> 'FIRM' AND "resourceId" IS NOT NULL)) AND
    "outcome" = 'DISCLOSURE_AUTHORIZED')
);
CREATE UNIQUE INDEX "AdministratorOversightAccessEvent_firmId_requestId_key" ON "AdministratorOversightAccessEvent"("firmId", "requestId");
CREATE INDEX "AdministratorOversightAccessEvent_firmId_authorizedAt_id_idx" ON "AdministratorOversightAccessEvent"("firmId", "authorizedAt", "id");
CREATE INDEX "AdministratorOversightAccessEvent_firmId_actorUserId_idx" ON "AdministratorOversightAccessEvent"("firmId", "actorUserId");

CREATE FUNCTION administrator_oversight_access_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Administrator oversight access evidence is immutable.' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER administrator_oversight_access_immutable BEFORE UPDATE OR DELETE ON "AdministratorOversightAccessEvent"
  FOR EACH ROW EXECUTE FUNCTION administrator_oversight_access_guard();
CREATE TRIGGER administrator_oversight_access_no_truncate BEFORE TRUNCATE ON "AdministratorOversightAccessEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION administrator_oversight_access_guard();
