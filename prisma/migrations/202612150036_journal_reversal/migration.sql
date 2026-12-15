BEGIN;
-- A linked correction must negate the posting actually reviewed, including its last edit.
CREATE FUNCTION check_period_reversal() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE original_id uuid; opposite jsonb;
BEGIN
  SELECT "reversesJournalId" INTO original_id FROM "AdjustmentJournal" WHERE id = NEW."journalId";
  IF original_id IS NULL THEN RETURN NEW; END IF;
  SELECT jsonb_agg(jsonb_build_object('accountCode', l."accountCode", 'credit', l.debit::text, 'debit', l.credit::text) ORDER BY l.position)
    INTO opposite FROM "AdjustmentJournal" j
    JOIN "AdjustmentJournalLine" l ON l."journalId" = j.id AND l."draftRevision" = j.version
    JOIN "PeriodJournalCreation" c ON c."journalId" = j.id
    WHERE j.id = original_id AND j.status = 'POSTED' AND c."decisionId" = NEW."decisionId"
      AND c.purpose = NEW.purpose AND c.origin = NEW.origin;
  IF opposite IS DISTINCT FROM NEW."originalLines" OR NEW."supersedesId" IS NOT NULL THEN
    RAISE EXCEPTION 'A reversal must negate exactly one posted source revision';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER require_period_reversal BEFORE INSERT ON "PeriodJournalCreation"
  FOR EACH ROW EXECUTE FUNCTION check_period_reversal();

CREATE FUNCTION retain_reversal_link() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."reversesJournalId" IS DISTINCT FROM OLD."reversesJournalId"
    OR (OLD."reversesJournalId" IS NOT NULL AND NEW.version <> OLD.version
      AND EXISTS (SELECT FROM "PeriodJournalCreation" WHERE "journalId" = OLD.id)) THEN
    RAISE EXCEPTION 'A reversal must retain the original posting and opposite lines';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER retain_reversal BEFORE UPDATE ON "AdjustmentJournal" FOR EACH ROW EXECUTE FUNCTION retain_reversal_link();
COMMIT;
