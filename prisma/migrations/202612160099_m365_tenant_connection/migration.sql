-- Microsoft 365 tenant connection (source Microsoft365SetupDraft, Microsoft365ConnectionRevision, TenantConsentAttempt,
-- TenantCapabilityVerification, IntegrationVerificationEvidence and Microsoft365AdministrationEvent, docs/parity C03 and
-- D-P56). Only digests of consent state and nonce values are stored; no token, code or credential is ever kept.
CREATE TABLE "M365ConnectionRevision" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "revision" BIGINT NOT NULL,
  "tenantId" UUID NOT NULL,
  "loginClientIdReference" VARCHAR(500) NOT NULL,
  "runtimeCredentialReference" VARCHAR(500) NOT NULL,
  "cloudProfile" VARCHAR(16) NOT NULL DEFAULT 'PUBLIC',
  "state" VARCHAR(24) NOT NULL,
  "consentState" VARCHAR(16) NOT NULL DEFAULT 'REQUIRED',
  "createdByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "approvedByUserId" UUID REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "verifiedAt" TIMESTAMPTZ(6),
  "activatedAt" TIMESTAMPTZ(6),
  CONSTRAINT "M365ConnectionRevision_revision_key" UNIQUE ("firmId", "revision"),
  CONSTRAINT "M365ConnectionRevision_content_check" CHECK (
    "revision" >= 1 AND "cloudProfile" = 'PUBLIC' AND
    "state" IN ('DRAFT', 'VALIDATING', 'VERIFIED', 'ACTIVE', 'CONSENT_REQUIRED', 'SUSPENDED', 'BLOCKED') AND
    "consentState" IN ('REQUIRED', 'VERIFIED') AND
    length(btrim("loginClientIdReference")) BETWEEN 1 AND 500 AND length(btrim("runtimeCredentialReference")) BETWEEN 1 AND 500 AND
    "loginClientIdReference" !~ '[\r\n]' AND "runtimeCredentialReference" !~ '[\r\n]')
);

CREATE TABLE "M365SetupDraft" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "setupSessionId" UUID NOT NULL REFERENCES "M365SetupSession"("id") ON DELETE RESTRICT,
  "revision" BIGINT NOT NULL DEFAULT 1,
  "state" VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
  "expectedTenantId" UUID,
  "tenantDisplayName" VARCHAR(300),
  "siteUrl" VARCHAR(2048),
  "siteId" VARCHAR(500),
  "driveId" VARCHAR(500),
  "rootFolderId" VARCHAR(500),
  "connectionRevisionId" UUID REFERENCES "M365ConnectionRevision"("id") ON DELETE RESTRICT,
  "accessProfile" VARCHAR(32) NOT NULL DEFAULT 'APP_MEDIATED',
  "mailState" VARCHAR(16) NOT NULL DEFAULT 'NOT_CONFIGURED',
  "recordsState" VARCHAR(16) NOT NULL DEFAULT 'NOT_CONFIGURED',
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "M365SetupDraft_session_key" UNIQUE ("setupSessionId"),
  CONSTRAINT "M365SetupDraft_content_check" CHECK (
    "revision" >= 1 AND
    "state" IN ('DRAFT', 'VALIDATING', 'VERIFIED', 'ACTIVE', 'CONSENT_REQUIRED', 'SUSPENDED', 'BLOCKED') AND
    "accessProfile" IN ('APP_MEDIATED', 'DIRECT_STAFF_COLLABORATION') AND
    "mailState" IN ('CONFIGURED', 'NOT_CONFIGURED') AND "recordsState" IN ('CONFIGURED', 'NOT_CONFIGURED') AND
    ("tenantDisplayName" IS NULL OR (length(btrim("tenantDisplayName")) BETWEEN 1 AND 300 AND
      "tenantDisplayName" = btrim("tenantDisplayName") AND "tenantDisplayName" !~ '[[:cntrl:]]')) AND
    ("siteUrl" IS NULL OR "siteUrl" ~* '^https://[^/@[:space:]]+') AND "updatedAt" >= "createdAt")
);
CREATE INDEX "M365SetupDraft_firm_idx" ON "M365SetupDraft" ("firmId", "updatedAt");

