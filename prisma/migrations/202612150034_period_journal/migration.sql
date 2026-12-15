BEGIN;
-- CreateTable
CREATE TABLE "PeriodJournalCreation" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "journalId" UUID NOT NULL,
    "decisionId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorEpoch" VARCHAR(19) NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" CHAR(64) NOT NULL,
    "purpose" VARCHAR(40) NOT NULL,
    "origin" VARCHAR(40) NOT NULL,
    "reason" VARCHAR(4000) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "supersedesId" UUID,
    "supersedesRevision" INTEGER,
    "originalLines" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "PeriodJournalCreation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PeriodJournalCreation_journalId_key" ON "PeriodJournalCreation"("journalId");

-- CreateIndex
CREATE INDEX "PeriodJournalCreation_decisionId_idx" ON "PeriodJournalCreation"("decisionId");

-- CreateIndex
CREATE UNIQUE INDEX "period_journal_scope_key" ON "PeriodJournalCreation"("firmId", "clientId", "engagementId", "journalId");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodJournalCreation_firmId_actorId_requestId_key" ON "PeriodJournalCreation"("firmId", "actorId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "adjustment_scope_key" ON "AdjustmentJournal"("firmId", "clientId", "engagementId", "id");

-- AddForeignKey
ALTER TABLE "PeriodJournalCreation" ADD CONSTRAINT "PeriodJournalCreation_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodJournalCreation" ADD CONSTRAINT "period_journal_owner" FOREIGN KEY ("firmId", "clientId", "engagementId", "journalId") REFERENCES "AdjustmentJournal"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "PeriodJournalCreation" ADD CONSTRAINT "period_journal_decision" FOREIGN KEY ("firmId", "clientId", "engagementId", "decisionId") REFERENCES "PeriodSourceDecision"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "PeriodJournalCreation" ADD CONSTRAINT journal_creation_identity CHECK (
  "requestHash" ~ '^[0-9a-f]{64}$' AND "reviewBasis" ~ '^[0-9a-f]{64}$'
  AND purpose IN ('REPORTING_ADJUSTMENT','PRESENTATION_RECLASSIFICATION','CLIENT_BOOK_CORRECTION')
  AND origin IN ('AUDIT_PROPOSED','CLIENT_REQUESTED','MANAGEMENT_PROVIDED','IMPORTED')
  AND jsonb_typeof("originalLines") = 'array' AND jsonb_array_length("originalLines") BETWEEN 2 AND 500
  AND btrim(reason) <> '' AND btrim("evidenceReference") <> ''
  AND ("supersedesId" IS NULL) = ("supersedesRevision" IS NULL) AND "supersedesRevision" > 0);
CREATE FUNCTION validate_period_journal_creation() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "AdjustmentJournal" j WHERE j.id = NEW."journalId" AND j."createdBy" = NEW."actorId"
    AND j.status = 'DRAFT' AND j.version = 1) THEN
    RAISE EXCEPTION 'Source binding requires the original author and draft revision';
  END IF;
  IF NEW."originalLines" IS DISTINCT FROM (
    SELECT jsonb_agg(jsonb_build_object('accountCode', l."accountCode", 'debit', l.debit::text, 'credit', l.credit::text) ORDER BY l.position)
    FROM "AdjustmentJournalLine" l WHERE l."journalId" = NEW."journalId"
  ) OR EXISTS (
    SELECT FROM "AdjustmentJournalLine" l WHERE l."journalId" = NEW."journalId" AND NOT EXISTS (
      SELECT FROM "PeriodSourceDecision" d JOIN "PeriodDatasetRow" r ON r."datasetId" = d."datasetId"
      WHERE d.id = NEW."decisionId" AND r."accountCode" = l."accountCode" AND r.entity = d.entity
    )
  ) THEN RAISE EXCEPTION 'Journal must retain the exact lines and accounts of its source'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validate_period_creation BEFORE INSERT ON "PeriodJournalCreation"
  FOR EACH ROW EXECUTE FUNCTION validate_period_journal_creation();
CREATE TRIGGER retain_period_creation BEFORE UPDATE OR DELETE OR TRUNCATE ON "PeriodJournalCreation"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
