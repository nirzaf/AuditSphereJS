BEGIN;
ALTER TABLE "PlanningReceipt" DROP CONSTRAINT "PlanningReceipt_action_check",
  ADD CONSTRAINT "PlanningReceipt_action_check" CHECK (action IN ('CALCULATE_MATERIALITY','ROUND_MATERIALITY','APPROVE_MATERIALITY','CREATE_RISK','ASSESS_RISK','ASSIGN_RISK_OWNER','CLEAR_RISK','LINK_PROCEDURE_RISK'));

-- Preserve the retained procedure. A null risk records an explicit unlink.
CREATE TABLE "ProcedureRiskLink" (
  "procedureId" UUID NOT NULL REFERENCES "RetainedAuditProcedure"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  revision BIGINT NOT NULL CHECK (revision > 0),
  "riskId" UUID REFERENCES "RiskItem"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  "actorId" UUID NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("procedureId", revision)
);
CREATE FUNCTION check_procedure_risk_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."riskId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "RetainedAuditProcedure" p JOIN "RiskItem" r
      ON (p."firmId", p."clientId", p."engagementId") = (r."firmId", r."clientId", r."engagementId")
    WHERE p.id = NEW."procedureId" AND r.id = NEW."riskId" AND r."significanceDecision" IS NOT NULL
  ) THEN RAISE EXCEPTION 'A procedure requires an identified risk in its engagement'; END IF;
  IF NEW.revision <> 1 + COALESCE((SELECT max(revision) FROM "ProcedureRiskLink" WHERE "procedureId" = NEW."procedureId"), 0)
    THEN RAISE EXCEPTION 'Unexpected procedure risk revision'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER validate_link BEFORE INSERT ON "ProcedureRiskLink" FOR EACH ROW EXECUTE FUNCTION check_procedure_risk_link();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "ProcedureRiskLink"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
