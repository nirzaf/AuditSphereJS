BEGIN;
-- CreateTable
CREATE TABLE "StatementLayout" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "frameworkPolicy" VARCHAR(100) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "status" VARCHAR(12) NOT NULL,
    "layoutHash" CHAR(64) NOT NULL,
    "lines" JSONB NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "authorId" UUID NOT NULL,
    "publisherId" UUID,
    "supersedesLayoutId" UUID,
    "publishReason" VARCHAR(2000),
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "publishedAt" TIMESTAMPTZ(6),

    CONSTRAINT "StatementLayout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatementLayoutReceipt" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorEpoch" VARCHAR(19) NOT NULL,
    "requestId" UUID NOT NULL,
    "action" VARCHAR(10) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "layoutVersionId" UUID NOT NULL,
    "expectedLayoutHash" CHAR(64),
    "resultLayoutHash" CHAR(64) NOT NULL,
    "resultStatus" VARCHAR(12) NOT NULL,
    "resultVersionNumber" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "inputJson" TEXT NOT NULL,
    "resultJson" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "StatementLayoutReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StatementLayout_firmId_clientId_id_key" ON "StatementLayout"("firmId", "clientId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "statement_layout_identity" ON "StatementLayout"("firmId", "clientId", "frameworkPolicy", "name", "versionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "statement_layout_request" ON "StatementLayoutReceipt"("firmId", "clientId", "actorId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "StatementLayoutReceipt_layoutVersionId_revision_key" ON "StatementLayoutReceipt"("layoutVersionId", "revision");

-- AddForeignKey
ALTER TABLE "StatementLayout" ADD CONSTRAINT "StatementLayout_firmId_clientId_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "StatementLayout" ADD CONSTRAINT "StatementLayout_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementLayout" ADD CONSTRAINT "StatementLayout_publisherId_fkey" FOREIGN KEY ("publisherId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementLayout" ADD CONSTRAINT "StatementLayout_firmId_clientId_supersedesLayoutId_fkey" FOREIGN KEY ("firmId", "clientId", "supersedesLayoutId") REFERENCES "StatementLayout"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "StatementLayoutReceipt" ADD CONSTRAINT "StatementLayoutReceipt_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatementLayoutReceipt" ADD CONSTRAINT "StatementLayoutReceipt_firmId_clientId_layoutVersionId_fkey" FOREIGN KEY ("firmId", "clientId", "layoutVersionId") REFERENCES "StatementLayout"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "StatementLayout" ADD CONSTRAINT layout_definition CHECK (
  "versionNumber" > 0 AND revision > 0 AND "lineCount" BETWEEN 1 AND 500
  AND jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) = "lineCount"
  AND "layoutHash" ~ '^[0-9a-f]{64}$'
  AND ("versionNumber" = 1) = ("supersedesLayoutId" IS NULL)
  AND ((status IN ('DRAFT','VALIDATED') AND "publisherId" IS NULL AND "publishedAt" IS NULL AND "publishReason" IS NULL)
    OR (status = 'PUBLISHED' AND "publisherId" IS NOT NULL AND "authorId" <> "publisherId"
      AND "publishedAt" IS NOT NULL AND "publishReason" IS NOT NULL AND btrim("publishReason") <> '')));
ALTER TABLE "StatementLayoutReceipt" ADD CONSTRAINT layout_result CHECK (
  action IN ('SAVE','PUBLISH') AND length("inputJson") <= 120000 AND length("resultJson") <= 1000000
  AND "requestHash" ~ '^[0-9a-f]{64}$' AND "resultLayoutHash" ~ '^[0-9a-f]{64}$');

CREATE FUNCTION guard_statement_layout() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.revision <> 1 OR NEW.status = 'PUBLISHED' OR (NEW."versionNumber" > 1 AND NOT EXISTS (
      SELECT FROM "StatementLayout" prior WHERE prior.id = NEW."supersedesLayoutId" AND prior.status = 'PUBLISHED'
        AND prior."frameworkPolicy" = NEW."frameworkPolicy" AND prior.name = NEW.name
        AND prior."versionNumber" = NEW."versionNumber" - 1)) THEN
      RAISE EXCEPTION 'Invalid statement layout predecessor or initial state';
    END IF;
  ELSIF OLD.status = 'PUBLISHED' OR NEW.revision <> OLD.revision + 1
    OR (OLD.id, OLD."firmId", OLD."clientId", OLD."frameworkPolicy", OLD.name, OLD."authorId", OLD."createdAt",
      OLD."versionNumber", OLD."supersedesLayoutId") IS DISTINCT FROM
      (NEW.id, NEW."firmId", NEW."clientId", NEW."frameworkPolicy", NEW.name, NEW."authorId", NEW."createdAt",
      NEW."versionNumber", NEW."supersedesLayoutId")
    OR (NEW.status = 'PUBLISHED' AND (OLD.status <> 'VALIDATED' OR NEW.lines <> OLD.lines OR NEW."layoutHash" <> OLD."layoutHash")) THEN
    RAISE EXCEPTION 'Invalid statement layout revision or publication';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_layout BEFORE INSERT OR UPDATE ON "StatementLayout"
  FOR EACH ROW EXECUTE FUNCTION guard_statement_layout();

CREATE FUNCTION require_layout_receipt() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM "StatementLayoutReceipt" r WHERE r."layoutVersionId" = NEW.id AND r.revision = NEW.revision
    AND r."resultLayoutHash" = NEW."layoutHash" AND r."resultStatus" = NEW.status AND r."resultVersionNumber" = NEW."versionNumber"
    AND r."expectedLayoutHash" IS NOT DISTINCT FROM OLD."layoutHash"
    AND (CASE WHEN NEW.status = 'PUBLISHED' THEN r.action = 'PUBLISH' AND r."actorId" = NEW."publisherId"
      ELSE r.action = 'SAVE' AND r."actorId" = NEW."authorId" END)) THEN
    RAISE EXCEPTION 'Missing statement layout command receipt';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER layout_receipt AFTER INSERT OR UPDATE ON "StatementLayout"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_layout_receipt();
CREATE TRIGGER retain_layout BEFORE DELETE OR TRUNCATE ON "StatementLayout"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_layout_receipt BEFORE UPDATE OR DELETE OR TRUNCATE ON "StatementLayoutReceipt"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
