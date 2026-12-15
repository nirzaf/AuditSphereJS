BEGIN;
-- CreateTable
CREATE TABLE "ClientLedgerBatch" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "periodId" UUID NOT NULL,
    "chartId" UUID NOT NULL,
    "entity" VARCHAR(200) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "rawFileSha256" CHAR(64) NOT NULL,
    "normalizedDatasetDigest" CHAR(64) NOT NULL,
    "profileVersion" VARCHAR(100) NOT NULL,
    "parserVersion" VARCHAR(100) NOT NULL,
    "reviewRevision" CHAR(64) NOT NULL,
    "importState" VARCHAR(20) NOT NULL DEFAULT 'STAGING',
    "journalCount" INTEGER NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "importedAt" TIMESTAMPTZ(6) NOT NULL,
    "importedByUserId" UUID NOT NULL,

    CONSTRAINT "ClientLedgerBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientLedgerJournal" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "stableJournalId" VARCHAR(200) NOT NULL,
    "documentNumber" VARCHAR(200) NOT NULL,
    "postingDate" DATE NOT NULL,
    "documentDate" DATE,
    "serviceDate" DATE,
    "sourceUser" VARCHAR(200) NOT NULL,
    "sourceSystem" VARCHAR(100) NOT NULL,
    "reversalReference" VARCHAR(200),
    "isManual" BOOLEAN NOT NULL,
    "isYearEnd" BOOLEAN NOT NULL,

    CONSTRAINT "ClientLedgerJournal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientLedgerLine" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "journalId" UUID NOT NULL,
    "stableLineId" VARCHAR(200) NOT NULL,
    "accountCode" VARCHAR(100) NOT NULL,
    "debit" DECIMAL(20,6) NOT NULL,
    "credit" DECIMAL(20,6) NOT NULL,
    "originalCurrency" CHAR(3) NOT NULL,
    "originalAmount" DECIMAL(20,6) NOT NULL,
    "functionalAmount" DECIMAL(20,6) NOT NULL,
    "partyIdentifier" VARCHAR(200) NOT NULL,
    "branch" VARCHAR(100) NOT NULL,
    "costCentre" VARCHAR(100) NOT NULL,
    "department" VARCHAR(100) NOT NULL,
    "project" VARCHAR(100) NOT NULL,
    "intercompanyCounterparty" VARCHAR(200) NOT NULL,

    CONSTRAINT "ClientLedgerLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClientLedgerBatch_firmId_engagementId_importedAt_id_idx" ON "ClientLedgerBatch"("firmId", "engagementId", "importedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "client_gl_raw" ON "ClientLedgerBatch"("firmId", "clientId", "engagementId", "rawFileSha256");

-- CreateIndex
CREATE UNIQUE INDEX "client_gl_normalized" ON "ClientLedgerBatch"("firmId", "clientId", "engagementId", "periodId", "normalizedDatasetDigest");

-- CreateIndex
CREATE UNIQUE INDEX "ClientLedgerJournal_batchId_id_key" ON "ClientLedgerJournal"("batchId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ClientLedgerJournal_batchId_stableJournalId_key" ON "ClientLedgerJournal"("batchId", "stableJournalId");

-- CreateIndex
CREATE INDEX "ClientLedgerLine_batchId_journalId_idx" ON "ClientLedgerLine"("batchId", "journalId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientLedgerLine_batchId_stableLineId_key" ON "ClientLedgerLine"("batchId", "stableLineId");

-- AddForeignKey
ALTER TABLE "ClientLedgerBatch" ADD CONSTRAINT "ClientLedgerBatch_importedByUserId_fkey" FOREIGN KEY ("importedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerBatch" ADD CONSTRAINT "ClientLedgerBatch_firmId_clientId_engagementId_fkey" FOREIGN KEY ("firmId", "clientId", "engagementId") REFERENCES "Engagement"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerBatch" ADD CONSTRAINT "ClientLedgerBatch_firmId_clientId_periodId_fkey" FOREIGN KEY ("firmId", "clientId", "periodId") REFERENCES "ClientReportingPeriod"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerBatch" ADD CONSTRAINT "ClientLedgerBatch_firmId_clientId_chartId_fkey" FOREIGN KEY ("firmId", "clientId", "chartId") REFERENCES "ClientLedgerChart"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerJournal" ADD CONSTRAINT "ClientLedgerJournal_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ClientLedgerBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerLine" ADD CONSTRAINT "ClientLedgerLine_batchId_journalId_fkey" FOREIGN KEY ("batchId", "journalId") REFERENCES "ClientLedgerJournal"("batchId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ClientLedgerBatch" ADD CONSTRAINT client_gl_shape CHECK (
  "importState" IN ('STAGING','SEALED') AND "journalCount" BETWEEN 1 AND 1000
  AND "rowCount" BETWEEN "journalCount" AND 5000 AND currency ~ '^[A-Z]{3}$' AND length(btrim(entity)) > 0
  AND "rawFileSha256" ~ '^[a-f0-9]{64}$' AND "normalizedDatasetDigest" ~ '^[a-f0-9]{64}$'
  AND "reviewRevision" ~ '^[a-f0-9]{64}$'
);
CREATE UNIQUE INDEX client_gl_journal_key ON "ClientLedgerJournal" ("batchId", upper(btrim("stableJournalId")));
CREATE UNIQUE INDEX client_gl_line_key ON "ClientLedgerLine" ("batchId", upper(btrim("stableLineId")));
ALTER TABLE "ClientLedgerJournal" ADD CONSTRAINT client_journal_identity CHECK (
  length(btrim("stableJournalId")) > 0 AND length(btrim("documentNumber")) > 0
  AND length(btrim("sourceUser")) > 0 AND length(btrim("sourceSystem")) > 0
);
ALTER TABLE "ClientLedgerLine" ADD CONSTRAINT client_gl_amounts CHECK (
  length(btrim("stableLineId")) > 0 AND "originalCurrency" ~ '^[A-Z]{3}$'
  AND debit >= 0 AND credit >= 0 AND (debit = 0 OR credit = 0) AND "functionalAmount" = debit - credit
  AND ("originalAmount" = 0 OR sign("originalAmount") = sign("functionalAmount"))
);

CREATE FUNCTION guard_client_ledger_batch() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."importState" <> 'STAGING' THEN RAISE EXCEPTION 'Client GL must start in staging' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD."importState" <> 'STAGING' OR NEW."importState" <> 'SEALED'
    OR (to_jsonb(NEW) - 'importState') IS DISTINCT FROM (to_jsonb(OLD) - 'importState') THEN
    RAISE EXCEPTION 'Invalid client GL transition' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM "ClientReportingPeriod" p
    JOIN "ClientLedgerChart" c ON c."firmId" = p."firmId" AND c."clientId" = p."clientId"
    WHERE p.id = NEW."periodId" AND c.id = NEW."chartId" AND p."firmId" = NEW."firmId" AND p."clientId" = NEW."clientId"
      AND p.status IN ('ACTIVE','DRAFT') AND p.currency = NEW.currency AND c.status = 'APPROVED'
      AND c."effectiveFrom" <= p."endDate" AND (c."effectiveTo" IS NULL OR c."effectiveTo" >= p."startDate")
      AND NOT EXISTS (SELECT 1 FROM "ClientLedgerJournal" j WHERE j."batchId" = NEW.id AND j."postingDate" NOT BETWEEN p."startDate" AND p."endDate")
  ) THEN RAISE EXCEPTION 'Invalid client GL period or chart' USING ERRCODE = '23514'; END IF;

  IF (SELECT count(*) FROM "ClientLedgerJournal" WHERE "batchId" = NEW.id) <> NEW."journalCount"
    OR (SELECT count(*) FROM "ClientLedgerLine" WHERE "batchId" = NEW.id) <> NEW."rowCount"
    OR EXISTS (
      SELECT 1 FROM "ClientLedgerJournal" j LEFT JOIN "ClientLedgerLine" l ON l."batchId" = j."batchId" AND l."journalId" = j.id
      WHERE j."batchId" = NEW.id GROUP BY j.id HAVING count(l.id) = 0 OR sum(l."functionalAmount") <> 0
    ) OR EXISTS (
      SELECT 1 FROM "ClientLedgerLine" l WHERE l."batchId" = NEW.id AND
        ((l."originalCurrency" = NEW.currency AND l."originalAmount" <> l."functionalAmount")
        OR NOT EXISTS (SELECT 1 FROM "ClientLedgerAccount" a WHERE a."chartId" = NEW."chartId"
          AND upper(btrim(a."accountCode")) = upper(l."accountCode") AND a."isPosting" AND a.status = 'ACTIVE'))
    ) OR EXISTS (
      SELECT 1 FROM "ClientLedgerLine" l
      CROSS JOIN LATERAL (VALUES ('BRANCH',l.branch), ('COST_CENTRE',l."costCentre"),
        ('DEPARTMENT',l.department), ('PROJECT',l.project), ('INTERCOMPANY_COUNTERPARTY',l."intercompanyCounterparty")) d(kind,code)
      WHERE l."batchId" = NEW.id AND d.code <> '' AND NOT EXISTS (
        SELECT 1 FROM "ClientLedgerDimension" v WHERE v."firmId" = NEW."firmId" AND v."clientId" = NEW."clientId"
          AND v."dimensionType" = d.kind AND upper(btrim(v.code)) = upper(d.code) AND v.status = 'ACTIVE'
      )
    ) OR EXISTS (
      SELECT 1 FROM "EngagementHold" WHERE "engagementId" = NEW."engagementId" AND "releasedAt" IS NULL
    ) THEN RAISE EXCEPTION 'Unbalanced, incomplete or invalid client ledger' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION require_client_ledger_staging() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM 1 FROM "ClientLedgerBatch" WHERE id = NEW."batchId" AND "importState" = 'STAGING' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Client ledger is sealed or unavailable' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER client_gl_transition BEFORE INSERT OR UPDATE ON "ClientLedgerBatch"
  FOR EACH ROW EXECUTE FUNCTION guard_client_ledger_batch();
CREATE TRIGGER client_gl_retain BEFORE DELETE OR TRUNCATE ON "ClientLedgerBatch"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER staging_clientledgerjournal BEFORE INSERT ON "ClientLedgerJournal"
  FOR EACH ROW EXECUTE FUNCTION require_client_ledger_staging();
CREATE TRIGGER retain_clientledgerjournal BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientLedgerJournal"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER staging_clientledgerline BEFORE INSERT ON "ClientLedgerLine"
  FOR EACH ROW EXECUTE FUNCTION require_client_ledger_staging();
CREATE TRIGGER retain_clientledgerline BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientLedgerLine"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();

COMMIT;
