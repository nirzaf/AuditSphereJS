-- Opportunities raised from qualified leads (source Opportunity) and the commercial standing of a
-- client (source PracticeClient.Status PROSPECT or ACCEPTED, decision D-P8). Commercial standing is
-- separate from the client's lifecycle status (ACTIVE, SUSPENDED, ARCHIVED). Clients recorded before
-- this migration were onboarded directly and are accepted.
ALTER TABLE "Client" ADD COLUMN "commercialStatus" VARCHAR(16) NOT NULL DEFAULT 'ACCEPTED';
ALTER TABLE "Client" ADD CONSTRAINT "Client_commercialStatus_check" CHECK ("commercialStatus" IN ('PROSPECT', 'ACCEPTED'));

CREATE TABLE "Opportunity" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "acceptanceClientId" UUID,
    "discoveryIdentitySha256" CHAR(64),
    "practiceClientId" UUID,
    "serviceRoute" VARCHAR(100) NOT NULL,
    "entityScope" VARCHAR(10000) NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "expectedFee" NUMERIC(19, 6),
    "currency" CHAR(3),
    "entityScopeConfirmedByUserId" UUID,
    "entityScopeConfirmedAt" TIMESTAMPTZ(6),
    "probability" NUMERIC(9, 6),
    "ownerUserId" UUID,
    "nextAction" TEXT,
    "stage" VARCHAR(20) NOT NULL DEFAULT 'DISCOVERY',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Opportunity_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Opportunity_stage_check" CHECK ("stage" IN ('DISCOVERY', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST')),
    CONSTRAINT "Opportunity_period_check" CHECK ("periodStart" <= "periodEnd"),
    CONSTRAINT "Opportunity_fee_check" CHECK (("expectedFee" IS NULL) = ("currency" IS NULL) AND ("expectedFee" IS NULL OR "expectedFee" >= 0)),
    CONSTRAINT "Opportunity_currency_check" CHECK ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "Opportunity_probability_check" CHECK ("probability" IS NULL OR "probability" BETWEEN 0 AND 100),
    CONSTRAINT "Opportunity_scope_confirmation_check" CHECK (("entityScopeConfirmedByUserId" IS NULL) = ("entityScopeConfirmedAt" IS NULL)),
    CONSTRAINT "Opportunity_hash_check" CHECK ("discoveryIdentitySha256" IS NULL OR "discoveryIdentitySha256" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "Opportunity_firmId_id_key" ON "Opportunity"("firmId", "id");
CREATE INDEX "Opportunity_lead_idx" ON "Opportunity"("firmId", "leadId", "createdAt" DESC, "id");
CREATE INDEX "Opportunity_acceptanceClient_idx" ON "Opportunity"("firmId", "acceptanceClientId");
ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_lead_fkey" FOREIGN KEY ("firmId", "leadId") REFERENCES "Lead"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_acceptanceClient_fkey" FOREIGN KEY ("firmId", "acceptanceClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_practiceClient_fkey" FOREIGN KEY ("firmId", "practiceClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_scopeConfirmedBy_fkey" FOREIGN KEY ("entityScopeConfirmedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
ALTER TABLE "Opportunity" ADD CONSTRAINT "Opportunity_owner_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT;
-- An opportunity is never deleted; it closes as WON or LOST.
CREATE FUNCTION guard_opportunity_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Opportunities are retained';
END;
$$;
CREATE TRIGGER opportunity_retained BEFORE DELETE ON "Opportunity" FOR EACH ROW EXECUTE FUNCTION guard_opportunity_delete();

ALTER TABLE "LeadActivity" ADD CONSTRAINT "LeadActivity_opportunity_fkey" FOREIGN KEY ("firmId", "opportunityId") REFERENCES "Opportunity"("firmId", "id") ON DELETE RESTRICT;
