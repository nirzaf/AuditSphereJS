BEGIN;

CREATE TABLE "AuditWorkprogramAdoption" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "catalogCode" varchar(64) NOT NULL CHECK (length(btrim("catalogCode")) > 0),
  "catalogVersion" integer NOT NULL CHECK ("catalogVersion" > 0),
  "catalogSha256" char(64) NOT NULL CHECK ("catalogSha256" ~ '^[a-f0-9]{64}$'),
  "procedureCount" integer NOT NULL CHECK ("procedureCount" >= 165),
  "adoptedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "adoptedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  version integer NOT NULL CHECK (version > 0),
  UNIQUE ("engagementId", version),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT
);

CREATE TABLE "AuditWorkprogramProcedure" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "adoptionId" uuid NOT NULL,
  "procedureCode" varchar(32) NOT NULL CHECK (length(btrim("procedureCode")) > 0),
  "areaCode" varchar(16) NOT NULL CHECK ("areaCode" ~ '^WF-(0[1-9]|1[0-9]|20)$'),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  title varchar(500) NOT NULL CHECK (length(btrim(title)) > 0),
  "duePhase" varchar(32) NOT NULL CHECK ("duePhase" IN ('PLANNING_APPROVAL', 'FIELDWORK_SUBMISSION', 'PRE_SIGNING_REVIEW', 'POST_SIGNING_BEFORE_RELEASE')),
  "isAdHoc" boolean NOT NULL DEFAULT false,
  "createdByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("adoptionId", "procedureCode"),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "clientId", "engagementId", "adoptionId") REFERENCES "AuditWorkprogramAdoption"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE INDEX "AuditWorkprogramProcedure_firmId_clientId_engagementId_ord_idx"
  ON "AuditWorkprogramProcedure"("firmId", "clientId", "engagementId", ordinal);

CREATE TABLE "AuditWorkprogramProcedureEvent" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "procedureId" uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  "eventKind" varchar(32) NOT NULL CHECK ("eventKind" IN ('SET_APPLICABILITY', 'SUBMIT_WORK', 'REVIEW_ACCEPT', 'REVIEW_RETURN')),
  applicability varchar(20) NOT NULL CHECK (applicability IN ('APPLICABLE', 'NOT_APPLICABLE')),
  status varchar(20) NOT NULL CHECK (status IN ('OPEN', 'SUBMITTED', 'REVIEWED', 'RETURNED', 'NOT_APPLICABLE')),
  "workPerformed" text NOT NULL DEFAULT '',
  "evidenceReferences" jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof("evidenceReferences") = 'array'),
  conclusion text NOT NULL DEFAULT '',
  rationale text NOT NULL DEFAULT '',
  "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "occurredAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("procedureId", revision),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "clientId", "engagementId", "procedureId") REFERENCES "AuditWorkprogramProcedure"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE INDEX "AuditWorkprogramProcedureEvent_firm_eng_proc_rev_idx"
  ON "AuditWorkprogramProcedureEvent"("firmId", "clientId", "engagementId", "procedureId", revision);

CREATE TRIGGER retain_audit_workprogram_adoption BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditWorkprogramAdoption"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_audit_workprogram_procedure BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditWorkprogramProcedure"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_audit_workprogram_procedure_event BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditWorkprogramProcedureEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

COMMIT;
