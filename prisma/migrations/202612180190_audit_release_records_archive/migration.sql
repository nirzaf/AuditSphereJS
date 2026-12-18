BEGIN;

CREATE TABLE "AuditOpinionRecord" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "serviceRoute" varchar(50) NOT NULL CHECK ("serviceRoute" = 'FinancialStatementAudit'),
  "opinionType" varchar(32) NOT NULL CHECK ("opinionType" IN ('UNMODIFIED', 'QUALIFIED', 'ADVERSE', 'DISCLAIMER')),
  "basisOfOpinion" text NOT NULL CHECK (length(btrim("basisOfOpinion")) BETWEEN 10 AND 4000),
  "materialityAssessmentId" uuid NOT NULL,
  "reportDigest" char(64) NOT NULL CHECK ("reportDigest" ~ '^[a-f0-9]{64}$'),
  "reportBytes" bytea NOT NULL CHECK (octet_length("reportBytes") > 0 AND encode(sha256("reportBytes"), 'hex') = "reportDigest"::text),
  "recordedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "recordedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  version integer NOT NULL CHECK (version > 0),
  UNIQUE ("engagementId", version),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", id) ON DELETE RESTRICT
);

CREATE TABLE "AuditReportSignatureApproval" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "opinionRecordId" uuid NOT NULL,
  "reportSha256" char(64) NOT NULL CHECK ("reportSha256" ~ '^[a-f0-9]{64}$'),
  "partnerUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "partnerStaffAssignmentId" uuid NOT NULL,
  "signatureSpecimenId" uuid NOT NULL,
  "signatureSpecimenSha256" char(64) NOT NULL CHECK ("signatureSpecimenSha256" ~ '^[a-f0-9]{64}$'),
  "firmSealSpecimenId" uuid NOT NULL,
  "firmSealSha256" char(64) NOT NULL CHECK ("firmSealSha256" ~ '^[a-f0-9]{64}$'),
  "signedReportBytes" bytea NOT NULL CHECK (octet_length("signedReportBytes") > 0),
  "signedReportSha256" char(64) NOT NULL CHECK ("signedReportSha256" ~ '^[a-f0-9]{64}$' AND encode(sha256("signedReportBytes"), 'hex') = "signedReportSha256"::text),
  "approvedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  "requestKey" uuid NOT NULL CHECK ("requestKey" <> '00000000-0000-0000-0000-000000000000'),
  UNIQUE ("firmId", "engagementId", "requestKey"),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  FOREIGN KEY ("firmId", "clientId", "engagementId", "opinionRecordId") REFERENCES "AuditOpinionRecord"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "signatureSpecimenId") REFERENCES "SignatureSpecimen"("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "firmSealSpecimenId") REFERENCES "FirmSealSpecimen"("firmId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "partnerStaffAssignmentId") REFERENCES "EngagementStaffAssignment"("firmId", id) ON DELETE RESTRICT
);

CREATE TABLE "AuditDeliverableRelease" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "signatureApprovalId" uuid NOT NULL,
  "representationScanVerificationId" uuid NOT NULL REFERENCES "NativeRepresentationScanVerification"(id) ON DELETE RESTRICT,
  "finalInvoiceId" uuid NOT NULL REFERENCES "EngagementInvoice"(id) ON DELETE RESTRICT,
  "bundleManifestJson" jsonb NOT NULL,
  "bundleManifestSha256" char(64) NOT NULL CHECK ("bundleManifestSha256" ~ '^[a-f0-9]{64}$'),
  "portalUploadsFrozenAt" timestamptz(6) NOT NULL,
  "issuedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "issuedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  "requestKey" uuid NOT NULL CHECK ("requestKey" <> '00000000-0000-0000-0000-000000000000'),
  UNIQUE ("firmId", "engagementId", "requestKey"),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  FOREIGN KEY ("firmId", "clientId", "engagementId", "signatureApprovalId") REFERENCES "AuditReportSignatureApproval"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE TABLE "RecordsArchive" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "releaseId" uuid NOT NULL,
  "profileId" varchar(64) NOT NULL CHECK (length(btrim("profileId")) > 0),
  "profileVersion" integer NOT NULL CHECK ("profileVersion" > 0),
  status varchar(32) NOT NULL CHECK (status IN ('OPEN', 'BUILT', 'REVIEWED', 'FROZEN')),
  "createdByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("firmId", "engagementId", "profileId", "profileVersion"),
  UNIQUE ("firmId", "clientId", "engagementId", id),
  FOREIGN KEY ("firmId", "clientId", "engagementId", "releaseId") REFERENCES "AuditDeliverableRelease"("firmId", "clientId", "engagementId", id) ON DELETE RESTRICT
);

