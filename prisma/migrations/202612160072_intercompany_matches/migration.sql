BEGIN;
-- CreateTable
CREATE TABLE "IntercompanyMatch" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "scopeId" UUID NOT NULL,
    "sellerClientId" UUID NOT NULL,
    "buyerClientId" UUID NOT NULL,
    "accountNature" VARCHAR(100) NOT NULL,
    "periodCode" VARCHAR(100) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "transactionReference" VARCHAR(200) NOT NULL,
    "sellerAmount" DECIMAL(19,6) NOT NULL,
    "buyerAmount" DECIMAL(19,6) NOT NULL,
    "matchedAmount" DECIMAL(19,6) NOT NULL,
    "difference" DECIMAL(20,6) NOT NULL,
    "unmatchedResidual" DECIMAL(20,6) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "sellerTaxonomyCode" VARCHAR(100) NOT NULL,
    "buyerTaxonomyCode" VARCHAR(100) NOT NULL,
    "differenceReason" VARCHAR(2000) NOT NULL,
    "matchMode" VARCHAR(30) NOT NULL,
    "matchGroupReference" VARCHAR(200) NOT NULL,
    "outsidePerimeterReview" BOOLEAN NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntercompanyMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchApproval" (
    "matchId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "approvedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MatchApproval_pkey" PRIMARY KEY ("matchId")
);

-- CreateIndex
CREATE INDEX "IntercompanyMatch_scopeId_createdAt_id_idx" ON "IntercompanyMatch"("scopeId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "IntercompanyMatch_scopeId_matchGroupReference_idx" ON "IntercompanyMatch"("scopeId", "matchGroupReference");

-- AddForeignKey
ALTER TABLE "IntercompanyMatch" ADD CONSTRAINT "IntercompanyMatch_firmId_groupId_scopeId_fkey" FOREIGN KEY ("firmId", "groupId", "scopeId") REFERENCES "ConsolidationScope"("firmId", "groupId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "IntercompanyMatch" ADD CONSTRAINT "IntercompanyMatch_firmId_sellerClientId_fkey" FOREIGN KEY ("firmId", "sellerClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "IntercompanyMatch" ADD CONSTRAINT "IntercompanyMatch_firmId_buyerClientId_fkey" FOREIGN KEY ("firmId", "buyerClientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "IntercompanyMatch" ADD CONSTRAINT "IntercompanyMatch_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchApproval" ADD CONSTRAINT "MatchApproval_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "IntercompanyMatch"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "MatchApproval" ADD CONSTRAINT "MatchApproval_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "IntercompanyMatch"
  ADD CHECK ("sellerClientId" <> "buyerClientId" AND "matchMode" IN ('ONE_TO_ONE','GROUPED')),
  ADD CHECK ("matchMode" <> 'GROUPED' OR btrim("matchGroupReference") <> ''),
  ADD CHECK ("outsidePerimeterReview" OR "accountNature" IN ('RECEIVABLE_PAYABLE','REVENUE_EXPENSE','DIVIDEND','INVESTMENT_EQUITY')),
  ADD CHECK (btrim("evidenceReference") <> '' AND btrim("sellerTaxonomyCode") <> '' AND btrim("buyerTaxonomyCode") <> ''),
  ADD CHECK ('NaN'::numeric NOT IN ("sellerAmount","buyerAmount","matchedAmount")),
  ADD CHECK ("matchedAmount" BETWEEN 0 AND least(abs("sellerAmount"),abs("buyerAmount"))),
  ADD CHECK (difference = "sellerAmount" + "buyerAmount" AND "unmatchedResidual" = abs("sellerAmount") + abs("buyerAmount") - 2 * "matchedAmount"),
  ADD CHECK ((difference = 0 AND "unmatchedResidual" = 0) OR btrim("differenceReason") <> '');

CREATE FUNCTION validate_intercompany_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE members integer;
BEGIN
  PERFORM id FROM "Firm" WHERE id = NEW."firmId" FOR UPDATE;
  SELECT count(DISTINCT m."clientId") INTO members FROM "ConsolidationScope" s
    JOIN "ClientReportingPeriod" p ON p.id = s."periodId"
    JOIN "ConsolidationMember" m ON m."groupId" = s."groupId" AND m."clientId" IN (NEW."sellerClientId",NEW."buyerClientId")
    WHERE s.id = NEW."scopeId" AND s."reportingCurrency" = NEW.currency
      AND s."groupRevision" = (SELECT 1 + count(*) FROM "ConsolidationMember" WHERE "groupId" = s."groupId")
      AND m."effectiveFrom" <= p."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= p."startDate");
  IF NEW."outsidePerimeterReview" THEN
    IF members <> 1 THEN RAISE EXCEPTION 'Outside review requires one member'; END IF;
  ELSIF members <> 2 OR (SELECT count(*) FROM "ComponentPin" c JOIN "PinApproval" a ON a."componentId" = c.id
    WHERE c."scopeId" = NEW."scopeId" AND c."clientId" IN (NEW."sellerClientId",NEW."buyerClientId")) <> 2
    THEN RAISE EXCEPTION 'Two approved components required'; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION validate_match_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM f.id FROM "Firm" f JOIN "IntercompanyMatch" m ON f.id = m."firmId" WHERE m.id = NEW."matchId" FOR UPDATE OF f;
  IF NOT EXISTS (SELECT FROM "IntercompanyMatch" m JOIN "ConsolidationScope" s ON s.id = m."scopeId"
    WHERE m.id = NEW."matchId" AND m."createdByUserId" <> NEW."actorId"
      AND s."groupRevision" = (SELECT 1 + count(*) FROM "ConsolidationMember" WHERE "groupId" = s."groupId")
      AND (m."matchMode" <> 'GROUPED' OR EXISTS (SELECT FROM "IntercompanyMatch" other
        WHERE other."scopeId" = m."scopeId" AND other.id <> m.id AND other."matchMode" = 'GROUPED'
          AND other."matchGroupReference" = m."matchGroupReference" AND other."accountNature" = m."accountNature"
          AND other."periodCode" = m."periodCode" AND other.currency = m.currency)))
    THEN RAISE EXCEPTION 'Match requires independent review of a current complete group'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_match BEFORE INSERT ON "IntercompanyMatch" FOR EACH ROW EXECUTE FUNCTION validate_intercompany_match();
CREATE TRIGGER check_review BEFORE INSERT ON "MatchApproval" FOR EACH ROW EXECUTE FUNCTION validate_match_approval();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "IntercompanyMatch" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "MatchApproval" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
