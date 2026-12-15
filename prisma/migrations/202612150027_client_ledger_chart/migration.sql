BEGIN;
-- CreateTable
CREATE TABLE "ClientLedgerChart" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "sourceScope" VARCHAR(200) NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,
    "publishedByUserId" UUID,
    "publishedAt" TIMESTAMPTZ(6),
    "publicationDigest" CHAR(64),

    CONSTRAINT "ClientLedgerChart_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientLedgerAccount" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "chartId" UUID NOT NULL,
    "stableIdentity" VARCHAR(200) NOT NULL,
    "accountCode" VARCHAR(100) NOT NULL,
    "accountName" VARCHAR(200) NOT NULL,
    "accountType" VARCHAR(50) NOT NULL,
    "normalBalance" VARCHAR(6) NOT NULL,
    "isPosting" BOOLEAN NOT NULL,
    "parentAccountId" UUID,
    "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ClientLedgerAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientLedgerAlias" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "chartId" UUID NOT NULL,
    "clientAccountId" UUID NOT NULL,
    "sourceSystem" VARCHAR(100) NOT NULL,
    "aliasCode" VARCHAR(100) NOT NULL,
    "aliasName" VARCHAR(200) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ClientLedgerAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientLedgerDimension" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "dimensionType" VARCHAR(32) NOT NULL,
    "code" VARCHAR(100) NOT NULL,
    "name" VARCHAR(300) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ClientLedgerDimension_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientLedgerChart_firmId_clientId_id_key" ON "ClientLedgerChart"("firmId", "clientId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ClientLedgerChart_firmId_clientId_version_key" ON "ClientLedgerChart"("firmId", "clientId", "version");

