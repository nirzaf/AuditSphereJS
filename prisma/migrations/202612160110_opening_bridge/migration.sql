BEGIN;
CREATE TABLE "ClientOpeningBridge" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL,
  "periodId" uuid NOT NULL UNIQUE, "priorPeriodId" uuid NOT NULL,
  "priorRevision" bigint NOT NULL CHECK ("priorRevision" > 0),
  "sourcePackageId" uuid REFERENCES "FinancialPackage"(id) ON DELETE RESTRICT,
  "sourceHash" char(64) NOT NULL CHECK ("sourceHash" ~ '^[0-9a-f]{64}$'),
  "priorClosing" numeric(28,6) NOT NULL, "currentOpening" numeric(28,6) NOT NULL,
  residual numeric(28,6) NOT NULL CHECK (residual = "currentOpening" - "priorClosing"),
  evidence varchar(2000) NOT NULL CHECK (btrim(evidence) <> ''),
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY ("firmId","clientId","periodId") REFERENCES "ClientReportingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
  FOREIGN KEY ("priorPeriodId","priorRevision") REFERENCES "ClientPeriodDecision"("periodId",revision) ON DELETE RESTRICT
);
CREATE FUNCTION check_opening_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "ClientReportingPeriod" p JOIN "ClientReportingPeriod" oldp
    ON (oldp."firmId",oldp."clientId",oldp.id) = (p."firmId",p."clientId",p."priorPeriodId")
    WHERE p.id = NEW."periodId" AND oldp.id = NEW."priorPeriodId" AND oldp.revision = NEW."priorRevision"
      AND oldp.status = 'CLOSED' AND p.revision = 1 AND p."startDate" > oldp."endDate" AND p.currency = oldp.currency
    FOR SHARE OF oldp, p)
  THEN RAISE EXCEPTION 'A current closed predecessor is required' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER opening_period BEFORE INSERT ON "ClientOpeningBridge" FOR EACH ROW EXECUTE FUNCTION check_opening_period();
CREATE TRIGGER opening_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientOpeningBridge"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
