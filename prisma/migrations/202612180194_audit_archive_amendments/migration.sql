BEGIN;

CREATE TABLE "AuditArchiveAmendment" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  reason varchar(2000) NOT NULL CHECK (length(btrim(reason)) > 0),
  "requestedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "requestedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  CONSTRAINT "audit_archive_amendment_engagement_fk" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT
);

CREATE INDEX "AuditArchiveAmendment_firm_client_eng_req_idx"
  ON "AuditArchiveAmendment"("firmId", "clientId", "engagementId", "requestedAt");

CREATE TABLE "AuditArchiveAmendmentEvent" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "amendmentId" uuid NOT NULL,
  kind varchar(20) NOT NULL CHECK (kind IN ('APPROVED', 'CLOSED')),
  "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "occurredAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("amendmentId", kind),
  CONSTRAINT "audit_archive_amendment_ev_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  CONSTRAINT "audit_archive_amendment_event_fk" FOREIGN KEY ("firmId", "clientId", "engagementId", "amendmentId") REFERENCES "AuditArchiveAmendment"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE INDEX "AuditArchiveAmendmentEvent_firm_client_eng_amend_idx"
  ON "AuditArchiveAmendmentEvent"("firmId", "clientId", "engagementId", "amendmentId");

CREATE TRIGGER retain_audit_archive_amendment BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditArchiveAmendment"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_audit_archive_amendment_event BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditArchiveAmendmentEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

COMMIT;
