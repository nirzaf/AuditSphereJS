BEGIN;
ALTER TABLE "PlanningReceipt" DROP CONSTRAINT "PlanningReceipt_action_check",
  ADD CONSTRAINT "PlanningReceipt_action_check" CHECK (action IN ('CALCULATE_MATERIALITY','ROUND_MATERIALITY','APPROVE_MATERIALITY','CREATE_RISK'));

ALTER TABLE "RiskItem"
  ADD COLUMN assertion text,
  ADD COLUMN drivers text,
  ADD COLUMN "significanceDecision" text,
  ADD COLUMN response text,
  ADD COLUMN "controlsConsidered" text,
  ADD CONSTRAINT risk_identification_complete CHECK (
    num_nonnulls(assertion, drivers, "significanceDecision", response, "controlsConsidered") = 0 OR
    (num_nonnulls(assertion, drivers, "significanceDecision", response, description) = 5
      AND length(title) <= 200 AND length(btrim(assertion)) BETWEEN 1 AND 100
      AND length(btrim(description)) BETWEEN 1 AND 4000 AND length(btrim(drivers)) BETWEEN 1 AND 4000
      AND "significanceDecision" IN ('NORMAL','SIGNIFICANT') AND length(btrim(response)) BETWEEN 1 AND 4000
      AND ("controlsConsidered" IS NULL OR length(btrim("controlsConsidered")) BETWEEN 1 AND 4000)));

CREATE TRIGGER retain_identified_risk BEFORE UPDATE OR DELETE ON "RiskItem"
  FOR EACH ROW WHEN (OLD."significanceDecision" IS NOT NULL) EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION enforce_identified_significance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT NEW.significant AND EXISTS (SELECT FROM "RiskItem" WHERE id = NEW."riskId" AND "significanceDecision" = 'SIGNIFICANT') THEN
    RAISE EXCEPTION 'An identified significant risk cannot be downgraded';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER preserve_significant_risk BEFORE INSERT ON "RiskBandAssessment"
  FOR EACH ROW EXECUTE FUNCTION enforce_identified_significance();
COMMIT;
