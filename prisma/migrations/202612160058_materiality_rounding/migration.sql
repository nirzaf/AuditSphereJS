-- Each manager decision is a fresh effective assessment. The prior draft stays frozen.
ALTER TABLE "MaterialityAssessment"
  ADD COLUMN "roundedFromId" uuid,
  ADD COLUMN "roundedBy" uuid REFERENCES "User"(id) ON DELETE RESTRICT,
  ADD COLUMN "roundingRationale" varchar(4000),
  ADD CONSTRAINT materiality_rounding_lineage CHECK (
    ("roundedFromId" IS NULL AND "roundedBy" IS NULL AND "roundingRationale" IS NULL) OR
    ("roundedFromId" IS NOT NULL AND "roundedFromId" <> id AND "roundedBy" IS NOT NULL
      AND "roundingRationale" IS NOT NULL AND length(btrim("roundingRationale")) > 0
      AND "rawPlanningMateriality" IS NOT NULL AND "roundedBy" IS DISTINCT FROM "approvedBy"
      AND "sadThreshold" > 0 AND "sadThreshold" <= "tolerableError" AND "tolerableError" <= "planningMateriality"
      AND "planningMateriality" = round("planningMateriality", 2)
      AND "tolerableError" = round("tolerableError", 2) AND "sadThreshold" = round("sadThreshold", 2)));
CREATE UNIQUE INDEX "MaterialityAssessment_roundedFromId_key" ON "MaterialityAssessment" ("roundedFromId");
ALTER TABLE "MaterialityAssessment" ADD CONSTRAINT "MaterialityAssessment_roundedFromId_fkey"
  FOREIGN KEY ("roundedFromId") REFERENCES "MaterialityAssessment"(id) ON DELETE RESTRICT;

-- Base amount times percentage is the unrounded cent count. PostgreSQL round(numeric)
-- breaks ties away from zero, so handle exact even ties before checking the delta.
CREATE FUNCTION materiality_within_rounding(base numeric, rate numeric, proposed numeric)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  WITH cents AS (SELECT base * rate AS n),
  computed AS (SELECT CASE WHEN mod(n, 2) = 0.5 THEN trunc(n) ELSE round(n) END AS value FROM cents)
  SELECT value > 0 AND abs(proposed * 100 - value) * 100 <= value * 5 FROM computed
$$;
ALTER TABLE "MaterialityAssessment" ADD CONSTRAINT materiality_decision_bounds CHECK (
  "roundedFromId" IS NULL OR (
    "calculatedBy" IS DISTINCT FROM "approvedBy" AND
    materiality_within_rounding("rawPlanningMateriality", "performancePercent", "tolerableError") AND
    materiality_within_rounding("rawPlanningMateriality", "trivialPercent", "sadThreshold")));

CREATE FUNCTION protect_rounding_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prior "MaterialityAssessment"%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF EXISTS (SELECT FROM "MaterialityAssessment" WHERE "roundedFromId" = OLD.id)
      OR NEW."roundedFromId" IS DISTINCT FROM OLD."roundedFromId"
      OR (OLD."roundedFromId" IS NOT NULL AND
        (to_jsonb(NEW) - ARRAY['status','approvedAt','approvedBy']) IS DISTINCT FROM
        (to_jsonb(OLD) - ARRAY['status','approvedAt','approvedBy'])) THEN
      RAISE EXCEPTION 'Materiality rounding history is immutable';
    END IF;
  ELSIF NEW."roundedFromId" IS NOT NULL THEN
    SELECT * INTO STRICT prior FROM "MaterialityAssessment" WHERE id = NEW."roundedFromId" FOR UPDATE;
    IF NEW.status <> 'DRAFT' OR prior.status <> 'DRAFT' OR NEW."calculatedAt" <= prior."calculatedAt"
      OR (to_jsonb(NEW) - ARRAY['id','roundedFromId','roundedBy','roundingRationale','calculatedAt','planningMateriality','tolerableError','sadThreshold','inputHash'])
      IS DISTINCT FROM
         (to_jsonb(prior) - ARRAY['id','roundedFromId','roundedBy','roundingRationale','calculatedAt','planningMateriality','tolerableError','sadThreshold','inputHash']) THEN
      RAISE EXCEPTION 'Rounding must preserve the scoped calculation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER materiality_rounding_history BEFORE INSERT OR UPDATE ON "MaterialityAssessment"
FOR EACH ROW EXECUTE FUNCTION protect_rounding_decision();
