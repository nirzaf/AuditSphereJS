-- Fee agreements (source EngagementFeeAgreement, FeeMilestone and FeeAgreementService): one agreement per accepted,
-- converted proposal carrying the approved quotation's fee, with a 50% ADVANCE and a BALANCE milestone. The
-- agreed terms never change; the engagement is linked once. Milestone invoices and receipts are recorded by the
-- billing port; until then no application grant can change a milestone.

CREATE TABLE "EngagementFeeAgreement" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "proposalId" UUID NOT NULL,
    "quotationVersionId" UUID NOT NULL,
    "practiceClientId" UUID NOT NULL,
    "engagementId" UUID,
    "currency" CHAR(3) NOT NULL,
    "agreedFee" DECIMAL(19,6) NOT NULL,
    "advancePercent" DECIMAL(9,4) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "EngagementFeeAgreement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EngagementFeeAgreement_values_check" CHECK (
      "currency" ~ '^[A-Z]{3}$' AND "agreedFee" > 0 AND "advancePercent" > 0 AND "advancePercent" < 100
    )
);
CREATE UNIQUE INDEX "EngagementFeeAgreement_firmId_id_key" ON "EngagementFeeAgreement"("firmId", "id");
CREATE UNIQUE INDEX "EngagementFeeAgreement_proposal_key" ON "EngagementFeeAgreement"("firmId", "proposalId");
CREATE UNIQUE INDEX "EngagementFeeAgreement_engagement_key" ON "EngagementFeeAgreement"("firmId", "engagementId") WHERE "engagementId" IS NOT NULL;
CREATE INDEX "EngagementFeeAgreement_client_idx" ON "EngagementFeeAgreement"("firmId", "practiceClientId");
ALTER TABLE "EngagementFeeAgreement" ADD CONSTRAINT "EngagementFeeAgreement_proposal_fkey" FOREIGN KEY ("firmId", "proposalId") REFERENCES "OpportunityProposal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "EngagementFeeAgreement" ADD CONSTRAINT "EngagementFeeAgreement_quotation_fkey" FOREIGN KEY ("firmId", "quotationVersionId") REFERENCES "QuotationVersion"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "EngagementFeeAgreement" ADD CONSTRAINT "EngagementFeeAgreement_client_fkey" FOREIGN KEY ("firmId", "practiceClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT;
-- The engagement must be one of the agreement's own client's engagements.
ALTER TABLE "EngagementFeeAgreement" ADD CONSTRAINT "EngagementFeeAgreement_engagement_fkey" FOREIGN KEY ("firmId", "practiceClientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT;
ALTER TABLE "EngagementFeeAgreement" ADD CONSTRAINT "EngagementFeeAgreement_creator_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- Source prevent_commercial_history_mutation for engagement_fee_agreements: the agreed fee is immutable and the
-- engagement is linked once. An insert must carry the accepted proposal's client and one of its own quotations.
CREATE FUNCTION guard_engagement_fee_agreement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Fee agreements are retained';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "OpportunityProposal" p WHERE p."firmId" = NEW."firmId" AND p."id" = NEW."proposalId"
                   AND p."status" = 'ACCEPTED' AND p."practiceClientId" = NEW."practiceClientId")
       OR NOT EXISTS (SELECT 1 FROM "QuotationVersion" q WHERE q."firmId" = NEW."firmId" AND q."id" = NEW."quotationVersionId"
                   AND q."proposalId" = NEW."proposalId" AND q."status" = 'APPROVED' AND q."fee" = NEW."agreedFee") THEN
      RAISE EXCEPTION 'A fee agreement carries the accepted proposal''s client and approved quotation fee';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."proposalId" <> OLD."proposalId" OR NEW."agreedFee" <> OLD."agreedFee"
     OR NEW."advancePercent" <> OLD."advancePercent" OR NEW."currency" <> OLD."currency" OR NEW."quotationVersionId" <> OLD."quotationVersionId"
     OR NEW."practiceClientId" <> OLD."practiceClientId" OR NEW."createdByUserId" <> OLD."createdByUserId" OR NEW."createdAt" <> OLD."createdAt"
     OR (OLD."engagementId" IS NOT NULL AND NEW."engagementId" IS DISTINCT FROM OLD."engagementId") THEN
    RAISE EXCEPTION 'The agreed fee is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER engagement_fee_agreement_guard BEFORE INSERT OR UPDATE OR DELETE ON "EngagementFeeAgreement"
FOR EACH ROW EXECUTE FUNCTION guard_engagement_fee_agreement();

CREATE TABLE "FeeMilestone" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "agreementId" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "amount" DECIMAL(19,6) NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'PLANNED',
    "invoiceId" UUID,
    "receiptId" UUID,
    "paidAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "FeeMilestone_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FeeMilestone_values_check" CHECK (
      "kind" IN ('ADVANCE', 'BALANCE') AND "amount" > 0 AND "state" IN ('PLANNED', 'INVOICED', 'PAID')
      AND (("state" = 'PLANNED' AND "invoiceId" IS NULL) OR ("state" <> 'PLANNED' AND "invoiceId" IS NOT NULL))
      AND (("state" = 'PAID') = ("receiptId" IS NOT NULL AND "paidAt" IS NOT NULL))
    )
);
CREATE UNIQUE INDEX "FeeMilestone_kind_key" ON "FeeMilestone"("firmId", "agreementId", "kind");
ALTER TABLE "FeeMilestone" ADD CONSTRAINT "FeeMilestone_agreement_fkey" FOREIGN KEY ("firmId", "agreementId") REFERENCES "EngagementFeeAgreement"("firmId", "id") ON DELETE RESTRICT;

-- Source prevent_commercial_history_mutation for fee_milestones.
CREATE FUNCTION guard_fee_milestone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Fee milestones are retained';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."agreementId" <> OLD."agreementId" OR NEW."kind" <> OLD."kind"
     OR NEW."amount" <> OLD."amount" OR NEW."createdAt" <> OLD."createdAt"
     OR (OLD."invoiceId" IS NOT NULL AND NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId")
     OR (OLD."receiptId" IS NOT NULL AND NEW."receiptId" IS DISTINCT FROM OLD."receiptId") THEN
    RAISE EXCEPTION 'A fee milestone amount, invoice and receipt are immutable once set';
  END IF;
  IF (OLD."state" = 'PAID' AND NEW."state" <> 'PAID') OR (OLD."state" = 'INVOICED' AND NEW."state" = 'PLANNED') THEN
    RAISE EXCEPTION 'A fee milestone cannot move backwards';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fee_milestone_guard BEFORE UPDATE OR DELETE ON "FeeMilestone"
FOR EACH ROW EXECUTE FUNCTION guard_fee_milestone();
