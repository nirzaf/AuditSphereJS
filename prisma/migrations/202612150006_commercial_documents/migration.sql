-- Generated commercial documents (source CommercialDocument; STE 4.1.3). A document is an immutable Word file keyed
-- to the exact quotation version it renders, with the template identity, the firm profile version and the SHA-256
-- of its bytes. One quotation, engagement letter or comprehensive proposal exists per quotation version, so
-- generating again returns the same document. Documents are retained and never changed.
CREATE TABLE "CommercialDocument" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "proposalId" UUID,
    "quotationVersionId" UUID,
    "kind" VARCHAR(30) NOT NULL,
    "templateVersion" VARCHAR(100) NOT NULL,
    "profileVersion" BIGINT NOT NULL,
    "fileName" VARCHAR(255) NOT NULL,
    "contentType" VARCHAR(200) NOT NULL,
    "bytes" BYTEA NOT NULL,
    "sha256Hex" CHAR(64) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "CommercialDocument_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CommercialDocument_values_check" CHECK (
      "kind" IN ('QUOTATION', 'ENGAGEMENT_LETTER', 'PAYMENT_RECEIPT', 'COMPREHENSIVE_PROPOSAL', 'PAYMENT_VOUCHER')
      AND length("templateVersion") > 0 AND "sha256Hex" ~ '^[a-f0-9]{64}$' AND octet_length("bytes") > 0
      AND length("fileName") > 0 AND "profileVersion" >= 1
      AND ("kind" NOT IN ('QUOTATION', 'ENGAGEMENT_LETTER', 'COMPREHENSIVE_PROPOSAL')
           OR ("proposalId" IS NOT NULL AND "quotationVersionId" IS NOT NULL))
    ),
    -- The stored digest is the digest of the stored bytes.
    CONSTRAINT "CommercialDocument_digest_check" CHECK ("sha256Hex" = encode(sha256("bytes"), 'hex'))
);
CREATE UNIQUE INDEX "CommercialDocument_firmId_id_key" ON "CommercialDocument"("firmId", "id");
CREATE INDEX "CommercialDocument_proposal_idx" ON "CommercialDocument"("firmId", "proposalId", "kind", "createdAt");
CREATE UNIQUE INDEX "CommercialDocument_quotation_kind_key" ON "CommercialDocument"("firmId", "quotationVersionId", "kind")
  WHERE "kind" IN ('QUOTATION', 'ENGAGEMENT_LETTER', 'COMPREHENSIVE_PROPOSAL');
ALTER TABLE "CommercialDocument" ADD CONSTRAINT "CommercialDocument_proposal_fkey" FOREIGN KEY ("firmId", "proposalId") REFERENCES "OpportunityProposal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "CommercialDocument" ADD CONSTRAINT "CommercialDocument_quotationVersion_fkey" FOREIGN KEY ("firmId", "quotationVersionId") REFERENCES "QuotationVersion"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "CommercialDocument" ADD CONSTRAINT "CommercialDocument_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- A document renders exactly one quotation of its own proposal.
CREATE FUNCTION guard_commercial_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Commercial documents are immutable and retained';
  END IF;
  IF NEW."quotationVersionId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "QuotationVersion" q
       WHERE q."firmId" = NEW."firmId" AND q."id" = NEW."quotationVersionId" AND q."proposalId" IS NOT DISTINCT FROM NEW."proposalId") THEN
    RAISE EXCEPTION 'A commercial document renders a quotation of its own proposal';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER commercial_document_guard BEFORE INSERT OR UPDATE OR DELETE ON "CommercialDocument" FOR EACH ROW EXECUTE FUNCTION guard_commercial_document();