CREATE TABLE "RecordsArchiveManifest" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "archiveId" uuid NOT NULL REFERENCES "RecordsArchive"(id) ON DELETE RESTRICT,
  "manifestVersion" integer NOT NULL CHECK ("manifestVersion" > 0),
  "commercialBundleId" uuid,
  status varchar(32) NOT NULL CHECK (status IN ('BUILT', 'REVIEWED')),
  "completenessStatus" varchar(32) NOT NULL CHECK ("completenessStatus" IN ('COMPLETE', 'INCOMPLETE')),
  "completenessException" text,
  digest char(64) NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  "entryCount" integer NOT NULL CHECK ("entryCount" > 0),
  "builtByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "builtAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  "requestKey" uuid NOT NULL CHECK ("requestKey" <> '00000000-0000-0000-0000-000000000000'),
  UNIQUE ("archiveId", "manifestVersion"),
  UNIQUE ("archiveId", "requestKey"),
  UNIQUE ("archiveId", id)
);

CREATE TABLE "RecordsArchiveManifestEntry" (
  id uuid PRIMARY KEY,
  "manifestId" uuid NOT NULL REFERENCES "RecordsArchiveManifest"(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal > 0),
  "entryKind" varchar(64) NOT NULL,
  "relativeName" varchar(255) NOT NULL,
  "contentHash" char(64) NOT NULL CHECK ("contentHash" ~ '^[a-f0-9]{64}$'),
  "byteCount" integer NOT NULL CHECK ("byteCount" > 0 AND "byteCount" = octet_length("payloadBytes")),
  "payloadBytes" bytea NOT NULL CHECK (encode(sha256("payloadBytes"), 'hex') = "contentHash"::text),
  UNIQUE ("manifestId", ordinal)
);

CREATE TABLE "RecordsArchiveManifestReview" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "archiveId" uuid NOT NULL REFERENCES "RecordsArchive"(id) ON DELETE RESTRICT,
  "manifestId" uuid NOT NULL,
  "manifestVersion" integer NOT NULL CHECK ("manifestVersion" > 0),
  "manifestDigest" char(64) NOT NULL CHECK ("manifestDigest" ~ '^[a-f0-9]{64}$'),
  "reviewedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "reviewedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  "requestKey" uuid NOT NULL CHECK ("requestKey" <> '00000000-0000-0000-0000-000000000000'),
  UNIQUE ("archiveId", "requestKey"),
  UNIQUE ("manifestId"),
  FOREIGN KEY ("archiveId", "manifestId") REFERENCES "RecordsArchiveManifest"("archiveId", id) ON DELETE RESTRICT
);

CREATE FUNCTION enforce_records_archive_status() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'RecordsArchive rows are append-only' USING ERRCODE = '23514';
  END IF;
  IF (NEW.id, NEW."firmId", NEW."clientId", NEW."engagementId", NEW."releaseId", NEW."profileId", NEW."profileVersion", NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD.id, OLD."firmId", OLD."clientId", OLD."engagementId", OLD."releaseId", OLD."profileId", OLD."profileVersion", OLD."createdByUserId", OLD."createdAt") THEN
    RAISE EXCEPTION 'RecordsArchive identity and release binding are immutable' USING ERRCODE = '23514';
  END IF;
  IF NOT (
    (OLD.status = 'OPEN' AND NEW.status IN ('OPEN', 'BUILT')) OR
    (OLD.status = 'BUILT' AND NEW.status IN ('BUILT', 'REVIEWED')) OR
    (OLD.status = 'REVIEWED' AND NEW.status IN ('REVIEWED', 'FROZEN')) OR
    (OLD.status = 'FROZEN' AND NEW.status = 'FROZEN')
  ) THEN
    RAISE EXCEPTION 'Invalid RecordsArchive monotonic status transition: % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER enforce_records_archive_status BEFORE UPDATE OR DELETE ON "RecordsArchive"
  FOR EACH ROW EXECUTE FUNCTION enforce_records_archive_status();

CREATE TRIGGER retain_records_archive_truncate BEFORE TRUNCATE ON "RecordsArchive"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE TRIGGER retain_audit_opinion_record BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditOpinionRecord"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_audit_report_signature_approval BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditReportSignatureApproval"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_audit_deliverable_release BEFORE UPDATE OR DELETE OR TRUNCATE ON "AuditDeliverableRelease"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_records_archive_manifest BEFORE UPDATE OR DELETE OR TRUNCATE ON "RecordsArchiveManifest"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_records_archive_manifest_entry BEFORE UPDATE OR DELETE OR TRUNCATE ON "RecordsArchiveManifestEntry"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_records_archive_manifest_review BEFORE UPDATE OR DELETE OR TRUNCATE ON "RecordsArchiveManifestReview"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

COMMIT;
