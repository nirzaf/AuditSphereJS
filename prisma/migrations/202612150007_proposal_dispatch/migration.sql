-- Proposal dispatch (source PracticeCrmService.SendProposalAsync and CommercialNotification; STE 4.1.2). Sending an
-- internally reviewed proposal freezes the recipient and the exact rendered quotation (its SHA-256 is the offer
-- identity) in a queued commercial notification, and records when it was sent and which offer it carried. A proposal
-- has at most one dispatch; a new offer needs a new revision. Receipts, payment vouchers and holding letters add their
-- notification kinds and references with their own ports.
ALTER TABLE "OpportunityProposal" ADD COLUMN "sentAt" TIMESTAMPTZ(6);
ALTER TABLE "OpportunityProposal" ADD COLUMN "sentOfferSha256" CHAR(64);
ALTER TABLE "OpportunityProposal" ADD CONSTRAINT "OpportunityProposal_sent_check" CHECK (
  ("sentAt" IS NULL) = ("sentOfferSha256" IS NULL)
  AND ("sentOfferSha256" IS NULL OR "sentOfferSha256" ~ '^[a-f0-9]{64}$')
  AND ("status" NOT IN ('SENT', 'ACCEPTED', 'DECLINED') OR "sentAt" IS NOT NULL)
);

-- The dispatch is recorded once, as the proposal leaves internal review for SENT.
CREATE OR REPLACE FUNCTION guard_opportunity_proposal() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF OLD."sentAt" IS NOT NULL AND (NEW."sentAt" IS DISTINCT FROM OLD."sentAt"
     OR NEW."sentOfferSha256" IS DISTINCT FROM OLD."sentOfferSha256") THEN
    RAISE EXCEPTION 'A proposal dispatch is recorded once';
  END IF;
  IF OLD."sentAt" IS NULL AND NEW."sentAt" IS NOT NULL
     AND NOT (OLD."status" = 'INTERNAL_REVIEW' AND NEW."status" = 'SENT') THEN
    RAISE EXCEPTION 'A proposal dispatch is recorded as it is sent';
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

CREATE TABLE "CommercialNotification" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "proposalId" UUID,
    "practiceClientId" UUID,
    "quotationVersionId" UUID,
    "documentId" UUID,
    "offerSha256" CHAR(64),
    "recipientContactId" UUID,
    "recipientRoutingId" UUID,
    "recipientAuthorityBasis" VARCHAR(40),
    "recipient" VARCHAR(320) NOT NULL,
    "subject" VARCHAR(1000) NOT NULL,
    "body" TEXT NOT NULL,
    "deliveryState" VARCHAR(20) NOT NULL DEFAULT 'QUEUED',
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "deliveredAt" TIMESTAMPTZ(6),
    CONSTRAINT "CommercialNotification_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CommercialNotification_values_check" CHECK (
      "deliveryState" IN ('QUEUED', 'DISPATCHED', 'PROVIDER_ACCEPTED', 'DELIVERED', 'REJECTED', 'UNKNOWN')
      AND "kind" IN ('PROPOSAL') AND length("recipient") > 0 AND length("subject") > 0
      AND (("deliveryState" IN ('PROVIDER_ACCEPTED', 'DELIVERED')) = ("deliveredAt" IS NOT NULL))
      AND (("kind" = 'PROPOSAL') = ("proposalId" IS NOT NULL))
      AND ("offerSha256" IS NULL OR "offerSha256" ~ '^[a-f0-9]{64}$')
    ),
    -- A proposal dispatch carries the exact rendered offer and the authority its recipient was chosen under.
    CONSTRAINT "CommercialNotification_proposal_check" CHECK (
      "kind" <> 'PROPOSAL' OR (
        "quotationVersionId" IS NOT NULL AND "documentId" IS NOT NULL AND "offerSha256" IS NOT NULL
        AND (("recipientAuthorityBasis" = 'CLIENT_COMMERCIAL_ROUTING' AND "practiceClientId" IS NOT NULL
              AND "recipientContactId" IS NOT NULL AND "recipientRoutingId" IS NOT NULL)
          OR ("recipientAuthorityBasis" = 'PROSPECT_PRIMARY_CONTACT' AND "recipientContactId" IS NULL AND "recipientRoutingId" IS NULL))
      )
    )
);
CREATE UNIQUE INDEX "CommercialNotification_firmId_id_key" ON "CommercialNotification"("firmId", "id");
CREATE UNIQUE INDEX "CommercialNotification_proposal_key" ON "CommercialNotification"("firmId", "proposalId") WHERE "proposalId" IS NOT NULL;
CREATE INDEX "CommercialNotification_delivery_idx" ON "CommercialNotification"("firmId", "deliveryState", "createdAt");
ALTER TABLE "CommercialNotification" ADD CONSTRAINT "CommercialNotification_proposal_fkey" FOREIGN KEY ("firmId", "proposalId") REFERENCES "OpportunityProposal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "CommercialNotification" ADD CONSTRAINT "CommercialNotification_practiceClient_fkey" FOREIGN KEY ("firmId", "practiceClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "CommercialNotification" ADD CONSTRAINT "CommercialNotification_quotationVersion_fkey" FOREIGN KEY ("firmId", "quotationVersionId") REFERENCES "QuotationVersion"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "CommercialNotification" ADD CONSTRAINT "CommercialNotification_document_fkey" FOREIGN KEY ("firmId", "documentId") REFERENCES "CommercialDocument"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "CommercialNotification" ADD CONSTRAINT "CommercialNotification_recipientContact_fkey" FOREIGN KEY ("firmId", "practiceClientId", "recipientContactId") REFERENCES "ClientContact"("firmId", "clientId", "id") ON DELETE RESTRICT;
ALTER TABLE "CommercialNotification" ADD CONSTRAINT "CommercialNotification_recipientRouting_fkey" FOREIGN KEY ("recipientRoutingId") REFERENCES "ClientContactRouting"("id") ON DELETE RESTRICT;

