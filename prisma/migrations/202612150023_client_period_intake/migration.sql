CREATE TABLE "ClientReportingPeriod" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "periodCode" varchar(50) NOT NULL CHECK (btrim("periodCode") <> ''),
  "startDate" date NOT NULL,
  "endDate" date NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  basis varchar(50) NOT NULL CHECK (btrim(basis) <> ''),
  status varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status = 'DRAFT'),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision = 1),
  "priorPeriodId" uuid,
  "createdByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" timestamptz(6) NOT NULL,
  UNIQUE ("firmId","clientId",id),
  UNIQUE ("firmId","clientId","periodCode",basis),
  CHECK ("startDate" <= "endDate" AND id <> "priorPeriodId"),
  FOREIGN KEY ("firmId","clientId") REFERENCES "Client"("firmId",id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY ("firmId","clientId","priorPeriodId") REFERENCES "ClientReportingPeriod"("firmId","clientId",id) ON DELETE RESTRICT
);
CREATE TRIGGER client_period_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientReportingPeriod"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "PeriodDataset" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "engagementId" uuid NOT NULL,
  "periodId" uuid NOT NULL,
  "operationId" uuid NOT NULL UNIQUE,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision = 1),
  "sourceFileSha256" char(64) NOT NULL CHECK ("sourceFileSha256" ~ '^[0-9a-f]{64}$'),
  "rawFileSha256Hex" char(64) NOT NULL,
  "normalizedDatasetDigest" char(64) NOT NULL CHECK ("normalizedDatasetDigest" ~ '^[0-9a-f]{64}$'),
  "digestVersion" varchar(40) NOT NULL CHECK ("digestVersion" = 'tb-csv-normalized.v3'),
  "sourceLayout" varchar(20) NOT NULL CHECK ("sourceLayout" IN ('SIGNED_NET','DEBIT_CREDIT')),
  "importProfileVersion" varchar(40) NOT NULL CHECK ("importProfileVersion" = CASE "sourceLayout"
    WHEN 'SIGNED_NET' THEN 'tb-signed-net.v1' ELSE 'tb-debit-credit.v1' END),
  "reviewRevision" char(64) NOT NULL CHECK ("reviewRevision" ~ '^[0-9a-f]{64}$'),
  "periodRevision" char(64) NOT NULL CHECK ("periodRevision" ~ '^[0-9a-f]{64}$'),
  "importState" varchar(10) NOT NULL DEFAULT 'LOADING' CHECK ("importState" IN ('LOADING','SEALED')),
  "canonicalCsv" text NOT NULL CHECK ("rawFileSha256Hex" = encode(sha256(convert_to("canonicalCsv",'UTF8')),'hex')),
  "formulaEvidence" jsonb NOT NULL CHECK (jsonb_typeof("formulaEvidence") = 'array'),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  "rowCount" integer NOT NULL CHECK ("rowCount" BETWEEN 1 AND 20000),
  "importedAt" timestamptz(6) NOT NULL,
  "importedByUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT period_dataset_operation_key UNIQUE ("firmId","clientId","engagementId","operationId"),
  CONSTRAINT period_dataset_source_key UNIQUE ("firmId","engagementId","rawFileSha256Hex"),
  CONSTRAINT period_dataset_content_key UNIQUE ("firmId","engagementId","digestVersion","normalizedDatasetDigest"),
  CONSTRAINT period_dataset_period_fk FOREIGN KEY ("firmId","clientId","periodId")
    REFERENCES "ClientReportingPeriod"("firmId","clientId",id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT period_dataset_operation_fk FOREIGN KEY ("firmId","clientId","engagementId","operationId")
    REFERENCES background_operations("firmId","clientId","engagementId",id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX period_dataset_engagement_idx ON "PeriodDataset"("firmId","clientId","engagementId","importedAt");

CREATE TABLE "PeriodDatasetRow" (
  id uuid PRIMARY KEY,
  "datasetId" uuid NOT NULL REFERENCES "PeriodDataset"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "sourceLine" integer NOT NULL CHECK ("sourceLine" >= 2),
  entity varchar(32) NOT NULL CHECK (btrim(entity) <> ''),
  "accountCode" varchar(32) NOT NULL CHECK (btrim("accountCode") <> ''),
  "accountName" text NOT NULL,
  amount decimal(19,6) NOT NULL,
  "sourceDebit" decimal(19,6),
  "sourceCredit" decimal(19,6),
  currency char(3) NOT NULL,
  "mappingCode" text,
  UNIQUE ("datasetId",entity,"accountCode"),
  UNIQUE ("datasetId","sourceLine"),
  CHECK (("sourceDebit" IS NULL AND "sourceCredit" IS NULL) OR
    ("sourceDebit" IS NOT NULL AND "sourceCredit" IS NOT NULL AND "sourceDebit" >= 0 AND "sourceCredit" >= 0
      AND amount = "sourceDebit" - "sourceCredit"))
);

-- Uncommitted LOADING parents accept rows only during their own transaction.
CREATE FUNCTION check_period_dataset_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "PeriodDataset" d WHERE d.id = NEW."datasetId" AND d."importState" = 'LOADING'
      AND d.currency = NEW.currency AND NEW."sourceLine" <= d."rowCount" + 1
      AND (d."sourceLayout" = 'DEBIT_CREDIT') = (NEW."sourceDebit" IS NOT NULL)) THEN
    RAISE EXCEPTION 'Source is sealed or incompatible with row' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER period_dataset_row_insert BEFORE INSERT ON "PeriodDatasetRow" FOR EACH ROW EXECUTE FUNCTION check_period_dataset_row();
CREATE TRIGGER period_dataset_row_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "PeriodDatasetRow"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER period_dataset_immutable BEFORE DELETE OR TRUNCATE ON "PeriodDataset"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION check_period_dataset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."importState" <> 'LOADING' OR NOT EXISTS (
      SELECT 1 FROM "ClientReportingPeriod" p WHERE p.id = NEW."periodId" AND p.currency = NEW.currency AND p.status <> 'CLOSED'
    ) OR NOT EXISTS (
      SELECT 1 FROM background_operations o WHERE o.id = NEW."operationId" AND o.type = 'ValidateTrialBalance.v1' AND o.state = 'QUEUED'
    ) THEN
      RAISE EXCEPTION 'Invalid period dataset context' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."importState" <> 'LOADING' OR NEW."importState" <> 'SEALED'
    OR (to_jsonb(NEW) - 'importState') IS DISTINCT FROM (to_jsonb(OLD) - 'importState')
    OR NOT (SELECT count(*) = NEW."rowCount" AND count(DISTINCT entity) = 1 AND sum(amount) = 0
            FROM "PeriodDatasetRow" WHERE "datasetId" = OLD.id) THEN
    RAISE EXCEPTION 'Dataset must seal exactly once with a complete balanced source' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER period_dataset_gate BEFORE INSERT OR UPDATE ON "PeriodDataset" FOR EACH ROW EXECUTE FUNCTION check_period_dataset();

CREATE FUNCTION require_sealed_period_dataset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "PeriodDataset" d WHERE d.id = NEW.id AND d."importState" = 'SEALED') THEN
    RAISE EXCEPTION 'Cannot commit an unfinished dataset' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER period_dataset_sealed AFTER INSERT ON "PeriodDataset"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_sealed_period_dataset();

