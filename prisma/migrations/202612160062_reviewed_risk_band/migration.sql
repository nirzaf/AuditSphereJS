BEGIN;
ALTER TABLE "PlanningReceipt" DROP CONSTRAINT "PlanningReceipt_action_check",
  ADD CONSTRAINT "PlanningReceipt_action_check" CHECK (action IN ('CALCULATE_MATERIALITY','ROUND_MATERIALITY','APPROVE_MATERIALITY','CREATE_RISK','ASSESS_RISK','ASSIGN_RISK_OWNER','CLEAR_RISK'));

-- Preserve recorded legacy versions. In reviewed assessments, scores are qualitative evidence only.
ALTER TABLE "RiskBandAssessment" ADD COLUMN "criticalEstimate" boolean NOT NULL DEFAULT false,
  ADD COLUMN "assessmentRationale" text,
  ADD CONSTRAINT reviewed_risk_metadata CHECK ("ruleVersion" = 'STE-RISK-BAND-2026.3'
    OR ("assessmentRationale" IS NULL AND NOT "criticalEstimate"));

ALTER TABLE "RiskBandAssessment" DROP CONSTRAINT risk_band_derivation_check;
ALTER TABLE "RiskBandAssessment" ADD CONSTRAINT risk_band_derivation_check CHECK (
  CASE WHEN "ruleVersion" = 'STE-RISK-BAND-2026.1' THEN "band" = CASE
      WHEN "significant" OR "fraudRisk" THEN 'RED'
      WHEN "likelihood" * "magnitude" >= 6 THEN 'RED'
      WHEN "likelihood" * "magnitude" >= 3 THEN 'AMBER'
      ELSE 'GREEN' END
    ELSE "band" = CASE
      WHEN "significant" OR "fraudRisk" OR "criticalEstimate" THEN 'RED'
      WHEN "absoluteBalance" >= "planningMateriality" THEN 'RED'
      WHEN "absoluteBalance" >= "tolerableError" THEN 'AMBER'
      ELSE 'GREEN' END
  END);

ALTER TABLE "RiskBandAssessment" DROP CONSTRAINT risk_band_colour_inputs_check;
ALTER TABLE "RiskBandAssessment" ADD CONSTRAINT risk_band_colour_inputs_check CHECK (
  "ruleVersion" = 'STE-RISK-BAND-2026.1' OR (
    (CASE WHEN "ruleVersion" = 'STE-RISK-BAND-2026.3' THEN
      "likelihood" IS NOT NULL AND "likelihood" BETWEEN 1 AND 3 AND "magnitude" IS NOT NULL AND "magnitude" BETWEEN 1 AND 3
      AND "assessmentRationale" IS NOT NULL AND length(btrim("assessmentRationale")) BETWEEN 1 AND 4000
    ELSE "likelihood" IS NULL AND "magnitude" IS NULL END)
    AND "accountCode" IS NOT NULL AND length(trim("accountCode")) > 0
    AND "absoluteBalance" IS NOT NULL AND "absoluteBalance" >= 0
    AND "tolerableError" IS NOT NULL AND "tolerableError" > 0
    AND "planningMateriality" IS NOT NULL AND "planningMateriality" >= "tolerableError"
    AND "materialityAssessmentId" IS NOT NULL));
-- Apply the independent reviewer rule to future clearances without rewriting history.
CREATE FUNCTION require_independent_risk_clearance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM "RiskBandAssessment" WHERE id = NEW."assessmentId" AND "assessedBy" = NEW."partnerId") THEN
    RAISE EXCEPTION 'The assessor cannot clear their own risk band';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER independent_risk_clearance BEFORE INSERT ON "RiskPartnerClearance"
FOR EACH ROW EXECUTE FUNCTION require_independent_risk_clearance();
COMMIT;