-- A proposal dispatch names a quotation document of its own proposal, bound to the quotation and digest it records, and
-- a routing of its own client and contact. After that only the delivery outcome moves; nothing is deleted.
CREATE FUNCTION guard_commercial_notification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Commercial notifications are retained';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."kind" <> OLD."kind"
       OR NEW."proposalId" IS DISTINCT FROM OLD."proposalId" OR NEW."practiceClientId" IS DISTINCT FROM OLD."practiceClientId"
       OR NEW."quotationVersionId" IS DISTINCT FROM OLD."quotationVersionId" OR NEW."documentId" IS DISTINCT FROM OLD."documentId"
       OR NEW."offerSha256" IS DISTINCT FROM OLD."offerSha256" OR NEW."recipientContactId" IS DISTINCT FROM OLD."recipientContactId"
       OR NEW."recipientRoutingId" IS DISTINCT FROM OLD."recipientRoutingId"
       OR NEW."recipientAuthorityBasis" IS DISTINCT FROM OLD."recipientAuthorityBasis" OR NEW."recipient" <> OLD."recipient"
       OR NEW."subject" <> OLD."subject" OR NEW."body" <> OLD."body" OR NEW."createdAt" <> OLD."createdAt" THEN
      RAISE EXCEPTION 'A commercial notification is immutable apart from its delivery outcome';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."kind" = 'PROPOSAL' AND NOT EXISTS (
       SELECT 1 FROM "CommercialDocument" d
       WHERE d."firmId" = NEW."firmId" AND d."id" = NEW."documentId" AND d."kind" = 'QUOTATION'
         AND d."proposalId" = NEW."proposalId" AND d."quotationVersionId" = NEW."quotationVersionId"
         AND d."sha256Hex" = NEW."offerSha256") THEN
    RAISE EXCEPTION 'A proposal dispatch carries a rendered quotation of its own proposal';
  END IF;
  IF NEW."recipientRoutingId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "ClientContactRouting" r
       WHERE r."id" = NEW."recipientRoutingId" AND r."firmId" = NEW."firmId" AND r."clientId" = NEW."practiceClientId"
         AND r."clientContactId" = NEW."recipientContactId") THEN
    RAISE EXCEPTION 'A notification routing belongs to its own client and contact';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER commercial_notification_guard BEFORE INSERT OR UPDATE OR DELETE ON "CommercialNotification" FOR EACH ROW EXECUTE FUNCTION guard_commercial_notification();