-- CreateIndex
CREATE INDEX "ClientLedgerAccount_chartId_parentAccountId_idx" ON "ClientLedgerAccount"("chartId", "parentAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientLedgerAccount_firmId_clientId_chartId_id_key" ON "ClientLedgerAccount"("firmId", "clientId", "chartId", "id");

-- CreateIndex
CREATE INDEX "ClientLedgerAlias_firmId_clientId_chartId_clientAccountId_idx" ON "ClientLedgerAlias"("firmId", "clientId", "chartId", "clientAccountId");

-- AddForeignKey
ALTER TABLE "ClientLedgerChart" ADD CONSTRAINT "ClientLedgerChart_firmId_clientId_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerChart" ADD CONSTRAINT "ClientLedgerChart_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerChart" ADD CONSTRAINT "ClientLedgerChart_publishedByUserId_fkey" FOREIGN KEY ("publishedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerAccount" ADD CONSTRAINT "ClientLedgerAccount_firmId_clientId_chartId_fkey" FOREIGN KEY ("firmId", "clientId", "chartId") REFERENCES "ClientLedgerChart"("firmId", "clientId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerAccount" ADD CONSTRAINT "ClientLedgerAccount_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerAccount" ADD CONSTRAINT "ClientLedgerAccount_firmId_clientId_chartId_parentAccountI_fkey" FOREIGN KEY ("firmId", "clientId", "chartId", "parentAccountId") REFERENCES "ClientLedgerAccount"("firmId", "clientId", "chartId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ClientLedgerAlias" ADD CONSTRAINT "ClientLedgerAlias_account_fkey" FOREIGN KEY ("firmId", "clientId", "chartId", "clientAccountId") REFERENCES "ClientLedgerAccount"("firmId", "clientId", "chartId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerAlias" ADD CONSTRAINT "ClientLedgerAlias_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerDimension" ADD CONSTRAINT "ClientLedgerDimension_firmId_clientId_fkey" FOREIGN KEY ("firmId", "clientId") REFERENCES "Client"("firmId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerDimension" ADD CONSTRAINT "ClientLedgerDimension_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The chart, account, alias and dimension rows retain the author and creation time.
-- Only an independent publication of the complete draft can update an existing row.
CREATE UNIQUE INDEX client_chart_account_code ON "ClientLedgerAccount" ("chartId",upper(btrim("accountCode")));
CREATE UNIQUE INDEX client_chart_identity ON "ClientLedgerAccount" ("chartId",upper(btrim("stableIdentity")));
CREATE UNIQUE INDEX client_chart_alias ON "ClientLedgerAlias" ("chartId",upper(btrim("sourceSystem")),upper(btrim("aliasCode")));
CREATE UNIQUE INDEX client_dimension_code ON "ClientLedgerDimension" ("firmId","clientId","dimensionType",upper(btrim(code)));

ALTER TABLE "ClientLedgerChart" ADD CONSTRAINT client_chart_header CHECK (
  version > 0 AND length(btrim("sourceScope")) > 0 AND ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
  AND ((status = 'DRAFT' AND "publishedAt" IS NULL AND "publishedByUserId" IS NULL AND "publicationDigest" IS NULL)
    OR (status = 'APPROVED' AND "publishedAt" IS NOT NULL AND "publishedByUserId" IS NOT NULL
        AND "createdByUserId" <> "publishedByUserId" AND "publicationDigest" IS NOT NULL AND "publicationDigest" ~ '^[a-f0-9]{64}$'))
);
ALTER TABLE "ClientLedgerAccount" ADD CONSTRAINT client_chart_account_check CHECK (
  "normalBalance" IN ('DEBIT','CREDIT') AND "parentAccountId" IS DISTINCT FROM id
  AND length(btrim("stableIdentity")) > 0 AND length(btrim("accountCode")) > 0
  AND length(btrim("accountName")) > 0 AND length(btrim("accountType")) > 0
);
ALTER TABLE "ClientLedgerAlias" ADD CONSTRAINT client_alias_check CHECK (
  length(btrim("aliasCode")) > 0 AND length(btrim("sourceSystem")) > 0
);
ALTER TABLE "ClientLedgerDimension" ADD CONSTRAINT client_dimension_check CHECK (
  "dimensionType" IN ('BRANCH','COST_CENTRE','DEPARTMENT','PROJECT','INTERCOMPANY_COUNTERPARTY')
  AND length(btrim(code)) > 0 AND length(btrim(name)) > 0 AND revision > 0
);

CREATE FUNCTION protect_client_chart() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN RAISE EXCEPTION 'A client chart starts in draft' USING ERRCODE = '23514'; END IF;
  ELSIF OLD.status <> 'DRAFT' OR NEW.status <> 'APPROVED'
    OR (to_jsonb(OLD) - ARRAY['status','publishedAt','publishedByUserId','publicationDigest'])
      IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['status','publishedAt','publishedByUserId','publicationDigest'])
    OR NOT EXISTS (SELECT 1 FROM "ClientLedgerAccount" WHERE "chartId" = NEW.id)
    OR EXISTS (SELECT 1 FROM "ClientLedgerAccount" WHERE "chartId" = NEW.id AND "createdByUserId" = NEW."publishedByUserId")
    OR EXISTS (SELECT 1 FROM "ClientLedgerAlias" WHERE "chartId" = NEW.id AND "createdByUserId" = NEW."publishedByUserId") THEN
    RAISE EXCEPTION 'Invalid client chart publication' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION require_client_chart_draft() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM 1 FROM "ClientLedgerChart" WHERE id = NEW."chartId" AND "firmId" = NEW."firmId"
     AND "clientId" = NEW."clientId" AND status = 'DRAFT' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Client chart is unavailable or published' USING ERRCODE = '23514'; END IF;
  IF TG_TABLE_NAME = 'ClientLedgerAccount' THEN
    -- A parent must already exist. Insert batches in parent-first order, preventing cycles at the storage boundary.
    IF NEW."parentAccountId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM "ClientLedgerAccount" p WHERE p.id = NEW."parentAccountId" AND p."chartId" = NEW."chartId" AND NOT p."isPosting"
    ) THEN RAISE EXCEPTION 'A chart parent must be an existing nonposting account' USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER client_chart_publication BEFORE INSERT OR UPDATE ON "ClientLedgerChart"
  FOR EACH ROW EXECUTE FUNCTION protect_client_chart();
CREATE TRIGGER client_chart_retained BEFORE DELETE OR TRUNCATE ON "ClientLedgerChart"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER client_account_draft BEFORE INSERT ON "ClientLedgerAccount"
  FOR EACH ROW EXECUTE FUNCTION require_client_chart_draft();
CREATE TRIGGER client_alias_draft BEFORE INSERT ON "ClientLedgerAlias"
  FOR EACH ROW EXECUTE FUNCTION require_client_chart_draft();
CREATE TRIGGER retain_clientledgeraccount BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientLedgerAccount"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_clientledgeralias BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientLedgerAlias"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_clientledgerdimension BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientLedgerDimension"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
