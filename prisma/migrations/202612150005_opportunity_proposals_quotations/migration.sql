-- Opportunity proposals and calculated quotations (source Proposal, QuotationVersion, QuotationApproval and
-- QuotationApprovalRevocation; STE 4.1.2; docs/parity D-P12). A proposal is a revision of the offer for one
-- opportunity that a Partner accepted; every revision supersedes the one before it. A quotation is an
-- immutable calculation for a draft proposal, priced from approved rate cards; the approval matrix decides
-- which approvals it needs, and a preparer never approves their own work. Approvals and their withdrawals
-- are append-only evidence. Nothing here is ever deleted.
CREATE TABLE "OpportunityProposal" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "opportunityId" UUID NOT NULL,
    "practiceClientId" UUID,
    "revision" BIGINT NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "serviceProfileId" VARCHAR(100) NOT NULL,
    "scope" VARCHAR(10000) NOT NULL,
    "exclusions" VARCHAR(10000) NOT NULL,
    "deliverables" VARCHAR(10000) NOT NULL,
    "dependencies" VARCHAR(10000) NOT NULL,
    "timeline" VARCHAR(4000) NOT NULL DEFAULT '',
    "fee" NUMERIC(19, 6) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "supersedesId" UUID,
    "preparedByUserId" UUID,
    "createRequestHash" CHAR(64),
    "approvedByUserId" UUID,
    "approvedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "OpportunityProposal_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OpportunityProposal_state_check" CHECK (
      "status" IN ('DRAFT', 'INTERNAL_REVIEW', 'SENT', 'ACCEPTED', 'DECLINED', 'SUPERSEDED') AND "revision" >= 1
    ),
    CONSTRAINT "OpportunityProposal_content_check" CHECK (
      length(btrim("serviceProfileId")) > 0 AND length(btrim("scope")) > 0 AND length(btrim("deliverables")) > 0
      AND "periodStart" <= "periodEnd" AND "fee" >= 0 AND "currency" ~ '^[A-Z]{3}$'
    ),
    CONSTRAINT "OpportunityProposal_request_hash_check" CHECK ("createRequestHash" IS NULL OR "createRequestHash" ~ '^[a-f0-9]{64}$'),
    CONSTRAINT "OpportunityProposal_review_check" CHECK (
      ("approvedByUserId" IS NULL) = ("approvedAt" IS NULL)
      AND ("approvedByUserId" IS NULL OR ("preparedByUserId" IS NOT NULL AND "approvedByUserId" <> "preparedByUserId"))
      AND ("status" <> 'INTERNAL_REVIEW' OR "approvedByUserId" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX "OpportunityProposal_firmId_id_key" ON "OpportunityProposal"("firmId", "id");
CREATE UNIQUE INDEX "OpportunityProposal_revision_key" ON "OpportunityProposal"("firmId", "opportunityId", "revision");
ALTER TABLE "OpportunityProposal" ADD CONSTRAINT "OpportunityProposal_opportunity_fkey" FOREIGN KEY ("firmId", "opportunityId") REFERENCES "Opportunity"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "OpportunityProposal" ADD CONSTRAINT "OpportunityProposal_practiceClient_fkey" FOREIGN KEY ("firmId", "practiceClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "OpportunityProposal" ADD CONSTRAINT "OpportunityProposal_supersedes_fkey" FOREIGN KEY ("firmId", "supersedesId") REFERENCES "OpportunityProposal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "OpportunityProposal" ADD CONSTRAINT "OpportunityProposal_preparedBy_fkey" FOREIGN KEY ("preparedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "OpportunityProposal" ADD CONSTRAINT "OpportunityProposal_approvedBy_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- The offer's terms are fixed when the revision is written. Only a draft's fee moves (a calculated quotation
-- replaces it), the internal review is recorded once, the client link is set once, and the status moves
-- forward only.
CREATE FUNCTION guard_opportunity_proposal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Proposals are retained';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."opportunityId" <> OLD."opportunityId"
     OR NEW."revision" <> OLD."revision" OR NEW."serviceProfileId" <> OLD."serviceProfileId" OR NEW."scope" <> OLD."scope"
     OR NEW."exclusions" <> OLD."exclusions" OR NEW."deliverables" <> OLD."deliverables"
     OR NEW."dependencies" <> OLD."dependencies" OR NEW."timeline" <> OLD."timeline" OR NEW."currency" <> OLD."currency"
     OR NEW."periodStart" <> OLD."periodStart" OR NEW."periodEnd" <> OLD."periodEnd"
     OR NEW."supersedesId" IS DISTINCT FROM OLD."supersedesId" OR NEW."preparedByUserId" IS DISTINCT FROM OLD."preparedByUserId"
     OR NEW."createRequestHash" IS DISTINCT FROM OLD."createRequestHash" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Proposal terms are immutable';
  END IF;
  IF NEW."fee" <> OLD."fee" AND NOT (OLD."status" = 'DRAFT' AND NEW."status" = 'DRAFT') THEN
    RAISE EXCEPTION 'Only a draft proposal is repriced';
  END IF;
  IF OLD."practiceClientId" IS NOT NULL AND NEW."practiceClientId" IS DISTINCT FROM OLD."practiceClientId" THEN
    RAISE EXCEPTION 'A proposal client link is recorded once';
  END IF;
  IF OLD."approvedByUserId" IS NOT NULL AND (NEW."approvedByUserId" IS DISTINCT FROM OLD."approvedByUserId"
     OR NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt") THEN
    RAISE EXCEPTION 'A proposal review is recorded once';
  END IF;
  IF OLD."approvedByUserId" IS NULL AND NEW."approvedByUserId" IS NOT NULL
     AND NOT (OLD."status" = 'DRAFT' AND NEW."status" = 'INTERNAL_REVIEW') THEN
    RAISE EXCEPTION 'A proposal review is recorded as it enters internal review';
  END IF;
  IF NOT (OLD."status" = NEW."status"
     OR (OLD."status" = 'DRAFT' AND NEW."status" IN ('INTERNAL_REVIEW', 'SUPERSEDED'))
     OR (OLD."status" = 'INTERNAL_REVIEW' AND NEW."status" IN ('SENT', 'SUPERSEDED'))
     OR (OLD."status" = 'SENT' AND NEW."status" IN ('ACCEPTED', 'DECLINED', 'SUPERSEDED'))
     OR (OLD."status" = 'DECLINED' AND NEW."status" = 'SUPERSEDED')) THEN
    RAISE EXCEPTION 'Proposal status moves forward only';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER opportunity_proposal_guard BEFORE UPDATE OR DELETE ON "OpportunityProposal" FOR EACH ROW EXECUTE FUNCTION guard_opportunity_proposal();

CREATE TABLE "QuotationVersion" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "proposalId" UUID NOT NULL,
    "revision" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "lines" JSONB NOT NULL,
    "complexityFactor" NUMERIC(19, 6) NOT NULL,
    "riskPremiumPercent" NUMERIC(19, 6) NOT NULL,
    "discountPercent" NUMERIC(19, 6) NOT NULL,
    "nonStandardTerms" BOOLEAN NOT NULL,
    "nonStandardTermsNote" VARCHAR(2000),
    "baseAmount" NUMERIC(19, 6) NOT NULL,
    "complexityAmount" NUMERIC(19, 6) NOT NULL,
    "riskPremiumAmount" NUMERIC(19, 6) NOT NULL,
    "discountAmount" NUMERIC(19, 6) NOT NULL,
    "fee" NUMERIC(19, 6) NOT NULL,
    "inputHash" CHAR(64) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "validUntil" TIMESTAMPTZ(6),
    "requiredApprovals" JSONB NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "approvedAt" TIMESTAMPTZ(6),
    CONSTRAINT "QuotationVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "QuotationVersion_values_check" CHECK (
      "revision" >= 1 AND "currency" ~ '^[A-Z]{3}$'
      AND jsonb_typeof("lines") = 'array' AND jsonb_array_length("lines") BETWEEN 1 AND 100
      AND jsonb_typeof("requiredApprovals") = 'array' AND jsonb_array_length("requiredApprovals") <= 100
      AND "complexityFactor" BETWEEN 0.5 AND 3 AND "complexityFactor" = round("complexityFactor", 4)
      AND "riskPremiumPercent" BETWEEN 0 AND 100 AND "riskPremiumPercent" = round("riskPremiumPercent", 4)
      AND "discountPercent" BETWEEN 0 AND 100 AND "discountPercent" = round("discountPercent", 4)
      AND ("nonStandardTerms" = ("nonStandardTermsNote" IS NOT NULL))
      AND ("nonStandardTermsNote" IS NULL OR length(btrim("nonStandardTermsNote")) > 0)
      AND "baseAmount" > 0 AND "fee" >= 0
      AND "baseAmount" + "complexityAmount" + "riskPremiumAmount" - "discountAmount" = "fee"
      AND "inputHash" ~ '^[a-f0-9]{64}$'
      AND "status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SUPERSEDED')
      AND ("status" = 'SUPERSEDED' OR ("status" = 'APPROVED') = ("approvedAt" IS NOT NULL))
      AND ("validUntil" IS NULL OR "approvedAt" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX "QuotationVersion_firmId_id_key" ON "QuotationVersion"("firmId", "id");
CREATE UNIQUE INDEX "QuotationVersion_revision_key" ON "QuotationVersion"("firmId", "proposalId", "revision");
ALTER TABLE "QuotationVersion" ADD CONSTRAINT "QuotationVersion_proposal_fkey" FOREIGN KEY ("firmId", "proposalId") REFERENCES "OpportunityProposal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "QuotationVersion" ADD CONSTRAINT "QuotationVersion_createdBy_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- A calculation never changes. Its status moves forward only; approval and the validity window are recorded
-- once, as it becomes approved.
CREATE FUNCTION guard_quotation_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Quotation versions are retained';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."proposalId" <> OLD."proposalId"
     OR NEW."revision" <> OLD."revision" OR NEW."currency" <> OLD."currency" OR NEW."lines" <> OLD."lines"
     OR NEW."complexityFactor" <> OLD."complexityFactor" OR NEW."riskPremiumPercent" <> OLD."riskPremiumPercent"
     OR NEW."discountPercent" <> OLD."discountPercent" OR NEW."nonStandardTerms" <> OLD."nonStandardTerms"
     OR NEW."nonStandardTermsNote" IS DISTINCT FROM OLD."nonStandardTermsNote" OR NEW."baseAmount" <> OLD."baseAmount"
     OR NEW."complexityAmount" <> OLD."complexityAmount" OR NEW."riskPremiumAmount" <> OLD."riskPremiumAmount"
     OR NEW."discountAmount" <> OLD."discountAmount" OR NEW."fee" <> OLD."fee" OR NEW."inputHash" <> OLD."inputHash"
     OR NEW."requiredApprovals" <> OLD."requiredApprovals" OR NEW."createdByUserId" <> OLD."createdByUserId"
     OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Quotation calculations are immutable';
  END IF;
  IF (OLD."approvedAt" IS NOT NULL OR OLD."status" <> NEW."status" AND NEW."status" <> 'APPROVED' OR OLD."status" = NEW."status")
     AND (NEW."approvedAt" IS DISTINCT FROM OLD."approvedAt" OR NEW."validUntil" IS DISTINCT FROM OLD."validUntil") THEN
    RAISE EXCEPTION 'A quotation approval is recorded once';
  END IF;
  IF NOT (OLD."status" = NEW."status"
     OR (OLD."status" = 'DRAFT' AND NEW."status" IN ('PENDING_APPROVAL', 'APPROVED', 'SUPERSEDED'))
     OR (OLD."status" = 'PENDING_APPROVAL' AND NEW."status" IN ('APPROVED', 'SUPERSEDED'))
     OR (OLD."status" = 'APPROVED' AND NEW."status" = 'SUPERSEDED')) THEN
    RAISE EXCEPTION 'Quotation status moves forward only';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER quotation_version_guard BEFORE UPDATE OR DELETE ON "QuotationVersion" FOR EACH ROW EXECUTE FUNCTION guard_quotation_version();

CREATE TABLE "QuotationApproval" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "quotationVersionId" UUID NOT NULL,
    "ruleKey" VARCHAR(200) NOT NULL,
    "requiredRole" VARCHAR(30) NOT NULL,
    "approvedByUserId" UUID NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "approvedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "QuotationApproval_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "QuotationApproval_values_check" CHECK (
      length(btrim("ruleKey")) > 0 AND length(btrim("requiredRole")) > 0 AND length(btrim("reason")) BETWEEN 5 AND 1000
    )
);
CREATE UNIQUE INDEX "QuotationApproval_firmId_id_key" ON "QuotationApproval"("firmId", "id");
CREATE INDEX "QuotationApproval_rule_idx" ON "QuotationApproval"("firmId", "quotationVersionId", "ruleKey");
ALTER TABLE "QuotationApproval" ADD CONSTRAINT "QuotationApproval_version_fkey" FOREIGN KEY ("firmId", "quotationVersionId") REFERENCES "QuotationVersion"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "QuotationApproval" ADD CONSTRAINT "QuotationApproval_approvedBy_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

CREATE TABLE "QuotationApprovalRevocation" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "quotationApprovalId" UUID NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "revokedByUserId" UUID NOT NULL,
    "revokedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "QuotationApprovalRevocation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "QuotationApprovalRevocation_values_check" CHECK (length(btrim("reason")) BETWEEN 5 AND 1000)
);
CREATE UNIQUE INDEX "QuotationApprovalRevocation_approval_key" ON "QuotationApprovalRevocation"("firmId", "quotationApprovalId");
ALTER TABLE "QuotationApprovalRevocation" ADD CONSTRAINT "QuotationApprovalRevocation_approval_fkey" FOREIGN KEY ("firmId", "quotationApprovalId") REFERENCES "QuotationApproval"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "QuotationApprovalRevocation" ADD CONSTRAINT "QuotationApprovalRevocation_revokedBy_fkey" FOREIGN KEY ("revokedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- Approval history is append-only. A preparer never approves their own calculation, and an approver never
-- withdraws their own approval.
CREATE FUNCTION guard_quotation_approval_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Quotation approval evidence is append-only';
  END IF;
  IF TG_TABLE_NAME = 'QuotationApproval' THEN
    IF EXISTS (SELECT 1 FROM "QuotationVersion" v WHERE v."firmId" = NEW."firmId" AND v."id" = NEW."quotationVersionId"
               AND v."createdByUserId" = NEW."approvedByUserId") THEN
      RAISE EXCEPTION 'The preparer of a quotation cannot approve it';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM "QuotationApproval" a WHERE a."firmId" = NEW."firmId" AND a."id" = NEW."quotationApprovalId"
               AND a."approvedByUserId" = NEW."revokedByUserId") THEN
    RAISE EXCEPTION 'An approver cannot revoke their own approval';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER quotation_approval_guard BEFORE INSERT OR UPDATE OR DELETE ON "QuotationApproval" FOR EACH ROW EXECUTE FUNCTION guard_quotation_approval_evidence();
CREATE TRIGGER quotation_approval_revocation_guard BEFORE INSERT OR UPDATE OR DELETE ON "QuotationApprovalRevocation" FOR EACH ROW EXECUTE FUNCTION guard_quotation_approval_evidence();