-- Emit only a scoped validation audit event. The worker has no general audit insertion grant.
CREATE FUNCTION audit_period_validation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE source_id uuid;
BEGIN
  IF OLD.type <> 'ValidateTrialBalance.v1' AND NEW.type <> 'ValidateTrialBalance.v1' THEN RETURN NEW; END IF;
  SELECT d.id INTO source_id FROM public."PeriodDataset" d
    WHERE (d."operationId",d."firmId",d."clientId",d."engagementId") =
          (OLD.id,OLD."firmId",OLD."clientId",OLD."engagementId")
      AND d."importState" = 'SEALED' AND d.revision = 1;
  IF source_id IS NULL OR (NEW.id,NEW.type,NEW."firmId",NEW."clientId",NEW."engagementId")
       IS DISTINCT FROM (OLD.id,OLD.type,OLD."firmId",OLD."clientId",OLD."engagementId")
     OR OLD.state <> 'QUEUED' OR NEW.state NOT IN ('CANCELLED','COMPLETED') THEN
    RAISE EXCEPTION 'Invalid period validation transition' USING ERRCODE = '23514';
  END IF;
  IF NEW.state = 'COMPLETED' THEN
    IF (NEW.result->>'datasetId' = source_id::text AND NEW.result->>'revision' = '1'
      AND NEW.result->>'digest' ~ '^[0-9a-f]{64}$'
      AND NEW.result->>'validationStatus' IN ('Accepted','Rejected')) IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid period validation evidence' USING ERRCODE = '23514';
    END IF;
    INSERT INTO public."AuditEvent" (id,"engagementId","actorKind",action,"correlationId","resourceType","resourceId","resourceVersion",payload)
      VALUES (gen_random_uuid(), NEW."engagementId",'SERVICE','PERIOD_DATASET_VALIDATED',NEW.id::text,'PeriodDataset',source_id::text,1,
        jsonb_build_object('digest',NEW.result->>'digest','validationStatus',NEW.result->>'validationStatus'));
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION audit_period_validation() FROM PUBLIC;
CREATE TRIGGER audit_period_validation AFTER UPDATE ON background_operations
  FOR EACH ROW WHEN (OLD.type = 'ValidateTrialBalance.v1' OR NEW.type = 'ValidateTrialBalance.v1')
  EXECUTE FUNCTION audit_period_validation();
