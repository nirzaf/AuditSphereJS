BEGIN;

CREATE TABLE "AuditWorkprogramSubmission" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "materialityAssessmentId" uuid NOT NULL,
  "programCode" varchar(80) NOT NULL CHECK (length(btrim("programCode")) > 0),
  "programVersion" integer NOT NULL CHECK ("programVersion" > 0),
  "submittedProcedureCount" integer NOT NULL CHECK ("submittedProcedureCount" > 0),
  "totalApplicableCount" integer NOT NULL CHECK ("totalApplicableCount" > 0 AND "submittedProcedureCount" = "totalApplicableCount"),
  "submissionDigest" char(64) NOT NULL CHECK ("submissionDigest" ~ '^[a-f0-9]{64}$'),
  "submittedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "submittedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  version integer NOT NULL CHECK (version > 0),
  UNIQUE ("engagementId", version),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT
);

CREATE INDEX "AuditWorkprogramSubmission_firmId_clientId_engagementId_ver_idx"
  ON "AuditWorkprogramSubmission"("firmId", "clientId", "engagementId", version);

CREATE TABLE "AuditWorkprogramApproval" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "workprogramSubmissionId" uuid NOT NULL,
  rationale varchar(2000) NOT NULL CHECK (length(btrim(rationale)) > 0),
  "approvedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "approvedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  version integer NOT NULL CHECK (version > 0),
  UNIQUE ("engagementId", version),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "clientId", "engagementId", "workprogramSubmissionId") REFERENCES "AuditWorkprogramSubmission"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE INDEX "AuditWorkprogramApproval_firmId_clientId_engagementId_ver_idx"
  ON "AuditWorkprogramApproval"("firmId", "clientId", "engagementId", version);

CREATE TABLE "SummaryReviewMemorandum" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "workprogramApprovalId" uuid NOT NULL,
  "materialityAssessmentId" uuid NOT NULL,
  recommendations text NOT NULL DEFAULT '' CHECK (length(recommendations) <= 8000),
  "contentSha256" char(64) NOT NULL CHECK ("contentSha256" ~ '^[a-f0-9]{64}$'),
  "compiledByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "compiledAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  version integer NOT NULL CHECK (version > 0),
  UNIQUE ("engagementId", version),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "clientId", "engagementId", "workprogramApprovalId") REFERENCES "AuditWorkprogramApproval"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE INDEX "SummaryReviewMemorandum_firmId_clientId_engagementId_ver_idx"
  ON "SummaryReviewMemorandum"("firmId", "clientId", "engagementId", version);

CREATE TABLE "AuditPartnerClearance" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "summaryReviewMemorandumId" uuid NOT NULL,
  "keyRiskAreasComment" varchar(2000) NOT NULL DEFAULT '',
  "notesComment" varchar(2000) NOT NULL DEFAULT '',
  "criticalConfirmationsCleared" boolean NOT NULL DEFAULT true,
  "clearedConfirmationCount" integer NOT NULL DEFAULT 0 CHECK ("clearedConfirmationCount" >= 0),
  "partnerUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "clearedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  version integer NOT NULL CHECK (version > 0),
  UNIQUE ("engagementId", version),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "clientId", "engagementId", "summaryReviewMemorandumId") REFERENCES "SummaryReviewMemorandum"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE INDEX "AuditPartnerClearance_firmId_clientId_engagementId_ver_idx"
  ON "AuditPartnerClearance"("firmId", "clientId", "engagementId", version);

CREATE TABLE "AuditEqrDecision" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "requestKey" uuid NOT NULL UNIQUE CHECK ("requestKey" <> '00000000-0000-0000-0000-000000000000'),
  "caseRevision" integer NOT NULL CHECK ("caseRevision" > 0),
  "factsDigest" char(64) NOT NULL CHECK ("factsDigest" ~ '^[a-f0-9]{64}$'),
  "reportDeliverableId" uuid,
  "reportSha256" char(64) CHECK ("reportSha256" IS NULL OR "reportSha256" ~ '^[a-f0-9]{64}$'),
  status varchar(32) NOT NULL CHECK (status IN ('IN_PROGRESS', 'CHANGES_REQUESTED', 'CONCURRED')),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 8000),
  "findingsDiscussed" boolean NOT NULL,
  "reviewerUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "decidedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("engagementId", "caseRevision"),
  CHECK (("reportDeliverableId" IS NULL) = ("reportSha256" IS NULL)),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT
);

CREATE INDEX "AuditEqrDecision_firmId_clientId_engagementId_caseRevision_idx"
  ON "AuditEqrDecision"("firmId", "clientId", "engagementId", "caseRevision");

CREATE TRIGGER retain_audit_workprogram_submission BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditWorkprogramSubmission"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_audit_workprogram_approval BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditWorkprogramApproval"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_summary_review_memorandum BEFORE UPDATE OR DELETE OR TRUNCATE ON "SummaryReviewMemorandum"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_audit_partner_clearance BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditPartnerClearance"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_audit_eqr_decision BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditEqrDecision"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

COMMIT;
