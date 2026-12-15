BEGIN;
-- DropIndex
DROP INDEX "AdjustmentJournalLine_journalId_position_key";

-- AlterTable
ALTER TABLE "AdjustmentJournalLine" ADD COLUMN     "draftRevision" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "PeriodJournalAction" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "journalId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "reviewBasis" CHAR(64) NOT NULL,
    "action" VARCHAR(12) NOT NULL,
    "actorId" UUID NOT NULL,
    "actorEpoch" VARCHAR(19) NOT NULL,
    "oldStatus" VARCHAR(12) NOT NULL,
    "newStatus" VARCHAR(12) NOT NULL,
    "oldRevision" INTEGER NOT NULL,
    "newRevision" INTEGER NOT NULL,
    "reason" VARCHAR(4000) NOT NULL,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "PeriodJournalAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalReflection" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "journalId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "actorId" UUID NOT NULL,
    "state" VARCHAR(24) NOT NULL,
    "evidence" VARCHAR(2000) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "JournalReflection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PeriodJournalAction_journalId_action_newRevision_idx" ON "PeriodJournalAction"("journalId", "action", "newRevision");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodJournalAction_firmId_actorId_requestId_key" ON "PeriodJournalAction"("firmId", "actorId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodJournalAction_journalId_sequence_key" ON "PeriodJournalAction"("journalId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "JournalReflection_firmId_actorId_requestId_key" ON "JournalReflection"("firmId", "actorId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalReflection_journalId_sequence_key" ON "JournalReflection"("journalId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "AdjustmentJournalLine_journalId_draftRevision_position_key" ON "AdjustmentJournalLine"("journalId", "draftRevision", "position");

-- AddForeignKey
ALTER TABLE "PeriodJournalAction" ADD CONSTRAINT "PeriodJournalAction_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodJournalAction" ADD CONSTRAINT "journal_action_source" FOREIGN KEY ("firmId", "clientId", "engagementId", "journalId") REFERENCES "PeriodJournalCreation"("firmId", "clientId", "engagementId", "journalId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "JournalReflection" ADD CONSTRAINT "JournalReflection_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalReflection" ADD CONSTRAINT "reflection_journal_source" FOREIGN KEY ("firmId", "clientId", "engagementId", "journalId") REFERENCES "PeriodJournalCreation"("firmId", "clientId", "engagementId", "journalId") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE OR REPLACE FUNCTION require_balanced_adjustment_journal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE line_count int; total_debit numeric; total_credit numeric;
BEGIN
  IF NEW."status" = 'POSTED' AND OLD."status" = 'DRAFT' THEN
    SELECT count(*), coalesce(sum("debit"), 0), coalesce(sum("credit"), 0) INTO line_count, total_debit, total_credit
    FROM "AdjustmentJournalLine" WHERE "journalId" = NEW."id" AND "draftRevision" = CASE WHEN EXISTS (SELECT FROM "PeriodJournalCreation" WHERE "journalId" = NEW.id) THEN NEW.version ELSE 1 END;
    IF line_count < 2 THEN RAISE EXCEPTION 'An adjustment journal needs at least two lines'; END IF;
    IF total_debit <> total_credit THEN RAISE EXCEPTION 'An adjustment journal must balance (debit % vs credit %)', total_debit, total_credit; END IF;
    IF total_debit = 0 THEN RAISE EXCEPTION 'An adjustment journal must not be zero'; END IF;
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE "JournalReflection" ADD CONSTRAINT reflection_state CHECK (
  state IN ('NOT_REFLECTED','REFLECTED','PARTIALLY_REFLECTED','NOT_APPLICABLE')
  AND (state NOT IN ('REFLECTED','PARTIALLY_REFLECTED') OR btrim(evidence) <> '')
  AND sequence > 0 AND revision > 0 AND "requestHash" ~ '^[a-f0-9]{64}$');
ALTER TABLE "PeriodJournalAction" ADD CONSTRAINT action_transition CHECK (
  sequence BETWEEN 1 AND 999 AND "requestHash" ~ '^[a-f0-9]{64}$' AND "reviewBasis" ~ '^[a-f0-9]{64}$'
  AND btrim(reason) <> '' AND btrim("evidenceReference") <> ''
  AND "newRevision" = "oldRevision" + CASE WHEN action = 'UPDATE' THEN 1 ELSE 0 END
  AND ((action = 'UPDATE' AND "oldStatus" IN ('Draft','Returned') AND "newStatus" = "oldStatus")
    OR (action = 'SUBMIT' AND "oldStatus" IN ('Draft','Returned') AND "newStatus" = 'Submitted')
    OR (action = 'RETURN' AND "oldStatus" = 'Submitted' AND "newStatus" = 'Returned' AND length(reason) <= 2000)
    OR (action = 'POST' AND "oldStatus" = 'Submitted' AND "newStatus" = 'Posted')));
CREATE TRIGGER retain_journal_action BEFORE UPDATE OR DELETE OR TRUNCATE ON "PeriodJournalAction"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_journal_reflection BEFORE UPDATE OR DELETE OR TRUNCATE ON "JournalReflection"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION retain_journal_revision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND EXISTS (SELECT FROM "PeriodJournalCreation" WHERE "journalId" = OLD."journalId") THEN
    RAISE EXCEPTION 'Retained journal lines are immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF EXISTS (SELECT FROM "PeriodJournalCreation" WHERE "journalId" = NEW."journalId") THEN
    IF TG_OP <> 'INSERT' OR NOT EXISTS (
      SELECT FROM "AdjustmentJournal" j JOIN "PeriodJournalCreation" c ON c."journalId" = j.id
      JOIN "PeriodSourceDecision" d ON d.id = c."decisionId"
      JOIN "PeriodDatasetRow" r ON r."datasetId" = d."datasetId" AND r.entity = d.entity
      WHERE j.id = NEW."journalId" AND j.version + 1 = NEW."draftRevision" AND r."accountCode" = NEW."accountCode"
    ) THEN RAISE EXCEPTION 'Append only the next revision from the bound source'; END IF;
  ELSIF NEW."draftRevision" <> 1 THEN RAISE EXCEPTION 'Unexpected legacy revision';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER retain_revision BEFORE INSERT OR UPDATE OR DELETE ON "AdjustmentJournalLine"
  FOR EACH ROW EXECUTE FUNCTION retain_journal_revision();

CREATE FUNCTION check_revision_lines() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "PeriodJournalAction" WHERE "journalId" = NEW."journalId"
    AND action = 'UPDATE' AND "newRevision" = NEW."draftRevision") THEN
    RAISE EXCEPTION 'Revision lines require an accepted edit';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER require_revision_edit AFTER INSERT ON "AdjustmentJournalLine"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."draftRevision" > 1) EXECUTE FUNCTION check_revision_lines();

CREATE FUNCTION check_journal_action() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE j "AdjustmentJournal"; prior "PeriodJournalAction";
BEGIN
  SELECT * INTO STRICT j FROM "AdjustmentJournal" WHERE id = NEW."journalId" FOR UPDATE;
  SELECT * INTO prior FROM "PeriodJournalAction" WHERE "journalId" = j.id ORDER BY sequence DESC LIMIT 1;
  IF NEW.sequence <> coalesce(prior.sequence,0)+1 OR NEW."oldStatus" <> coalesce(prior."newStatus",'Draft')
    OR NEW."oldRevision" <> coalesce(prior."newRevision",1) OR NEW."newRevision" <> j.version
    OR (NEW.action IN ('POST','RETURN') AND NEW."actorId" IN (j."createdBy", prior."actorId"))
    OR (NEW.action = 'POST' AND (j.status <> 'POSTED' OR j."postedBy" IS DISTINCT FROM NEW."actorId"))
    OR (NEW.action <> 'POST' AND j.status <> 'DRAFT') THEN
    RAISE EXCEPTION 'Inconsistent journal action';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_action BEFORE INSERT ON "PeriodJournalAction" FOR EACH ROW EXECUTE FUNCTION check_journal_action();

CREATE FUNCTION check_journal_revision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT FROM "PeriodJournalCreation" WHERE "journalId" = NEW.id) AND
    (NEW."createdBy" <> OLD."createdBy" OR NEW.reference <> OLD.reference OR NOT EXISTS (
      SELECT FROM "PeriodJournalAction" a WHERE a."journalId" = NEW.id AND a."newRevision" = NEW.version
        AND ((NEW.status = 'POSTED' AND a.action = 'POST' AND NEW.version = OLD.version)
          OR (NEW.status = 'DRAFT' AND a.action = 'UPDATE' AND NEW.version = OLD.version + 1))
    )) THEN RAISE EXCEPTION 'Source-bound journal change needs a matching action'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER require_journal_action AFTER UPDATE ON "AdjustmentJournal"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_revision();

CREATE FUNCTION check_reflection() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "AdjustmentJournal" WHERE id = NEW."journalId" AND version = NEW.revision
    AND status = 'POSTED' AND "createdBy" <> NEW."actorId")
  THEN RAISE EXCEPTION 'Reconcile only an independently reviewed posting'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_reflection BEFORE INSERT ON "JournalReflection" FOR EACH ROW EXECUTE FUNCTION check_reflection();
COMMIT;
