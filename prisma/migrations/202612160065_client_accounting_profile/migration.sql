BEGIN;
CREATE TABLE "AccountingProfileRevision" (
  "firmId" uuid NOT NULL, "clientId" uuid NOT NULL, "profileId" uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  jurisdiction varchar(100) NOT NULL CHECK (btrim(jurisdiction) <> ''),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  "fiscalMonth" integer NOT NULL CHECK ("fiscalMonth" BETWEEN 1 AND 12),
  "fiscalDay" integer NOT NULL CHECK ("fiscalDay" BETWEEN 1 AND
    CASE WHEN "fiscalMonth" = 2 THEN 28 WHEN "fiscalMonth" IN (4,6,9,11) THEN 30 ELSE 31 END),
  "sourceSystem" varchar(100) NOT NULL CHECK (btrim("sourceSystem") <> ''),
  "sourceIdentifier" varchar(200) NOT NULL,
  "sourceMode" text NOT NULL CHECK ("sourceMode" = 'EXTERNAL_SOURCE'),
  reason varchar(2000), "actorId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("firmId","clientId",revision), UNIQUE ("profileId",revision),
  FOREIGN KEY ("firmId","clientId") REFERENCES "Client"("firmId",id) ON DELETE RESTRICT
);
CREATE FUNCTION check_accounting_profile_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prior "AccountingProfileRevision"%ROWTYPE;
BEGIN
  PERFORM 1 FROM "Client" WHERE id = NEW."clientId" AND "firmId" = NEW."firmId" FOR UPDATE;
  SELECT * INTO prior FROM "AccountingProfileRevision"
    WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId" ORDER BY revision DESC LIMIT 1;
  IF NEW.revision <> coalesce(prior.revision,0)+1 OR NEW."profileId" <> prior."profileId" THEN
    RAISE EXCEPTION 'Invalid accounting profile predecessor';
  END IF;
  IF prior.revision IS NOT NULL THEN
    IF (NEW.jurisdiction,NEW.currency,NEW."fiscalMonth",NEW."fiscalDay") IS DISTINCT FROM
       (prior.jurisdiction,prior.currency,prior."fiscalMonth",prior."fiscalDay") AND coalesce(btrim(NEW.reason),'') = '' THEN
      RAISE EXCEPTION 'Accounting basis change requires a reason';
    END IF;
    IF (NEW.jurisdiction,NEW.currency,NEW."fiscalMonth",NEW."fiscalDay",NEW."sourceSystem",NEW."sourceIdentifier",NEW."sourceMode") IS DISTINCT FROM
       (prior.jurisdiction,prior.currency,prior."fiscalMonth",prior."fiscalDay",prior."sourceSystem",prior."sourceIdentifier",prior."sourceMode")
       AND EXISTS (SELECT FROM "ClientReportingPeriod" WHERE "firmId" = NEW."firmId" AND "clientId" = NEW."clientId") THEN
      RAISE EXCEPTION 'Accounting book requires reviewed cutover';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_revision BEFORE INSERT ON "AccountingProfileRevision" FOR EACH ROW EXECUTE FUNCTION check_accounting_profile_revision();
CREATE TRIGGER retain_history BEFORE UPDATE OR DELETE OR TRUNCATE ON "AccountingProfileRevision" FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
