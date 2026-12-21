-- Existing profiles keep their exact activation. Earlier audits can instead
-- reference their issued letter in the same firm, client and engagement.
CREATE UNIQUE INDEX audit_profile_letter_scope ON "EngagementLetterRecord" ("firmId","clientId","engagementId",id);
ALTER TABLE "AuditReportingProfile"
  ALTER COLUMN "activationId" DROP NOT NULL,
  ADD COLUMN "issuedLetterId" uuid,
  ADD CONSTRAINT audit_profile_one_source CHECK (num_nonnulls("activationId","issuedLetterId") = 1),
  ADD CONSTRAINT audit_profile_letter FOREIGN KEY ("firmId","clientId","engagementId","issuedLetterId")
    REFERENCES "EngagementLetterRecord" ("firmId","clientId","engagementId",id) ON DELETE RESTRICT;
