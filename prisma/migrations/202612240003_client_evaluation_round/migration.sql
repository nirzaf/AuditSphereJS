-- docs/parity D-P9: "inputGeneration" counted two things: a changed fact about the client, and every new evaluation of
-- it. So evaluating a client for next year, or for a second service, made the decision behind every open engagement and
-- the audit work recorded on it stale. Evaluations now have their own number, and only a changed fact makes earlier
-- decisions and work stale. Until now both numbers were the same.
ALTER TABLE "Client" ADD COLUMN "evaluationRound" bigint NOT NULL DEFAULT 1;
UPDATE "Client" SET "evaluationRound" = "inputGeneration";
ALTER TABLE "Client" ADD CONSTRAINT "Client_evaluationRound_check" CHECK ("evaluationRound" >= "inputGeneration");

-- Decisions refuse every UPDATE. USING fills the new column without one.
ALTER TABLE "ClientAcceptanceDecision" ADD COLUMN "evaluationRound" bigint;
ALTER TABLE "ClientAcceptanceDecision" ALTER COLUMN "evaluationRound" TYPE bigint USING generation,
  ALTER COLUMN "evaluationRound" SET NOT NULL,
  ADD CONSTRAINT "ClientAcceptanceDecision_evaluationRound_check" CHECK ("evaluationRound" >= generation);
CREATE INDEX "ClientAcceptanceDecision_round_idx" ON "ClientAcceptanceDecision"("firmId", "clientId", "evaluationRound");

-- A changed fact needs a new evaluation, whoever records it.
CREATE FUNCTION client_evaluation_round() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW."evaluationRound" := greatest(NEW."evaluationRound", NEW."inputGeneration");
  ELSIF NEW."inputGeneration" > OLD."inputGeneration" AND NEW."evaluationRound" = OLD."evaluationRound" THEN
    NEW."evaluationRound" := greatest(OLD."evaluationRound" + 1, NEW."inputGeneration");
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER client_evaluation_round BEFORE INSERT OR UPDATE OF "inputGeneration" ON "Client"
  FOR EACH ROW EXECUTE FUNCTION client_evaluation_round();

-- A decision without a number belongs to the client's current evaluation. One on older facts keeps their number.
CREATE FUNCTION client_decision_evaluation_round() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW."evaluationRound" IS NULL THEN
    NEW."evaluationRound" := coalesce((SELECT c."evaluationRound" FROM public."Client" c
      WHERE c.id = NEW."clientId" AND c."inputGeneration" = NEW.generation), NEW.generation);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER client_decision_evaluation_round BEFORE INSERT ON "ClientAcceptanceDecision"
  FOR EACH ROW EXECUTE FUNCTION client_decision_evaluation_round();
