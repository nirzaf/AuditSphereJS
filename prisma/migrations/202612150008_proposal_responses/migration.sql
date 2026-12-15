-- Client responses to a dispatched proposal (source PracticeCrmService.RecordProposalResponseAsync and ProposalResponseRecord;
-- STE 4.1.3). A response cites the exact dispatched offer and comes from the recipient frozen into that dispatch. It is kept
-- as an immutable record of who responded, by which channel, on what evidence and who recorded it, and is projected onto
-- the proposal once. Only acceptance binds commercial terms, so it needs a channel and cited evidence.
ALTER TABLE "OpportunityProposal" ADD COLUMN "responseAt" TIMESTAMPTZ(6);
ALTER TABLE "OpportunityProposal" ADD COLUMN "responseReason" VARCHAR(1000);
ALTER TABLE "OpportunityProposal" ADD COLUMN "responseOfferSha256" CHAR(64);
ALTER TABLE "OpportunityProposal" ADD COLUMN "respondentName" VARCHAR(200);
ALTER TABLE "OpportunityProposal" ADD COLUMN "respondentEmail" VARCHAR(320);
ALTER TABLE "OpportunityProposal" ADD COLUMN "responseEvidenceReference" VARCHAR(1000);
ALTER TABLE "OpportunityProposal" ADD COLUMN "responseChannel" VARCHAR(20);
ALTER TABLE "OpportunityProposal" ADD CONSTRAINT "OpportunityProposal_response_check" CHECK (
  ("responseAt" IS NULL) = ("responseOfferSha256" IS NULL)
  AND ("responseOfferSha256" IS NULL OR "responseOfferSha256" ~ '^[a-f0-9]{64}$')
  AND ("responseChannel" IS NULL OR "responseChannel" IN ('EMAIL', 'SIGNED_LETTER', 'IN_PERSON', 'PHONE'))
  AND ("responseAt" IS NULL OR ("respondentName" IS NOT NULL AND "respondentEmail" IS NOT NULL))
  AND ("status" NOT IN ('ACCEPTED', 'DECLINED') OR "responseAt" IS NOT NULL)
);

-- The response is recorded once, as a sent proposal is accepted or declined.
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
  IF OLD."responseAt" IS NOT NULL AND (NEW."responseAt" IS DISTINCT FROM OLD."responseAt"
     OR NEW."responseReason" IS DISTINCT FROM OLD."responseReason" OR NEW."responseOfferSha256" IS DISTINCT FROM OLD."responseOfferSha256"
     OR NEW."respondentName" IS DISTINCT FROM OLD."respondentName" OR NEW."respondentEmail" IS DISTINCT FROM OLD."respondentEmail"
     OR NEW."responseEvidenceReference" IS DISTINCT FROM OLD."responseEvidenceReference"
     OR NEW."responseChannel" IS DISTINCT FROM OLD."responseChannel") THEN
    RAISE EXCEPTION 'A proposal response is recorded once';
  END IF;
  IF OLD."responseAt" IS NULL AND (NEW."responseAt" IS NOT NULL OR NEW."responseReason" IS NOT NULL OR NEW."responseOfferSha256" IS NOT NULL
     OR NEW."respondentName" IS NOT NULL OR NEW."respondentEmail" IS NOT NULL OR NEW."responseEvidenceReference" IS NOT NULL
     OR NEW."responseChannel" IS NOT NULL)
     AND NOT (OLD."status" = 'SENT' AND NEW."status" IN ('ACCEPTED', 'DECLINED')) THEN
    RAISE EXCEPTION 'A proposal response is recorded as the client accepts or declines';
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

