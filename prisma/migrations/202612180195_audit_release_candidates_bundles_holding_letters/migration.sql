BEGIN;

CREATE TABLE "AuditHoldingLetter" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "deliverableId" uuid NOT NULL,
  "outstandingCount" integer NOT NULL CHECK ("outstandingCount" > 0),
  "confirmationCaseIds" jsonb NOT NULL,
  "contentSha256" char(64) NOT NULL CHECK ("contentSha256" ~ '^[0-9a-f]{64}$'),
  "issuedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "issuedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  "requestKey" uuid NOT NULL,
  CONSTRAINT "audit_holding_letter_req_key" UNIQUE ("firmId", "engagementId", "requestKey"),
  CONSTRAINT "audit_holding_letter_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT
);

CREATE INDEX "audit_holding_letter_eng_idx"
  ON "AuditHoldingLetter"("firmId", "clientId", "engagementId", "issuedAt");

CREATE TABLE "AuditReleaseCandidate" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "financialPackageId" uuid NOT NULL,
  "targetKind" varchar(40) NOT NULL CHECK ("targetKind" IN ('FINANCIAL_PACKAGE')),
  "targetRevision" integer NOT NULL CHECK ("targetRevision" >= 1),
  revision integer NOT NULL CHECK (revision >= 1),
  status varchar(32) NOT NULL CHECK (status IN ('READY', 'ISSUED')),
  "manifestDigest" char(64) NOT NULL CHECK ("manifestDigest" ~ '^[0-9a-f]{64}$'),
  "preflightReady" boolean NOT NULL DEFAULT false,
  "releaseId" uuid NULL,
  "createdByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  "issuedAt" timestamptz(6) NULL,
  CONSTRAINT "audit_rel_candidate_scope_key" UNIQUE ("firmId", "clientId", "engagementId", id),
  CONSTRAINT "audit_rel_candidate_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  CONSTRAINT "audit_rel_candidate_release_fk" FOREIGN KEY ("firmId", "clientId", "engagementId", "releaseId") REFERENCES "AuditDeliverableRelease"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE INDEX "audit_rel_candidate_eng_idx"
  ON "AuditReleaseCandidate"("firmId", "clientId", "engagementId", "createdAt");

CREATE TABLE "AuditReleaseCheckpoint" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "candidateId" uuid NOT NULL,
  "candidateRevision" integer NOT NULL CHECK ("candidateRevision" >= 1),
  "manifestDigest" char(64) NOT NULL CHECK ("manifestDigest" ~ '^[0-9a-f]{64}$'),
  "manifestByteCount" integer NOT NULL CHECK ("manifestByteCount" > 0),
  state varchar(32) NOT NULL CHECK (state IN ('VERIFIED')),
  "authorizedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "verifiedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  "requestKey" uuid NOT NULL,
  CONSTRAINT "audit_rel_ckpt_req_key" UNIQUE ("firmId", "candidateId", "requestKey"),
  CONSTRAINT "audit_rel_ckpt_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  CONSTRAINT "audit_rel_ckpt_cand_fk" FOREIGN KEY ("firmId", "clientId", "engagementId", "candidateId") REFERENCES "AuditReleaseCandidate"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE INDEX "audit_rel_ckpt_cand_idx"
  ON "AuditReleaseCheckpoint"("firmId", "clientId", "engagementId", "candidateId", "verifiedAt");

CREATE TABLE "PortalBundleAcknowledgment" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "bundleId" uuid NOT NULL,
  "portalUserId" uuid NOT NULL REFERENCES "PortalUser"(id) ON DELETE RESTRICT,
  "contentSha256" char(64) NOT NULL CHECK ("contentSha256" ~ '^[0-9a-f]{64}$'),
  "manifestSha256" char(64) NOT NULL CHECK ("manifestSha256" ~ '^[0-9a-f]{64}$'),
  "acknowledgedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "portal_bundle_ack_user_key" UNIQUE ("firmId", "bundleId", "portalUserId"),
  CONSTRAINT "portal_bundle_ack_eng_fk" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT,
  CONSTRAINT "portal_bundle_ack_rel_fk" FOREIGN KEY ("firmId", "clientId", "engagementId", "bundleId") REFERENCES "AuditDeliverableRelease"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE INDEX "portal_bundle_ack_bundle_idx"
  ON "PortalBundleAcknowledgment"("firmId", "clientId", "engagementId", "bundleId");

CREATE TRIGGER retain_audit_holding_letter BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditHoldingLetter"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_audit_release_checkpoint BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditReleaseCheckpoint"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_portal_bundle_acknowledgment BEFORE UPDATE OR DELETE OR TRUNCATE ON "PortalBundleAcknowledgment"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

COMMIT;
