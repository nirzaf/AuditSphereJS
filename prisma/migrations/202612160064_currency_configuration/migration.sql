BEGIN;
ALTER TABLE "RoleGrant" DROP CONSTRAINT role_grant_capability_check;
ALTER TABLE "RoleGrant" ADD CONSTRAINT role_grant_capability_check CHECK ("capability" IN (
  'ENGAGEMENT_READ','FIELDWORK_WRITE','FIELDWORK_FINALIZE','TB_PUBLISH','MAPPING_APPROVE',
  'TAXONOMY_MANAGE','MATERIALITY_MANAGE','MATERIALITY_APPROVE','RISK_MANAGE','RISK_PARTNER_CLEAR',
  'REVIEW_RAISE','REVIEW_RESOLVE','ADJUSTMENT_MANAGE','ADJUSTMENT_POST','LIFECYCLE_COMMAND',
  'COMMERCIAL_MANAGE','PRACTICE_READ','PRACTICE_MANAGE','PRACTICE_POST','PRACTICE_REOPEN_PERIOD',
  'TEAM_ASSIGNMENT_MANAGE','EXTERNAL_COMMUNICATION_READ','EXTERNAL_COMMUNICATION_SEND','EXTERNAL_COMMUNICATION_RECONCILE',
  'DOCUMENT_TEMPLATE_MANAGE','CURRENCY_CONFIGURE'
));

CREATE TABLE "CurrencyConfiguration" (
  id UUID PRIMARY KEY,
  "firmId" UUID NOT NULL REFERENCES "Firm"(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('SET','POLICY')),
  code VARCHAR(100) NOT NULL CHECK (length(btrim(code)) > 0),
  "createdByUserId" UUID NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  version INTEGER, source VARCHAR(2000), "effectiveFrom" DATE, "effectiveTo" DATE,
  "functionalCurrency" TEXT, "presentationCurrency" TEXT,
  UNIQUE ("firmId", kind, code),
  CHECK (CASE WHEN kind = 'SET' THEN
    version IS NOT NULL AND version > 0 AND source IS NOT NULL AND length(btrim(source)) > 0
    AND ("effectiveFrom" IS NULL OR "effectiveTo" IS NULL OR "effectiveFrom" <= "effectiveTo")
    AND "functionalCurrency" IS NULL AND "presentationCurrency" IS NULL
  ELSE version IS NULL AND source IS NULL AND "effectiveFrom" IS NULL AND "effectiveTo" IS NULL
    AND "functionalCurrency" IS NOT NULL AND "functionalCurrency" ~ '^[A-Z]{3}$'
    AND "presentationCurrency" IS NOT NULL AND "presentationCurrency" ~ '^[A-Z]{3}$' END)
);
CREATE TABLE "CurrencyObservation" (
  id UUID PRIMARY KEY,
  "configurationId" UUID NOT NULL REFERENCES "CurrencyConfiguration"(id) ON DELETE RESTRICT,
  "fromCurrency" TEXT NOT NULL CHECK ("fromCurrency" ~ '^[A-Z]{3}$'),
  "toCurrency" TEXT NOT NULL CHECK ("toCurrency" ~ '^[A-Z]{3}$' AND "toCurrency" <> "fromCurrency"),
  "rateDate" DATE NOT NULL,
  "rateType" TEXT NOT NULL CHECK ("rateType" IN ('CLOSING','AVERAGE','HISTORICAL')),
  rate DECIMAL(18,6) NOT NULL CHECK (rate > 0 AND rate <> 'NaN'::numeric),
  "createdByUserId" UUID NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT currency_observation_unique UNIQUE ("configurationId","rateDate","fromCurrency","toCurrency","rateType")
);
CREATE TABLE "CurrencyApproval" (
  "configurationId" UUID PRIMARY KEY REFERENCES "CurrencyConfiguration"(id) ON DELETE RESTRICT,
  "approvedByUserId" UUID NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revision TEXT NOT NULL CHECK (revision ~ '^[a-f0-9]{64}$')
);

-- Serialize observation and approval inserts without granting UPDATE on financial evidence.
CREATE FUNCTION validate_currency_input() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  config "CurrencyConfiguration"%ROWTYPE;
  first_date date;
  last_date date;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW."configurationId"::text, 6414));
  SELECT * INTO STRICT config FROM "CurrencyConfiguration" WHERE id = NEW."configurationId";
  IF TG_TABLE_NAME = 'CurrencyObservation' THEN
    SELECT min("rateDate"), max("rateDate") INTO first_date, last_date FROM "CurrencyObservation" WHERE "configurationId" = config.id;
    IF config.kind <> 'SET' OR EXISTS (SELECT FROM "CurrencyApproval" WHERE "configurationId" = config.id)
      OR NEW."rateDate" < COALESCE(config."effectiveFrom", first_date)
      OR NEW."rateDate" > COALESCE(config."effectiveTo", last_date)
    THEN RAISE EXCEPTION 'Rate requires an open draft and effective date'; END IF;
  ELSE
    IF config."createdByUserId" = NEW."approvedByUserId" OR
       EXISTS (SELECT FROM "CurrencyObservation" WHERE "configurationId" = config.id AND "createdByUserId" = NEW."approvedByUserId")
      THEN RAISE EXCEPTION 'Independent currency approval required'; END IF;
    IF config.kind = 'SET' AND NOT EXISTS (SELECT FROM "CurrencyObservation" WHERE "configurationId" = config.id)
      THEN RAISE EXCEPTION 'Cannot approve empty rate set'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER currency_rate_guard BEFORE INSERT ON "CurrencyObservation" FOR EACH ROW EXECUTE FUNCTION validate_currency_input();
CREATE TRIGGER currency_approval_guard BEFORE INSERT ON "CurrencyApproval" FOR EACH ROW EXECUTE FUNCTION validate_currency_input();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "CurrencyConfiguration" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "CurrencyObservation" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "CurrencyApproval" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
