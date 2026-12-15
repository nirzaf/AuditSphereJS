BEGIN;
-- AlterTable
ALTER TABLE "ClientLedgerBatch" ADD COLUMN     "bookId" UUID;

-- CreateTable
CREATE TABLE "ClientReportingBook" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "basis" VARCHAR(50) NOT NULL,
    "inclusionRule" VARCHAR(100) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "revision" BIGINT NOT NULL DEFAULT 1,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ClientReportingBook_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "client_reporting_book_code" ON "ClientReportingBook"("firmId", "clientId", "periodId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "client_reporting_book_scope" ON "ClientReportingBook"("firmId", "clientId", "periodId", "id");

-- AddForeignKey
ALTER TABLE "ClientLedgerBatch" ADD CONSTRAINT "client_gl_book_fk" FOREIGN KEY ("firmId", "clientId", "periodId", "bookId") REFERENCES "ClientReportingBook"("firmId", "clientId", "periodId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientReportingBook" ADD CONSTRAINT "ClientReportingBook_firmId_clientId_periodId_fkey" FOREIGN KEY ("firmId", "clientId", "periodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientReportingBook" ADD CONSTRAINT "ClientReportingBook_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ClientReportingBook" ADD CONSTRAINT client_book_shape CHECK (
  currency ~ '^[A-Z]{3}$' AND length(btrim(code)) > 0 AND length(btrim(basis)) > 0
  AND length(btrim("inclusionRule")) > 0 AND revision >= 1 AND status IN ('DRAFT','ACTIVE','CLOSED')
);
CREATE FUNCTION check_client_book() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "ClientReportingPeriod" WHERE id = NEW."periodId" AND "clientId" = NEW."clientId"
      AND "firmId" = NEW."firmId" AND status IN ('DRAFT','ACTIVE')
  ) THEN RAISE EXCEPTION 'Invalid or closed reporting period' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validate_client_book BEFORE INSERT ON "ClientReportingBook"
  FOR EACH ROW EXECUTE FUNCTION check_client_book();
CREATE TRIGGER retain_client_book BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientReportingBook"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

CREATE FUNCTION check_gl_book() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."bookId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "ClientReportingBook" WHERE id = NEW."bookId" AND "periodId" = NEW."periodId"
      AND "clientId" = NEW."clientId" AND "firmId" = NEW."firmId" AND status IN ('DRAFT','ACTIVE')
      AND currency = NEW.currency
  ) THEN RAISE EXCEPTION 'Invalid or closed reporting book' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validate_gl_book BEFORE INSERT OR UPDATE ON "ClientLedgerBatch"
  FOR EACH ROW EXECUTE FUNCTION check_gl_book();
COMMIT;
