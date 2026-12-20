BEGIN;

CREATE TYPE "PracticeReportingPreviewMode" AS ENUM ('SHOW_PREVIEW', 'HIDE_PREVIEW');

-- Firm-level proposal and approval events. Do not manufacture an engagement audit
-- event for a Finance presentation decision with no engagement of its own.
CREATE TABLE "PracticeReportingPreviewProposal" (
  "id" uuid PRIMARY KEY,
  "firmId" uuid NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "version" bigint NOT NULL,
  "baseApprovedVersion" bigint NOT NULL,
  "mode" "PracticeReportingPreviewMode" NOT NULL,
  "proposedByUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "proposedAt" timestamptz(6) NOT NULL,
  "reason" varchar(500) NOT NULL,
  CONSTRAINT "practice_preview_proposal_version" CHECK ("baseApprovedVersion" >= 0 AND "version" > "baseApprovedVersion"),
  CONSTRAINT "practice_preview_proposal_reason" CHECK (char_length(btrim("reason")) BETWEEN 10 AND 500),
  CONSTRAINT "practice_preview_proposal_scope_version" UNIQUE ("firmId", "version"),
  CONSTRAINT "practice_preview_proposal_binding" UNIQUE ("firmId", "id", "version", "mode", "proposedByUserId")
);

CREATE TABLE "PracticeReportingPreviewApproval" (
  "proposalId" uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "version" bigint NOT NULL,
  "mode" "PracticeReportingPreviewMode" NOT NULL,
  "proposedByUserId" uuid NOT NULL,
  "approvedByUserId" uuid NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "approvedAt" timestamptz(6) NOT NULL,
  "reason" varchar(500) NOT NULL,
  CONSTRAINT "practice_preview_approval_version" UNIQUE ("firmId", "version"),
  CONSTRAINT "practice_preview_approval_source" FOREIGN KEY ("firmId", "proposalId", "version", "mode", "proposedByUserId")
    REFERENCES "PracticeReportingPreviewProposal"("firmId", "id", "version", "mode", "proposedByUserId") ON DELETE RESTRICT,
  CONSTRAINT "practice_preview_approval_independent" CHECK ("proposedByUserId" <> "approvedByUserId"),
  CONSTRAINT "practice_preview_approval_reason" CHECK (char_length(btrim("reason")) BETWEEN 10 AND 500)
);

CREATE TRIGGER practice_preview_proposal_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "PracticeReportingPreviewProposal"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER practice_preview_approval_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "PracticeReportingPreviewApproval"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

DO $practice_preview_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'auditsphere_api') THEN
    GRANT SELECT, INSERT ON "PracticeReportingPreviewProposal", "PracticeReportingPreviewApproval" TO auditsphere_api;
  END IF;
END;
$practice_preview_grants$;

COMMIT;
