BEGIN;
-- CreateTable
CREATE TABLE "GroupProfile" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "framework" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "creatorId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GroupAcceptance" (
    "id" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "actorId" UUID NOT NULL,
    "acceptedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PerimeterApproval" (
    "scopeId" UUID NOT NULL,
    "acceptanceId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "approvedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PerimeterApproval_pkey" PRIMARY KEY ("scopeId")
);

-- CreateTable
CREATE TABLE "GroupJournal" (
    "id" UUID NOT NULL,
    "scopeId" UUID NOT NULL,
    "journalNumber" TEXT NOT NULL,
    "journalType" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "total" DECIMAL(22,6) NOT NULL,
    "lines" JSONB NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupJournal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GroupReview" (
    "journalId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT,
    "actorId" UUID NOT NULL,
    "decidedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupReview_pkey" PRIMARY KEY ("journalId","sequence")
);

-- CreateTable
CREATE TABLE "MatchReservation" (
    "matchId" UUID NOT NULL,
    "journalId" UUID NOT NULL,

    CONSTRAINT "MatchReservation_pkey" PRIMARY KEY ("matchId")
);

-- CreateIndex
CREATE INDEX "GroupProfile_groupId_method_currency_idx" ON "GroupProfile"("groupId", "method", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "GroupAcceptance_profileId_stage_key" ON "GroupAcceptance"("profileId", "stage");

-- CreateIndex
CREATE INDEX "GroupJournal_scopeId_createdAt_id_idx" ON "GroupJournal"("scopeId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "GroupJournal_scopeId_journalNumber_key" ON "GroupJournal"("scopeId", "journalNumber");

-- CreateIndex
CREATE INDEX "MatchReservation_journalId_idx" ON "MatchReservation"("journalId");

-- AddForeignKey
ALTER TABLE "GroupProfile" ADD CONSTRAINT "GroupProfile_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupProfile" ADD CONSTRAINT "GroupProfile_firmId_groupId_fkey" FOREIGN KEY ("firmId", "groupId") REFERENCES "ConsolidationGroup"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "GroupAcceptance" ADD CONSTRAINT "GroupAcceptance_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "GroupProfile"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "GroupAcceptance" ADD CONSTRAINT "GroupAcceptance_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PerimeterApproval" ADD CONSTRAINT "PerimeterApproval_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "ConsolidationScope"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "PerimeterApproval" ADD CONSTRAINT "PerimeterApproval_acceptanceId_fkey" FOREIGN KEY ("acceptanceId") REFERENCES "GroupAcceptance"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "PerimeterApproval" ADD CONSTRAINT "PerimeterApproval_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupJournal" ADD CONSTRAINT "GroupJournal_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupJournal" ADD CONSTRAINT "GroupJournal_scopeId_fkey" FOREIGN KEY ("scopeId") REFERENCES "ConsolidationScope"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "GroupReview" ADD CONSTRAINT "GroupReview_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "GroupJournal"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "GroupReview" ADD CONSTRAINT "GroupReview_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchReservation" ADD CONSTRAINT "MatchReservation_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "IntercompanyMatch"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "MatchReservation" ADD CONSTRAINT "MatchReservation_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "GroupJournal"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "GroupProfile" ADD CHECK (currency ~ '^[A-Z]{3}$' AND btrim(framework) <> '');
ALTER TABLE "GroupAcceptance" ADD CHECK (stage IN ('LOCAL_CONSTRUCTION','METHOD_OWNER_APPROVAL','LIVE_EVIDENCE','RELEASED') AND btrim(evidence) <> '');
ALTER TABLE "GroupJournal" ADD CHECK (total > 0 AND total <> 'NaN'::numeric AND jsonb_typeof(lines) = 'array'
  AND jsonb_array_length(lines) BETWEEN 2 AND 500 AND btrim("journalNumber") <> '' AND btrim("evidenceReference") <> '');
ALTER TABLE "GroupReview" ADD CHECK (action IN ('RETURN','RESUBMIT','APPROVE') AND
  ((action = 'RETURN' AND reason IS NOT NULL AND length(btrim(reason)) BETWEEN 1 AND 2000) OR (action <> 'RETURN' AND reason IS NULL)));

CREATE FUNCTION independent_group_acceptance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.stage IN ('METHOD_OWNER_APPROVAL','RELEASED') AND EXISTS (
    SELECT FROM "GroupProfile" WHERE id = NEW."profileId" AND "creatorId" = NEW."actorId")
    THEN RAISE EXCEPTION 'Independent group acceptance required'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER independent_acceptance BEFORE INSERT ON "GroupAcceptance" FOR EACH ROW EXECUTE FUNCTION independent_group_acceptance();

CREATE FUNCTION lock_current_perimeter(sid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM f.id FROM "Firm" f JOIN "ConsolidationScope" s ON s."firmId" = f.id WHERE s.id = sid FOR UPDATE OF f;
  IF NOT EXISTS (SELECT FROM "ConsolidationScope" s WHERE s.id = sid AND
    s."groupRevision" = (SELECT 1 + count(*) FROM "ConsolidationMember" WHERE "groupId" = s."groupId"))
    THEN RAISE EXCEPTION 'Stale perimeter'; END IF;
END;
$$;

CREATE FUNCTION validate_perimeter_approval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE required integer;
BEGIN
  PERFORM lock_current_perimeter(NEW."scopeId");
  IF NOT EXISTS (SELECT FROM "ConsolidationScope" s JOIN "GroupProfile" p ON p."groupId" = s."groupId"
    JOIN "GroupAcceptance" a ON a."profileId" = p.id AND a.stage = 'METHOD_OWNER_APPROVAL'
    WHERE s.id = NEW."scopeId" AND s."createdByUserId" <> NEW."actorId" AND a.id = NEW."acceptanceId"
      AND s.method = p.method AND s."reportingCurrency" = p.currency AND s.method = 'FULLY_OWNED_SAME_CURRENCY')
    OR EXISTS (SELECT FROM "ConsolidationOwnership" WHERE "scopeId" = NEW."scopeId")
    THEN RAISE EXCEPTION 'Independent approved method required'; END IF;
  SELECT count(DISTINCT m."clientId") INTO required FROM "ConsolidationScope" s
    JOIN "ClientReportingPeriod" r ON r.id = s."periodId" JOIN "ConsolidationMember" m ON m."groupId" = s."groupId"
    WHERE s.id = NEW."scopeId" AND m."effectiveFrom" <= r."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= r."startDate");
  IF required = 0 OR required <> (SELECT count(*) FROM "ComponentPin" c JOIN "PinApproval" a ON a."componentId" = c.id
    JOIN "ExternalPack" p ON p.id = c."packId" JOIN "ConsolidationScope" s ON s.id = c."scopeId"
    WHERE s.id = NEW."scopeId" AND p."reportingCurrency" = s."reportingCurrency")
    THEN RAISE EXCEPTION 'Approved components required'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_perimeter BEFORE INSERT ON "PerimeterApproval" FOR EACH ROW EXECUTE FUNCTION validate_perimeter_approval();

CREATE FUNCTION require_draft_perimeter() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sid uuid;
BEGIN
  IF TG_TABLE_NAME = 'ExternalPackDecision' THEN
    SELECT "scopeId" INTO sid FROM "ExternalPack" WHERE id = NEW."packId";
  ELSE sid := NEW."scopeId"; END IF;
  PERFORM lock_current_perimeter(sid);
  IF EXISTS (SELECT FROM "PerimeterApproval" WHERE "scopeId" = sid) THEN RAISE EXCEPTION 'Approved perimeter is frozen'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER draft_only BEFORE INSERT ON "ComponentPin" FOR EACH ROW EXECUTE FUNCTION require_draft_perimeter();
CREATE TRIGGER draft_only BEFORE INSERT ON "ExternalPack" FOR EACH ROW EXECUTE FUNCTION require_draft_perimeter();
CREATE TRIGGER draft_only BEFORE INSERT ON "ExternalPackDecision" FOR EACH ROW EXECUTE FUNCTION require_draft_perimeter();
CREATE TRIGGER draft_only BEFORE INSERT ON "ConsolidationOwnership" FOR EACH ROW EXECUTE FUNCTION require_draft_perimeter();

CREATE FUNCTION validate_group_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM lock_current_perimeter(NEW."scopeId");
  IF NOT EXISTS (SELECT FROM "PerimeterApproval" a JOIN "ConsolidationScope" s ON s.id = a."scopeId"
    WHERE s.id = NEW."scopeId" AND s."reportingCurrency" = NEW.currency)
    OR EXISTS (SELECT FROM jsonb_array_elements(NEW.lines) l WHERE coalesce(l->>'debit','') !~ '^[0-9]{1,13}[.][0-9]{6}$'
      OR coalesce(l->>'credit','') !~ '^[0-9]{1,13}[.][0-9]{6}$' OR ((l->>'debit')::numeric > 0) = ((l->>'credit')::numeric > 0)
      OR coalesce(btrim(l->>'taxonomyCode'),'') = '' OR coalesce(btrim(l->>'description'),'') = ''
      OR (l->>'intercompanyMatchId' IS NOT NULL AND NOT EXISTS (SELECT FROM "IntercompanyMatch" m JOIN "MatchApproval" a ON a."matchId" = m.id
        WHERE m.id = (l->>'intercompanyMatchId')::uuid AND m."scopeId" = NEW."scopeId" AND NOT m."outsidePerimeterReview")))
    OR (SELECT sum((l->>'debit')::numeric) FROM jsonb_array_elements(NEW.lines) l) <> NEW.total
    OR (SELECT sum((l->>'credit')::numeric) FROM jsonb_array_elements(NEW.lines) l) <> NEW.total
    THEN RAISE EXCEPTION 'Invalid group journal'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_group_journal BEFORE INSERT ON "GroupJournal" FOR EACH ROW EXECUTE FUNCTION validate_group_journal();

CREATE FUNCTION validate_group_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE j "GroupJournal"; prior "GroupReview";
BEGIN
  SELECT * INTO STRICT j FROM "GroupJournal" WHERE id = NEW."journalId";
  PERFORM lock_current_perimeter(j."scopeId");
  SELECT * INTO prior FROM "GroupReview" WHERE "journalId" = j.id AND sequence <> NEW.sequence ORDER BY sequence DESC LIMIT 1;
  IF NEW.sequence <> coalesce(prior.sequence,0) + 1 OR prior.action = 'APPROVE'
    OR (NEW.action = 'RESUBMIT') <> (coalesce(prior.action,'') = 'RETURN')
    OR (NEW.action <> 'RESUBMIT' AND (NEW."actorId" = j."createdByUserId" OR NEW."actorId" = prior."actorId"))
    THEN RAISE EXCEPTION 'Invalid journal decision'; END IF;
  IF NEW.action = 'APPROVE' THEN
    INSERT INTO "MatchReservation" ("matchId","journalId")
      SELECT DISTINCT (l->>'intercompanyMatchId')::uuid,j.id FROM jsonb_array_elements(j.lines) l WHERE l->>'intercompanyMatchId' IS NOT NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_group_review AFTER INSERT ON "GroupReview" FOR EACH ROW EXECUTE FUNCTION validate_group_review();

CREATE FUNCTION validate_match_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "GroupJournal" j JOIN "GroupReview" r ON r."journalId" = j.id AND r.action = 'APPROVE'
    CROSS JOIN LATERAL jsonb_array_elements(j.lines) l WHERE j.id = NEW."journalId"
      AND (l->>'intercompanyMatchId')::uuid = NEW."matchId")
    THEN RAISE EXCEPTION 'Reservation requires a linked approved journal'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_reservation BEFORE INSERT ON "MatchReservation" FOR EACH ROW EXECUTE FUNCTION validate_match_reservation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "GroupProfile" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "GroupAcceptance" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "PerimeterApproval" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "GroupJournal" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "GroupReview" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "MatchReservation" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
