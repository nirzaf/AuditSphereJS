BEGIN;
CREATE TABLE "FxSchedule" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "engagementId" uuid NOT NULL, "periodId" uuid NOT NULL,
  "asOfDate" date NOT NULL, "functionalCurrency" char(3) NOT NULL CHECK ("functionalCurrency" ~ '^[A-Z]{3}$'),
  "rateSetId" uuid NOT NULL REFERENCES "CurrencyConfiguration"(id) ON DELETE RESTRICT,
  "policyId" uuid NOT NULL REFERENCES "CurrencyConfiguration"(id) ON DELETE RESTRICT,
  "inputHash" text NOT NULL CHECK ("inputHash" ~ '^[a-f0-9]{64}$'),
  "total" numeric(19,6) NOT NULL, items jsonb NOT NULL CHECK (jsonb_typeof(items)='array' AND jsonb_array_length(items) BETWEEN 1 AND 500),
  "createdByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("firmId","clientId","engagementId") REFERENCES "Engagement"("firmId","clientId",id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId","clientId","periodId") REFERENCES "ClientReportingPeriod"("firmId","clientId",id) ON DELETE RESTRICT,
  CONSTRAINT fx_input UNIQUE ("engagementId","periodId","inputHash")
);
CREATE INDEX fx_history ON "FxSchedule" ("firmId","engagementId","createdAt");
CREATE TABLE "FxDecision" (
  "scheduleId" uuid PRIMARY KEY REFERENCES "FxSchedule"(id) ON DELETE RESTRICT,
  "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('APPROVED','STALE')),
  "reviewToken" text NOT NULL CHECK ("reviewToken" ~ '^[a-f0-9]{64}$'),
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE FUNCTION check_fx_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'FxDecision' THEN
    IF EXISTS (SELECT FROM "FxSchedule" WHERE id = NEW."scheduleId" AND "createdByUserId" = NEW."actorId") THEN
      RAISE EXCEPTION 'Independent review required';
    END IF;
  ELSE
    IF NOT EXISTS (SELECT FROM "CurrencyConfiguration" c JOIN "CurrencyApproval" a ON a."configurationId" = c.id
       WHERE c.id = NEW."rateSetId" AND c.kind='SET' AND c."firmId" = NEW."firmId")
       OR NOT EXISTS (SELECT FROM "CurrencyConfiguration" c JOIN "CurrencyApproval" a ON a."configurationId" = c.id
       WHERE c.id = NEW."policyId" AND c.kind='POLICY' AND c."firmId" = NEW."firmId" AND c."functionalCurrency" = NEW."functionalCurrency")
       OR NOT EXISTS (SELECT FROM "ClientReportingPeriod" WHERE id = NEW."periodId" AND "endDate" = NEW."asOfDate") THEN
      RAISE EXCEPTION 'Invalid remeasurement context';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fx_scope BEFORE INSERT ON "FxSchedule" FOR EACH ROW EXECUTE FUNCTION check_fx_schedule();
CREATE TRIGGER fx_reviewer BEFORE INSERT ON "FxDecision" FOR EACH ROW EXECUTE FUNCTION check_fx_schedule();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "FxSchedule" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "FxDecision" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
