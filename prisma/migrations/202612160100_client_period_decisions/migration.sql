BEGIN;
CREATE TABLE "ClientPeriodDecision" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "periodId" uuid NOT NULL,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('CLOSE','REOPEN')),
  revision bigint NOT NULL CHECK (revision > 1),
  reason varchar(2000) NOT NULL CHECK (btrim(reason) <> ''),
  "recordedAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY ("firmId","clientId","periodId") REFERENCES "ClientReportingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
  UNIQUE ("periodId",revision)
);
CREATE INDEX "ClientPeriodDecision_history" ON "ClientPeriodDecision" ("firmId","clientId",action,"recordedAt",id);
CREATE TRIGGER client_decision_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientPeriodDecision"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

ALTER TABLE "ClientReportingPeriod"
  DROP CONSTRAINT "ClientReportingPeriod_status_check",
  DROP CONSTRAINT "ClientReportingPeriod_revision_check",
  ADD CONSTRAINT client_period_state CHECK (revision > 0 AND status = CASE WHEN revision % 2 = 1 THEN 'DRAFT' ELSE 'CLOSED' END);
DROP TRIGGER client_period_immutable ON "ClientReportingPeriod";
CREATE TRIGGER client_period_immutable BEFORE DELETE OR TRUNCATE ON "ClientReportingPeriod"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION guard_client_period_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.revision <> 1 THEN RAISE EXCEPTION 'Periods start at revision one' USING ERRCODE = '23514'; END IF;
  ELSIF NEW.revision <> OLD.revision + 1 OR
      (to_jsonb(NEW) - 'status' - 'revision') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'revision') OR
      NOT EXISTS (SELECT FROM "ClientPeriodDecision" d WHERE d."periodId" = OLD.id AND d.revision = NEW.revision
        AND d.action = CASE WHEN NEW.status = 'CLOSED' THEN 'CLOSE' ELSE 'REOPEN' END) THEN
    RAISE EXCEPTION 'A matching period decision is required' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER client_period_revision BEFORE INSERT OR UPDATE ON "ClientReportingPeriod"
  FOR EACH ROW EXECUTE FUNCTION guard_client_period_revision();

CREATE FUNCTION apply_client_period_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM "AuditEvent" a JOIN "Engagement" e ON e.id = a."engagementId"
    WHERE e."firmId" = NEW."firmId" AND e."clientId" = NEW."clientId"
      AND a."actorId" = NEW."actorId" AND a.action = 'CLIENT_PERIOD_' || NEW.action
      AND a.payload = jsonb_build_object('clientId', NEW."clientId", 'periodId', NEW."periodId",
        'decisionId', NEW.id, 'revision', NEW.revision::text)
  ) THEN RAISE EXCEPTION 'Period decision requires a scoped audit event' USING ERRCODE = '23514'; END IF;
  UPDATE "ClientReportingPeriod" SET revision = NEW.revision,
    status = CASE WHEN NEW.action = 'CLOSE' THEN 'CLOSED' ELSE 'DRAFT' END
    WHERE id = NEW."periodId" AND "firmId" = NEW."firmId" AND "clientId" = NEW."clientId"
      AND revision = NEW.revision - 1 AND status = CASE WHEN NEW.action = 'CLOSE' THEN 'DRAFT' ELSE 'CLOSED' END;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid period decision sequence' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER client_period_decision AFTER INSERT ON "ClientPeriodDecision"
  FOR EACH ROW EXECUTE FUNCTION apply_client_period_decision();
COMMIT;
