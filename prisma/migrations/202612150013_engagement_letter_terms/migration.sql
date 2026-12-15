-- Engagement letter terms (source EngagementLetterTermsService, CorrespondenceDispatchRecord and the
-- engagement_letter_* evidence tables): the Partner's authorization of one exact letter, its manual dispatch to the
-- client's designated commercial signatory, the client's recorded response, and for a signed-letter response the
-- retained signed PDF and its Partner verification. Every record is evidence: none is ever changed or removed.

CREATE UNIQUE INDEX "ClientContactRouting_contact_scope_key" ON "ClientContactRouting"("firmId", "clientId", "id", "clientContactId");

CREATE TABLE "CorrespondenceDispatchRecord" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID,
    "purpose" VARCHAR(32) NOT NULL,
    "recipientContactId" UUID NOT NULL,
    "recipientRoutingId" UUID,
    "recipientAuthorityBasis" VARCHAR(64),
    "recipientName" TEXT NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "documentType" VARCHAR(64) NOT NULL,
    "documentReference" VARCHAR(200) NOT NULL,
    "documentRevision" BIGINT NOT NULL,
    "documentSha256" CHAR(64) NOT NULL,
    "wasOverridden" BOOLEAN NOT NULL,
    "overriddenByUserId" UUID,
    "overrideReason" TEXT,
    "dispatchedByUserId" UUID NOT NULL,
    "dispatchedAt" TIMESTAMPTZ(6) NOT NULL,
    "dispatchChannel" VARCHAR(20),
    "dispatchEvidenceReference" VARCHAR(1000),
    CONSTRAINT "CorrespondenceDispatchRecord_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CorrespondenceDispatchRecord_purpose_check" CHECK ("purpose" IN ('COMMERCIAL','FINANCE','AUDIT_FIELDWORK','COMPLETION')),
    CONSTRAINT "CorrespondenceDispatchRecord_content_check" CHECK (
      length("recipientName") > 0 AND length("recipientEmail") > 0 AND length("documentType") > 0 AND length("documentReference") > 0
      AND "documentSha256" ~ '^[a-f0-9]{64}$' AND "documentRevision" >= 1
      AND (("recipientRoutingId" IS NULL AND "recipientAuthorityBasis" IS NULL)
        OR ("recipientRoutingId" IS NOT NULL AND "recipientAuthorityBasis" IS NOT NULL AND length(trim("recipientAuthorityBasis")) > 0
            AND "purpose" = 'COMMERCIAL' AND "wasOverridden" = false))
      AND (("dispatchChannel" IS NULL AND "dispatchEvidenceReference" IS NULL)
        OR ("dispatchChannel" IS NOT NULL AND "dispatchEvidenceReference" IS NOT NULL AND "dispatchChannel" IN ('EMAIL','SIGNED_LETTER','IN_PERSON','PHONE')
            AND length(trim("dispatchEvidenceReference")) BETWEEN 1 AND 1000))
      AND ("wasOverridden" = ("overriddenByUserId" IS NOT NULL))
    )
);
CREATE UNIQUE INDEX "CorrespondenceDispatchRecord_firmId_id_key" ON "CorrespondenceDispatchRecord"("firmId", "id");
CREATE UNIQUE INDEX "CorrespondenceDispatchRecord_recipient_scope_key" ON "CorrespondenceDispatchRecord"("firmId", "clientId", "id", "recipientContactId");
CREATE INDEX "CorrespondenceDispatchRecord_client_dispatchedAt_idx" ON "CorrespondenceDispatchRecord"("firmId", "clientId", "dispatchedAt");
CREATE INDEX "CorrespondenceDispatchRecord_engagement_idx" ON "CorrespondenceDispatchRecord"("firmId", "engagementId");
CREATE INDEX "CorrespondenceDispatchRecord_document_idx" ON "CorrespondenceDispatchRecord"("firmId", "clientId", "documentType", "documentReference");
ALTER TABLE "CorrespondenceDispatchRecord" ADD CONSTRAINT "CorrespondenceDispatchRecord_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "CorrespondenceDispatchRecord" ADD CONSTRAINT "CorrespondenceDispatchRecord_engagement_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT;
ALTER TABLE "CorrespondenceDispatchRecord" ADD CONSTRAINT "CorrespondenceDispatchRecord_contact_fkey" FOREIGN KEY ("firmId", "clientId", "recipientContactId") REFERENCES "ClientContact"("firmId", "clientId", "id") ON DELETE RESTRICT;
ALTER TABLE "CorrespondenceDispatchRecord" ADD CONSTRAINT "CorrespondenceDispatchRecord_routing_fkey" FOREIGN KEY ("firmId", "clientId", "recipientRoutingId", "recipientContactId") REFERENCES "ClientContactRouting"("firmId", "clientId", "id", "clientContactId") ON DELETE RESTRICT;
ALTER TABLE "CorrespondenceDispatchRecord" ADD CONSTRAINT "CorrespondenceDispatchRecord_dispatchedBy_fkey" FOREIGN KEY ("dispatchedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "CorrespondenceDispatchRecord" ADD CONSTRAINT "CorrespondenceDispatchRecord_overriddenBy_fkey" FOREIGN KEY ("overriddenByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "EngagementLetterAuthorization" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "commercialDocumentId" UUID NOT NULL,
    "letterSha256" CHAR(64) NOT NULL,
    "authorizedByUserId" UUID NOT NULL,
    "authorizedAt" TIMESTAMPTZ(6) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    CONSTRAINT "EngagementLetterAuthorization_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EngagementLetterAuthorization_values_check" CHECK ("letterSha256" ~ '^[a-f0-9]{64}$' AND "requestHash" ~ '^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX "EngagementLetterAuthorization_document_key" ON "EngagementLetterAuthorization"("firmId", "commercialDocumentId");
CREATE UNIQUE INDEX "EngagementLetterAuthorization_request_key" ON "EngagementLetterAuthorization"("firmId", "authorizedByUserId", "requestHash");
ALTER TABLE "EngagementLetterAuthorization" ADD CONSTRAINT "EngagementLetterAuthorization_document_fkey" FOREIGN KEY ("firmId", "commercialDocumentId") REFERENCES "CommercialDocument"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "EngagementLetterAuthorization" ADD CONSTRAINT "EngagementLetterAuthorization_user_fkey" FOREIGN KEY ("authorizedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "EngagementLetterAcceptance" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "commercialDocumentId" UUID NOT NULL,
    "dispatchRecordId" UUID NOT NULL,
    "respondentContactId" UUID NOT NULL,
    "letterSha256" CHAR(64) NOT NULL,
    "respondentName" VARCHAR(200) NOT NULL,
    "respondentEmail" VARCHAR(320) NOT NULL,
    "respondentAuthorityBasis" VARCHAR(1000) NOT NULL,
    "evidenceReference" VARCHAR(1000) NOT NULL,
    "channel" VARCHAR(20) NOT NULL,
    "acceptedAt" TIMESTAMPTZ(6) NOT NULL,
    "recordedByUserId" UUID NOT NULL,
    "recordedAt" TIMESTAMPTZ(6) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    CONSTRAINT "EngagementLetterAcceptance_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EngagementLetterAcceptance_values_check" CHECK (
      "letterSha256" ~ '^[a-f0-9]{64}$' AND length(trim("respondentName")) > 0 AND length(trim("respondentEmail")) > 0
      AND length(trim("respondentAuthorityBasis")) > 0 AND length(trim("evidenceReference")) > 0
      AND "channel" IN ('EMAIL','SIGNED_LETTER','IN_PERSON','PHONE') AND "requestHash" ~ '^[a-f0-9]{64}$'
    )
);
CREATE UNIQUE INDEX "EngagementLetterAcceptance_scope_key" ON "EngagementLetterAcceptance"("firmId", "clientId", "id");
CREATE UNIQUE INDEX "EngagementLetterAcceptance_document_key" ON "EngagementLetterAcceptance"("firmId", "commercialDocumentId");
CREATE UNIQUE INDEX "EngagementLetterAcceptance_request_key" ON "EngagementLetterAcceptance"("firmId", "recordedByUserId", "requestHash");
CREATE INDEX "EngagementLetterAcceptance_dispatch_idx" ON "EngagementLetterAcceptance"("firmId", "clientId", "dispatchRecordId", "respondentContactId");
ALTER TABLE "EngagementLetterAcceptance" ADD CONSTRAINT "EngagementLetterAcceptance_document_fkey" FOREIGN KEY ("firmId", "commercialDocumentId") REFERENCES "CommercialDocument"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "EngagementLetterAcceptance" ADD CONSTRAINT "EngagementLetterAcceptance_dispatch_fkey" FOREIGN KEY ("firmId", "clientId", "dispatchRecordId", "respondentContactId") REFERENCES "CorrespondenceDispatchRecord"("firmId", "clientId", "id", "recipientContactId") ON DELETE RESTRICT;
ALTER TABLE "EngagementLetterAcceptance" ADD CONSTRAINT "EngagementLetterAcceptance_user_fkey" FOREIGN KEY ("recordedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "EngagementLetterSignedPdf" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "acceptanceId" UUID NOT NULL,
    "fileName" VARCHAR(255) NOT NULL,
    "content" BYTEA NOT NULL,
    "contentSha256" CHAR(64) NOT NULL,
    "uploadedByUserId" UUID NOT NULL,
    "uploadedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "EngagementLetterSignedPdf_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EngagementLetterSignedPdf_values_check" CHECK (
      length(trim("fileName")) > 0 AND right(lower("fileName"), 4) = '.pdf'
      AND octet_length("content") BETWEEN 1 AND 10485760 AND "contentSha256" ~ '^[a-f0-9]{64}$'
    )
);
CREATE UNIQUE INDEX "EngagementLetterSignedPdf_scope_key" ON "EngagementLetterSignedPdf"("firmId", "clientId", "acceptanceId", "id");
CREATE UNIQUE INDEX "EngagementLetterSignedPdf_hash_key" ON "EngagementLetterSignedPdf"("firmId", "acceptanceId", "contentSha256");
CREATE INDEX "EngagementLetterSignedPdf_uploader_idx" ON "EngagementLetterSignedPdf"("uploadedByUserId");
ALTER TABLE "EngagementLetterSignedPdf" ADD CONSTRAINT "EngagementLetterSignedPdf_acceptance_fkey" FOREIGN KEY ("firmId", "clientId", "acceptanceId") REFERENCES "EngagementLetterAcceptance"("firmId", "clientId", "id") ON DELETE RESTRICT;
ALTER TABLE "EngagementLetterSignedPdf" ADD CONSTRAINT "EngagementLetterSignedPdf_user_fkey" FOREIGN KEY ("uploadedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "EngagementLetterSignedPdfVerification" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "acceptanceId" UUID NOT NULL,
    "signedPdfId" UUID NOT NULL,
    "letterSha256" CHAR(64) NOT NULL,
    "signedPdfSha256" CHAR(64) NOT NULL,
    "verifiedByUserId" UUID NOT NULL,
    "verifiedAt" TIMESTAMPTZ(6) NOT NULL,
    "reason" VARCHAR(2000) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    CONSTRAINT "EngagementLetterSignedPdfVerification_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EngagementLetterSignedPdfVerification_values_check" CHECK (
      "letterSha256" ~ '^[a-f0-9]{64}$' AND "signedPdfSha256" ~ '^[a-f0-9]{64}$'
      AND length(trim("reason")) BETWEEN 10 AND 2000 AND "requestHash" ~ '^[a-f0-9]{64}$'
    )
);
CREATE UNIQUE INDEX "EngagementLetterSignedPdfVerification_acceptance_key" ON "EngagementLetterSignedPdfVerification"("firmId", "acceptanceId");
CREATE UNIQUE INDEX "EngagementLetterSignedPdfVerification_request_key" ON "EngagementLetterSignedPdfVerification"("firmId", "verifiedByUserId", "requestHash");
CREATE INDEX "EngagementLetterSignedPdfVerification_evidence_idx" ON "EngagementLetterSignedPdfVerification"("firmId", "clientId", "acceptanceId", "signedPdfId");
ALTER TABLE "EngagementLetterSignedPdfVerification" ADD CONSTRAINT "EngagementLetterSignedPdfVerification_pdf_fkey" FOREIGN KEY ("firmId", "clientId", "acceptanceId", "signedPdfId") REFERENCES "EngagementLetterSignedPdf"("firmId", "clientId", "acceptanceId", "id") ON DELETE RESTRICT;
ALTER TABLE "EngagementLetterSignedPdfVerification" ADD CONSTRAINT "EngagementLetterSignedPdfVerification_user_fkey" FOREIGN KEY ("verifiedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE FUNCTION guard_engagement_letter_terms_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Engagement letter terms evidence is append-only';
END;
$$;
CREATE TRIGGER correspondence_dispatch_record_guard BEFORE UPDATE OR DELETE ON "CorrespondenceDispatchRecord"
FOR EACH ROW EXECUTE FUNCTION guard_engagement_letter_terms_evidence();
CREATE TRIGGER engagement_letter_authorization_guard BEFORE UPDATE OR DELETE ON "EngagementLetterAuthorization"
FOR EACH ROW EXECUTE FUNCTION guard_engagement_letter_terms_evidence();
CREATE TRIGGER engagement_letter_acceptance_guard BEFORE UPDATE OR DELETE ON "EngagementLetterAcceptance"
FOR EACH ROW EXECUTE FUNCTION guard_engagement_letter_terms_evidence();
CREATE TRIGGER engagement_letter_signed_pdf_guard BEFORE UPDATE OR DELETE ON "EngagementLetterSignedPdf"
FOR EACH ROW EXECUTE FUNCTION guard_engagement_letter_terms_evidence();
CREATE TRIGGER engagement_letter_signed_pdf_verification_guard BEFORE UPDATE OR DELETE ON "EngagementLetterSignedPdfVerification"
FOR EACH ROW EXECUTE FUNCTION guard_engagement_letter_terms_evidence();
