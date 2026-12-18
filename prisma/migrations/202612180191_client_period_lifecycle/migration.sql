BEGIN;

DO $$
DECLARE c text;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = '"ClientReportingPeriod"'::regclass AND contype = 'c'
      AND (pg_get_constraintdef(oid) LIKE '%status%' OR pg_get_constraintdef(oid) LIKE '%revision%')
  LOOP
    EXECUTE format('ALTER TABLE "ClientReportingPeriod" DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

ALTER TABLE "ClientReportingPeriod"
  ADD CONSTRAINT "ClientReportingPeriod_status_check" CHECK (status IN ('DRAFT', 'ACTIVE', 'CLOSED')),
  ADD CONSTRAINT "ClientReportingPeriod_revision_check" CHECK (revision >= 1);

DROP TRIGGER IF EXISTS client_period_immutable ON "ClientReportingPeriod";

CREATE FUNCTION enforce_client_period_lifecycle() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ClientReportingPeriod rows cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF (NEW.id, NEW."firmId", NEW."clientId", NEW."periodCode", NEW."startDate", NEW."endDate", NEW.currency, NEW.basis, NEW."priorPeriodId", NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD.id, OLD."firmId", OLD."clientId", OLD."periodCode", OLD."startDate", OLD."endDate", OLD.currency, OLD.basis, OLD."priorPeriodId", OLD."createdByUserId", OLD."createdAt") THEN
    RAISE EXCEPTION 'ClientReportingPeriod identity and basis columns are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'ClientReportingPeriod revision must increment by exactly 1' USING ERRCODE = '23514';
  END IF;
  IF NOT (
    (OLD.status = 'DRAFT' AND NEW.status = 'ACTIVE') OR
    (OLD.status = 'ACTIVE' AND NEW.status = 'CLOSED') OR
    (OLD.status = 'CLOSED' AND NEW.status = 'ACTIVE')
  ) THEN
    RAISE EXCEPTION 'Invalid ClientReportingPeriod lifecycle transition: % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER enforce_client_period_lifecycle BEFORE UPDATE OR DELETE ON "ClientReportingPeriod"
  FOR EACH ROW EXECUTE FUNCTION enforce_client_period_lifecycle();

CREATE TRIGGER retain_client_period_truncate BEFORE TRUNCATE ON "ClientReportingPeriod"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE TABLE "ClientReportingPeriodEvent" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "periodId" uuid NOT NULL,
  action varchar(16) NOT NULL CHECK (action IN ('ACTIVATE', 'CLOSE', 'REOPEN')),
  "fromStatus" varchar(20) NOT NULL CHECK ("fromStatus" IN ('DRAFT', 'ACTIVE', 'CLOSED')),
  "toStatus" varchar(20) NOT NULL CHECK ("toStatus" IN ('DRAFT', 'ACTIVE', 'CLOSED')),
  "fromRevision" bigint NOT NULL CHECK ("fromRevision" >= 1),
  "toRevision" bigint NOT NULL CHECK ("toRevision" = "fromRevision" + 1),
  "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  reason varchar(2000) NOT NULL CHECK (length(btrim(reason)) > 0),
  "evidenceDigest" char(64) CHECK ("evidenceDigest" IS NULL OR "evidenceDigest" ~ '^[a-f0-9]{64}$'),
  "requestKey" uuid NOT NULL CHECK ("requestKey" <> '00000000-0000-0000-0000-000000000000'),
  "occurredAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("periodId", "toRevision"),
  UNIQUE ("periodId", "requestKey"),
  FOREIGN KEY ("firmId", "clientId", "periodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", id) ON DELETE RESTRICT
);

CREATE TABLE "ClientPeriodRollforwardReceipt" (
  id uuid PRIMARY KEY,
  "firmId" uuid NOT NULL,
  "clientId" uuid NOT NULL,
  "priorPeriodId" uuid NOT NULL,
  "successorPeriodId" uuid NOT NULL UNIQUE,
  "priorRevision" bigint NOT NULL CHECK ("priorRevision" >= 1),
  "sourceHash" char(64) NOT NULL CHECK ("sourceHash" ~ '^[a-f0-9]{64}$'),
  "priorClosing" numeric(20, 6) NOT NULL,
  "currentOpening" numeric(20, 6) NOT NULL CHECK ("priorClosing" = "currentOpening"),
  evidence varchar(2000) NOT NULL CHECK (length(btrim(evidence)) > 0),
  "sourcePackageId" uuid,
  "actorUserId" uuid NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("firmId", "clientId", "priorPeriodId", "successorPeriodId"),
  UNIQUE ("firmId", "clientId", "successorPeriodId"),
  FOREIGN KEY ("firmId", "clientId", "priorPeriodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", id) ON DELETE RESTRICT,
  FOREIGN KEY ("firmId", "clientId", "successorPeriodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", id) ON DELETE RESTRICT
);

CREATE TRIGGER retain_client_period_event BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientReportingPeriodEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE TRIGGER retain_client_period_rollforward_receipt BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientPeriodRollforwardReceipt"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

COMMIT;