CREATE TABLE "ProposalResponseRecord" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "proposalId" UUID NOT NULL,
    "commercialNotificationId" UUID NOT NULL,
    "decision" VARCHAR(12) NOT NULL,
    "offerSha256" CHAR(64) NOT NULL,
    "dispatchRecipient" VARCHAR(320) NOT NULL,
    "recipientContactId" UUID,
    "recipientRoutingId" UUID,
    "authorityBasis" VARCHAR(40) NOT NULL,
    "respondentName" VARCHAR(200) NOT NULL,
    "respondentEmail" VARCHAR(320) NOT NULL,
    "evidenceReference" VARCHAR(1000),
    "channel" VARCHAR(20),
    "reason" VARCHAR(1000),
    "recordedByUserId" UUID NOT NULL,
    "recordedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "ProposalResponseRecord_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProposalResponseRecord_values_check" CHECK (
      "decision" IN ('ACCEPTED', 'DECLINED') AND "offerSha256" ~ '^[a-f0-9]{64}$' AND length("dispatchRecipient") > 0
      AND length(btrim("respondentName")) > 0 AND length(btrim("respondentEmail")) > 0
      AND ("channel" IS NULL OR "channel" IN ('EMAIL', 'SIGNED_LETTER', 'IN_PERSON', 'PHONE'))
      AND ("decision" <> 'ACCEPTED' OR (length(btrim("evidenceReference")) > 0 AND "channel" IS NOT NULL))
      AND ("decision" <> 'DECLINED' OR length(btrim("reason")) > 0)
      AND (("authorityBasis" = 'CLIENT_COMMERCIAL_ROUTING' AND "recipientContactId" IS NOT NULL AND "recipientRoutingId" IS NOT NULL)
        OR ("authorityBasis" = 'PROSPECT_PRIMARY_CONTACT' AND "recipientContactId" IS NULL AND "recipientRoutingId" IS NULL))
    )
);
CREATE UNIQUE INDEX "ProposalResponseRecord_firmId_id_key" ON "ProposalResponseRecord"("firmId", "id");
CREATE UNIQUE INDEX "ProposalResponseRecord_proposal_key" ON "ProposalResponseRecord"("firmId", "proposalId");
ALTER TABLE "ProposalResponseRecord" ADD CONSTRAINT "ProposalResponseRecord_proposal_fkey" FOREIGN KEY ("firmId", "proposalId") REFERENCES "OpportunityProposal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "ProposalResponseRecord" ADD CONSTRAINT "ProposalResponseRecord_notification_fkey" FOREIGN KEY ("firmId", "commercialNotificationId") REFERENCES "CommercialNotification"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "ProposalResponseRecord" ADD CONSTRAINT "ProposalResponseRecord_recordedBy_fkey" FOREIGN KEY ("recordedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- A response answers the proposal's own dispatch: it repeats that dispatch's offer, recipient and authority exactly, and
-- the respondent is that recipient. Responses are append-only and retained.
CREATE FUNCTION guard_proposal_response_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Proposal responses are immutable and retained';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM "CommercialNotification" n
       WHERE n."firmId" = NEW."firmId" AND n."id" = NEW."commercialNotificationId" AND n."kind" = 'PROPOSAL'
         AND n."proposalId" = NEW."proposalId" AND n."offerSha256" = NEW."offerSha256" AND n."recipient" = NEW."dispatchRecipient"
         AND n."recipientContactId" IS NOT DISTINCT FROM NEW."recipientContactId"
         AND n."recipientRoutingId" IS NOT DISTINCT FROM NEW."recipientRoutingId"
         AND n."recipientAuthorityBasis" = NEW."authorityBasis") THEN
    RAISE EXCEPTION 'A proposal response answers its own dispatch';
  END IF;
  IF lower(NEW."respondentEmail") <> lower(NEW."dispatchRecipient") THEN
    RAISE EXCEPTION 'A proposal response comes from the dispatched recipient';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER proposal_response_record_guard BEFORE INSERT OR UPDATE OR DELETE ON "ProposalResponseRecord" FOR EACH ROW EXECUTE FUNCTION guard_proposal_response_record();
