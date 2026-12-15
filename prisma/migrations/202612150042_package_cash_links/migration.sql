BEGIN;
-- CreateTable
CREATE TABLE "PackageCashLineage" (
    "packageId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "sourceHash" CHAR(64) NOT NULL,
    "linkDigest" CHAR(64) NOT NULL,
    "movements" JSONB NOT NULL,
    "resolved" INTEGER NOT NULL,
    "unexplained" INTEGER NOT NULL,
    "sourceLinks" INTEGER NOT NULL,

    CONSTRAINT "PackageCashLineage_pkey" PRIMARY KEY ("packageId")
);

-- CreateTable
CREATE TABLE "PackageCashReview" (
    "id" UUID NOT NULL,
    "packageId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "requestId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "linkDigest" CHAR(64) NOT NULL,
    "previousId" UUID,
    "decision" VARCHAR(10) NOT NULL,
    "reason" VARCHAR(2000) NOT NULL,
    "actorId" UUID NOT NULL,
    "reviewedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PackageCashReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PackageCashReview_packageId_sequence_key" ON "PackageCashReview"("packageId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "PackageCashReview_actorId_requestId_key" ON "PackageCashReview"("actorId", "requestId");

-- AddForeignKey
ALTER TABLE "PackageCashLineage" ADD CONSTRAINT "PackageCashLineage_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "FinancialPackage"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "PackageCashLineage" ADD CONSTRAINT "PackageCashLineage_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ClientLedgerBatch"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "PackageCashReview" ADD CONSTRAINT "PackageCashReview_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageCashReview" ADD CONSTRAINT "PackageCashReview_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "PackageCashLineage"("packageId") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "PackageCashLineage" ADD CONSTRAINT package_lineage_shape CHECK (
  "linkDigest" ~ '^[a-f0-9]{64}$' AND "sourceHash" ~ '^[a-f0-9]{64}$' AND "sourceLinks" > 0
  AND unexplained >= 0 AND resolved BETWEEN 0 AND jsonb_array_length(movements));
ALTER TABLE "PackageCashReview" ADD CONSTRAINT package_review_shape CHECK (
  sequence > 0 AND "requestHash" ~ '^[a-f0-9]{64}$' AND decision IN ('APPROVED','RETURNED')
  AND (decision <> 'RETURNED' OR length(trim(reason)) > 0));

CREATE FUNCTION check_package_cash_links() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM "FinancialPackage" f JOIN "FinancialPackageBuild" b ON b."operationId" = f."operationId"
    JOIN background_operations o ON o.id = b."operationId"
    JOIN "PeriodMapping" m ON m.id = b."mappingId"
    JOIN "PeriodSourceDecision" s ON s.id = m."decisionId"
    JOIN "PeriodDataset" t ON t.id = s."datasetId"
    JOIN "ClientLedgerBatch" l ON l.id = NEW."batchId"
    WHERE f.id = NEW."packageId" AND o.state = 'QUEUED'
      AND (l."firmId",l."clientId",l."engagementId",l."periodId",l.entity,l.currency) =
        (b."firmId",b."clientId",b."engagementId",s."periodId",s.entity,f.currency)
      AND l."bookId" IS NOT DISTINCT FROM t."bookId" AND l."importState" = 'SEALED'
      AND l."normalizedDatasetDigest" = NEW."sourceHash"
      AND l.id = (SELECT d."batchId" FROM "ClientLedgerDecision" d JOIN "ClientLedgerBatch" g ON g.id = d."batchId"
        WHERE d."engagementId" = b."engagementId" AND d."periodId" = t."periodId" AND g."bookId" IS NOT DISTINCT FROM t."bookId"
        ORDER BY d.generation DESC LIMIT 1)
      AND jsonb_array_length(f."cashFlow") = jsonb_array_length(NEW.movements)
      AND NEW.resolved = (SELECT count(*) FROM jsonb_array_elements(NEW.movements) item WHERE item->'resolved' = 'true')
      AND NEW."sourceLinks" = (SELECT sum(jsonb_array_length(item->'links')) FROM jsonb_array_elements(NEW.movements) item)
  ) THEN RAISE EXCEPTION 'Inconsistent cash lineage' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION check_package_cash_review() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE prior "PackageCashReview"%ROWTYPE;
BEGIN
  SELECT * INTO prior FROM "PackageCashReview" WHERE "packageId" = NEW."packageId" ORDER BY sequence DESC LIMIT 1;
  IF prior.id IS DISTINCT FROM NEW."previousId" OR NEW.sequence <> coalesce(prior.sequence,0) + 1 OR NOT EXISTS (
    SELECT FROM "PackageCashLineage" l JOIN "FinancialPackage" f ON l."packageId" = f.id
    JOIN "FinancialPackageBuild" b ON b."operationId" = f."operationId"
    JOIN "ClientLedgerBatch" g ON g.id = l."batchId"
    WHERE f.id = NEW."packageId" AND b."actorId" <> NEW."actorId" AND l."linkDigest" = NEW."linkDigest"
      AND l."batchId" = (SELECT d."batchId" FROM "ClientLedgerDecision" d JOIN "ClientLedgerBatch" k ON k.id = d."batchId"
        WHERE d."engagementId" = b."engagementId" AND d."periodId" = g."periodId" AND k."bookId" IS NOT DISTINCT FROM g."bookId"
        ORDER BY d.generation DESC LIMIT 1)
      AND (NEW.decision = 'RETURNED' OR (l.unexplained = 0 AND l.resolved = jsonb_array_length(f."cashFlow")
        AND b.request#>>'{supplementaryInformation,fxCashAssessment,state}' IN ('ASSESSED_ZERO','EFFECTS_RECORDED')
        AND f.validations @> '[{"code":"CASH_FLOW_SOURCE_LINEAGE","passed":true}]'))
  ) THEN RAISE EXCEPTION 'Invalid independent cash review' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validate_cash_links BEFORE INSERT ON "PackageCashLineage" FOR EACH ROW EXECUTE FUNCTION check_package_cash_links();
CREATE TRIGGER validate_cash_review BEFORE INSERT ON "PackageCashReview" FOR EACH ROW EXECUTE FUNCTION check_package_cash_review();
CREATE TRIGGER retain_cash_links BEFORE UPDATE OR DELETE OR TRUNCATE ON "PackageCashLineage"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER retain_cash_review BEFORE UPDATE OR DELETE OR TRUNCATE ON "PackageCashReview"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