-- Every existing setup session gets its draft, as the source creates one with each claimed session.
INSERT INTO "M365SetupDraft" ("id", "firmId", "setupSessionId", "createdAt", "updatedAt")
SELECT gen_random_uuid(), s."firmId", s."id", s."claimedAt", s."claimedAt" FROM "M365SetupSession" s;

CREATE TABLE "M365TenantConsentAttempt" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "setupDraftId" UUID NOT NULL REFERENCES "M365SetupDraft"("id") ON DELETE RESTRICT,
  "initiatedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "initiatingSessionGeneration" VARCHAR(32) NOT NULL,
  "initiatorObjectId" UUID NOT NULL,
  "expectedTenantId" UUID NOT NULL,
  "applicationClientId" UUID NOT NULL,
  "stateHash" CHAR(64) NOT NULL,
  "state" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  "expiresAt" TIMESTAMPTZ(6) NOT NULL,
  "returnedAt" TIMESTAMPTZ(6),
  "returnedTenantId" UUID,
  "identityStateHash" CHAR(64),
  "nonceHash" CHAR(64),
  "identityExpiresAt" TIMESTAMPTZ(6),
  "consentingTenantId" UUID,
  "consentingObjectId" UUID,
  "consentVerifiedAt" TIMESTAMPTZ(6),
  CONSTRAINT "M365TenantConsentAttempt_state_key" UNIQUE ("firmId", "stateHash"),
  CONSTRAINT "M365TenantConsentAttempt_content_check" CHECK (
    "state" IN ('PENDING', 'RETURNED_UNVERIFIED', 'DENIED', 'EXPIRED', 'IDENTITY_PENDING', 'CONSENT_VERIFIED') AND
    "stateHash" ~ '^[0-9a-f]{64}$' AND ("identityStateHash" IS NULL OR "identityStateHash" ~ '^[0-9a-f]{64}$') AND
    ("nonceHash" IS NULL OR "nonceHash" ~ '^[0-9a-f]{64}$') AND "expiresAt" > "createdAt" AND
    (("identityStateHash" IS NULL) = ("nonceHash" IS NULL) AND ("nonceHash" IS NULL) = ("identityExpiresAt" IS NULL)) AND
    (("state" = 'CONSENT_VERIFIED') = ("consentVerifiedAt" IS NOT NULL)) AND
    (("consentVerifiedAt" IS NULL) = ("consentingTenantId" IS NULL) AND ("consentingTenantId" IS NULL) = ("consentingObjectId" IS NULL)) AND
    ("consentVerifiedAt" IS NULL OR ("consentingTenantId" = "expectedTenantId" AND "identityStateHash" IS NOT NULL)))
);
CREATE UNIQUE INDEX "M365TenantConsentAttempt_identity_state_key" ON "M365TenantConsentAttempt" ("firmId", "identityStateHash")
  WHERE "identityStateHash" IS NOT NULL;
CREATE INDEX "M365TenantConsentAttempt_draft_idx" ON "M365TenantConsentAttempt" ("firmId", "setupDraftId", "createdAt");

