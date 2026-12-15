-- Client conversion (source ClientConversionWorkspace, PracticeCrmService.ConvertToClientDraftAsync and
-- ClientPortalIntent): an accepted, won proposal links the canonical prospect the Partner evaluated, records
-- one portal intent for the client's primary contact and keeps an immutable receipt of the reviewed request.

CREATE TABLE "ClientConversion" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "proposalId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorGeneration" VARCHAR(64) NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" CHAR(64) NOT NULL,
    "previewJson" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "ClientConversion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientConversion_values_check" CHECK (
      length("actorGeneration") > 0 AND "requestId" <> '00000000-0000-0000-0000-000000000000'::uuid
      AND "requestHash" ~ '^[0-9a-f]{64}$' AND "reviewBasis" ~ '^[0-9a-f]{64}$' AND length("previewJson") BETWEEN 1 AND 200000
    )
);
CREATE UNIQUE INDEX "ClientConversion_request_key" ON "ClientConversion"("firmId", "actorId", "requestId");
CREATE UNIQUE INDEX "ClientConversion_proposal_key" ON "ClientConversion"("proposalId");
CREATE INDEX "ClientConversion_client_idx" ON "ClientConversion"("firmId", "clientId");
ALTER TABLE "ClientConversion" ADD CONSTRAINT "ClientConversion_proposal_fkey" FOREIGN KEY ("firmId", "proposalId") REFERENCES "OpportunityProposal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "ClientConversion" ADD CONSTRAINT "ClientConversion_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "ClientConversion" ADD CONSTRAINT "ClientConversion_actor_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT;

-- A receipt is the retained record of one reviewed conversion: it must name the proposal's own client link.
CREATE FUNCTION guard_client_conversion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Client conversion receipts are append-only';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "OpportunityProposal" p WHERE p."firmId" = NEW."firmId" AND p."id" = NEW."proposalId"
                 AND p."practiceClientId" = NEW."clientId" AND p."status" = 'ACCEPTED') THEN
    RAISE EXCEPTION 'A conversion receipt names the accepted proposal''s client link';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER client_conversion_guard BEFORE INSERT OR UPDATE OR DELETE ON "ClientConversion"
FOR EACH ROW EXECUTE FUNCTION guard_client_conversion();

CREATE TABLE "ClientPortalIntent" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "clientContactId" UUID NOT NULL,
    "recipientEmail" VARCHAR(320) NOT NULL,
    "sourceProposalId" UUID NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'AWAITING_ACCEPTANCE',
    "activatedEngagementId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "ClientPortalIntent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClientPortalIntent_values_check" CHECK (
      "state" IN ('AWAITING_ACCEPTANCE', 'READY_TO_INVITE', 'INVITED') AND length("recipientEmail") > 3
      AND ("state" = 'AWAITING_ACCEPTANCE' OR "activatedEngagementId" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX "ClientPortalIntent_client_key" ON "ClientPortalIntent"("firmId", "clientId");
ALTER TABLE "ClientPortalIntent" ADD CONSTRAINT "ClientPortalIntent_client_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "ClientPortalIntent" ADD CONSTRAINT "ClientPortalIntent_contact_fkey" FOREIGN KEY ("firmId", "clientId", "clientContactId") REFERENCES "ClientContact"("firmId", "clientId", "id") ON DELETE RESTRICT;
ALTER TABLE "ClientPortalIntent" ADD CONSTRAINT "ClientPortalIntent_proposal_fkey" FOREIGN KEY ("firmId", "sourceProposalId") REFERENCES "OpportunityProposal"("firmId", "id") ON DELETE RESTRICT;
ALTER TABLE "ClientPortalIntent" ADD CONSTRAINT "ClientPortalIntent_engagement_fkey" FOREIGN KEY ("activatedEngagementId") REFERENCES "Engagement"("id") ON DELETE RESTRICT;

-- An intent grants nothing and is retained: its client, contact, recipient and source never change.
CREATE FUNCTION guard_client_portal_intent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Client portal intents are retained';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."firmId" <> OLD."firmId" OR NEW."clientId" <> OLD."clientId"
     OR NEW."clientContactId" <> OLD."clientContactId" OR NEW."recipientEmail" <> OLD."recipientEmail"
     OR NEW."sourceProposalId" <> OLD."sourceProposalId" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A client portal intent''s recipient and source are immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER client_portal_intent_guard BEFORE UPDATE OR DELETE ON "ClientPortalIntent"
FOR EACH ROW EXECUTE FUNCTION guard_client_portal_intent();
