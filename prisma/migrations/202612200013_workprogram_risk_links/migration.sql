BEGIN;
CREATE TABLE "WorkprogramRiskLink" (
  "procedureId" UUID NOT NULL REFERENCES "AuditWorkprogramProcedure"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  revision BIGINT NOT NULL CHECK (revision > 0),
  "riskId" UUID REFERENCES "RiskItem"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  "actorId" UUID NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("procedureId", revision)
);

CREATE FUNCTION check_workprogram_risk_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "AuditWorkprogramProcedure" p
    WHERE p.id = NEW."procedureId" AND p."adoptionId" = (
      SELECT a.id FROM "AuditWorkprogramAdoption" a WHERE a."engagementId" = p."engagementId"
      ORDER BY a.version DESC LIMIT 1
    ) AND (NEW."riskId" IS NULL OR EXISTS (
      SELECT 1 FROM "RiskItem" r WHERE r.id = NEW."riskId" AND r."significanceDecision" IS NOT NULL
      AND (p."firmId",p."clientId",p."engagementId") = (r."firmId",r."clientId",r."engagementId")
    ))
  ) THEN RAISE EXCEPTION 'Use the current workprogram and an identified risk in its engagement'; END IF;
  IF NEW.revision <> 1 + COALESCE((SELECT max(revision) FROM "WorkprogramRiskLink" WHERE "procedureId" = NEW."procedureId"), 0)
    THEN RAISE EXCEPTION 'Unexpected workprogram risk revision'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER validate_link BEFORE INSERT ON "WorkprogramRiskLink" FOR EACH ROW EXECUTE FUNCTION check_workprogram_risk_link();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "WorkprogramRiskLink"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