-- An attempt moves forward only: a returned claim, then the identity leg, then a verified or refused end.
CREATE FUNCTION m365_tenant_consent_attempt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Microsoft 365 consent attempts are retained' USING ERRCODE = '55000';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."setupDraftId" <> OLD."setupDraftId" OR
     NEW."initiatedByUserId" <> OLD."initiatedByUserId" OR NEW."initiatingSessionGeneration" <> OLD."initiatingSessionGeneration" OR
     NEW."initiatorObjectId" <> OLD."initiatorObjectId" OR NEW."expectedTenantId" <> OLD."expectedTenantId" OR
     NEW."applicationClientId" <> OLD."applicationClientId" OR NEW."stateHash" <> OLD."stateHash" OR
     NEW."createdAt" <> OLD."createdAt" OR NEW."expiresAt" <> OLD."expiresAt" OR
     (OLD."returnedAt" IS NOT NULL AND (NEW."returnedAt" IS DISTINCT FROM OLD."returnedAt" OR
       NEW."returnedTenantId" IS DISTINCT FROM OLD."returnedTenantId")) OR
     (OLD."identityStateHash" IS NOT NULL AND (NEW."identityStateHash" IS DISTINCT FROM OLD."identityStateHash" OR
       NEW."nonceHash" IS DISTINCT FROM OLD."nonceHash" OR NEW."identityExpiresAt" IS DISTINCT FROM OLD."identityExpiresAt")) OR
     OLD."state" IN ('CONSENT_VERIFIED', 'EXPIRED') OR
     NOT ((OLD."state" = NEW."state") OR
       (OLD."state" = 'PENDING' AND NEW."state" IN ('RETURNED_UNVERIFIED', 'DENIED', 'EXPIRED')) OR
       (OLD."state" = 'RETURNED_UNVERIFIED' AND NEW."state" = 'IDENTITY_PENDING') OR
       (OLD."state" = 'IDENTITY_PENDING' AND NEW."state" IN ('DENIED', 'EXPIRED')) OR
       (OLD."state" = 'DENIED' AND OLD."identityStateHash" IS NOT NULL AND NEW."state" = 'CONSENT_VERIFIED')) THEN
    RAISE EXCEPTION 'Microsoft 365 consent attempts move forward only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "M365TenantConsentAttempt_guard" BEFORE UPDATE OR DELETE ON "M365TenantConsentAttempt"
  FOR EACH ROW EXECUTE FUNCTION m365_tenant_consent_attempt_guard();

CREATE TABLE "M365TenantCapabilityVerification" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "connectionRevisionId" UUID REFERENCES "M365ConnectionRevision"("id") ON DELETE RESTRICT,
  "consentAttemptId" UUID REFERENCES "M365TenantConsentAttempt"("id") ON DELETE RESTRICT,
  "tenantId" UUID NOT NULL,
  "capability" VARCHAR(40) NOT NULL,
  "permission" VARCHAR(100) NOT NULL,
  "state" VARCHAR(24) NOT NULL,
  "diagnosticCode" VARCHAR(100) NOT NULL,
  "providerCorrelationId" VARCHAR(200),
  "observedByUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "observedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "M365TenantCapabilityVerification_content_check" CHECK (
    "capability" IN ('SIGN_IN', 'DIRECTORY_READ', 'SELECTED_SITE', 'OUTBOUND_MAIL', 'TENANT_USER_PROVISIONING', 'GUEST_INVITATION', 'GROUP_MEMBERSHIP') AND
    "state" IN ('VERIFIED', 'NOT_GRANTED', 'FAILED', 'BLOCKED_EXTERNAL') AND
    "diagnosticCode" ~ '^[A-Za-z0-9._-]{1,100}$')
);
CREATE INDEX "M365TenantCapabilityVerification_current_idx"
  ON "M365TenantCapabilityVerification" ("firmId", "tenantId", "connectionRevisionId", "consentAttemptId", "observedAt" DESC, "id" DESC);

CREATE TABLE "M365IntegrationVerificationEvidence" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "setupDraftId" UUID NOT NULL REFERENCES "M365SetupDraft"("id") ON DELETE RESTRICT,
  "connectionRevisionId" UUID REFERENCES "M365ConnectionRevision"("id") ON DELETE RESTRICT,
  "resourceKind" VARCHAR(24) NOT NULL,
  "resourceId" VARCHAR(500) NOT NULL,
  "operation" VARCHAR(100) NOT NULL,
  "identityReference" VARCHAR(500) NOT NULL,
  "result" VARCHAR(16) NOT NULL,
  "evidenceReference" VARCHAR(1000) NOT NULL,
  "observedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "M365IntegrationVerificationEvidence_content_check" CHECK (
    "resourceKind" IN ('TENANT', 'SITE', 'DRIVE', 'ROOT', 'DIRECTORY') AND "result" IN ('PASS', 'FAIL', 'BLOCKED') AND
    length(btrim("resourceId")) > 0 AND length(btrim("operation")) > 0 AND length(btrim("identityReference")) > 0 AND
    length(btrim("evidenceReference")) > 0)
);
CREATE INDEX "M365IntegrationVerificationEvidence_draft_idx"
  ON "M365IntegrationVerificationEvidence" ("firmId", "setupDraftId", "connectionRevisionId", "observedAt");

CREATE TABLE "M365AdministrationEvent" (
  "id" UUID NOT NULL PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"("id") ON DELETE RESTRICT,
  "actorUserId" UUID NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "operation" VARCHAR(100) NOT NULL,
  "setupRequestId" UUID,
  "setupRequestHash" CHAR(64),
  "setupDraftId" UUID REFERENCES "M365SetupDraft"("id") ON DELETE RESTRICT,
  "setupRevisionAfter" BIGINT,
  "targetTenantId" UUID,
  "targetObjectId" VARCHAR(200),
  "targetUserId" UUID,
  "oldState" VARCHAR(300) NOT NULL,
  "newState" VARCHAR(300) NOT NULL,
  "roleScopeChange" VARCHAR(600),
  "reason" VARCHAR(1000) NOT NULL,
  "externalOperationId" UUID,
  "providerCorrelationId" VARCHAR(200),
  "result" VARCHAR(60) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "M365AdministrationEvent_content_check" CHECK (
    length("operation") > 0 AND length("oldState") > 0 AND length("newState") > 0 AND length("reason") > 0 AND
    length("result") > 0 AND
    (("setupRequestId" IS NULL) = ("setupRequestHash" IS NULL)) AND
    ("setupRequestHash" IS NULL OR "setupRequestHash" ~ '^[0-9a-f]{64}$'))
);
CREATE UNIQUE INDEX "M365AdministrationEvent_setup_request_key"
  ON "M365AdministrationEvent" ("firmId", "actorUserId", "operation", "setupRequestId") WHERE "setupRequestId" IS NOT NULL;
CREATE INDEX "M365AdministrationEvent_firm_idx" ON "M365AdministrationEvent" ("firmId", "createdAt");

-- Verification rows, verification evidence and administration events are evidence: never changed or removed.
CREATE FUNCTION m365_append_only_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Microsoft 365 % rows are retained unchanged', TG_TABLE_NAME USING ERRCODE = '55000';
END $$;
CREATE TRIGGER "M365TenantCapabilityVerification_guard" BEFORE UPDATE OR DELETE ON "M365TenantCapabilityVerification"
  FOR EACH ROW EXECUTE FUNCTION m365_append_only_guard();
CREATE TRIGGER "M365IntegrationVerificationEvidence_guard" BEFORE UPDATE OR DELETE ON "M365IntegrationVerificationEvidence"
  FOR EACH ROW EXECUTE FUNCTION m365_append_only_guard();
CREATE TRIGGER "M365AdministrationEvent_guard" BEFORE UPDATE OR DELETE ON "M365AdministrationEvent"
  FOR EACH ROW EXECUTE FUNCTION m365_append_only_guard();

-- Drafts and connection revisions are retained; their identity never changes and revisions only move forward.
CREATE FUNCTION m365_setup_draft_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Microsoft 365 setup drafts are retained' USING ERRCODE = '55000';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."setupSessionId" <> OLD."setupSessionId" OR
     NEW."createdAt" <> OLD."createdAt" OR NEW."revision" < OLD."revision" OR NEW."updatedAt" < OLD."updatedAt" THEN
    RAISE EXCEPTION 'Microsoft 365 setup draft identity is retained unchanged' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "M365SetupDraft_guard" BEFORE UPDATE OR DELETE ON "M365SetupDraft"
  FOR EACH ROW EXECUTE FUNCTION m365_setup_draft_guard();

CREATE FUNCTION m365_connection_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Microsoft 365 connection revisions are retained' USING ERRCODE = '55000';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."revision" <> OLD."revision" OR
     NEW."tenantId" <> OLD."tenantId" OR NEW."loginClientIdReference" <> OLD."loginClientIdReference" OR
     NEW."runtimeCredentialReference" <> OLD."runtimeCredentialReference" OR NEW."cloudProfile" <> OLD."cloudProfile" OR
     NEW."createdByUserId" IS DISTINCT FROM OLD."createdByUserId" OR NEW."createdAt" <> OLD."createdAt" OR
     (OLD."consentState" = 'VERIFIED' AND NEW."consentState" <> 'VERIFIED') THEN
    RAISE EXCEPTION 'Microsoft 365 connection revision identity is retained unchanged' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "M365ConnectionRevision_guard" BEFORE UPDATE OR DELETE ON "M365ConnectionRevision"
  FOR EACH ROW EXECUTE FUNCTION m365_connection_revision_guard();
