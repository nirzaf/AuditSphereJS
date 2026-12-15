BEGIN;
-- AlterTable
ALTER TABLE "PeriodDataset" ADD COLUMN     "bookId" UUID;

-- CreateTable
CREATE TABLE "ClientLedgerProof" (
    "id" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "engagementId" UUID NOT NULL,
    "operationId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "closingId" UUID NOT NULL,
    "openingId" UUID,
    "calculationVersion" INTEGER NOT NULL DEFAULT 2,
    "evidenceReference" VARCHAR(2000) NOT NULL,
    "reviewRevision" CHAR(64) NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ClientLedgerProof_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientLedgerProofReview" (
    "id" UUID NOT NULL,
    "proofId" UUID NOT NULL,
    "reviewedByUserId" UUID NOT NULL,
    "reviewedAt" TIMESTAMPTZ(6) NOT NULL,
    "reviewRevision" CHAR(64) NOT NULL,
    "approve" BOOLEAN NOT NULL,

    CONSTRAINT "ClientLedgerProofReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientLedgerProof_operationId_key" ON "ClientLedgerProof"("operationId");

-- CreateIndex
CREATE UNIQUE INDEX "client_gl_proof_scope" ON "ClientLedgerProof"("firmId", "clientId", "engagementId", "operationId");

-- CreateIndex
CREATE UNIQUE INDEX "client_gl_proof_pair" ON "ClientLedgerProof"("batchId", "closingId", "calculationVersion");

-- CreateIndex
CREATE UNIQUE INDEX "ClientLedgerProofReview_proofId_key" ON "ClientLedgerProofReview"("proofId");

-- AddForeignKey
ALTER TABLE "PeriodDataset" ADD CONSTRAINT "client_tb_book_fk" FOREIGN KEY ("firmId", "clientId", "periodId", "bookId") REFERENCES "ClientReportingBook"("firmId", "clientId", "periodId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerProof" ADD CONSTRAINT "ClientLedgerProof_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerProof" ADD CONSTRAINT "ClientLedgerProof_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ClientLedgerBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerProof" ADD CONSTRAINT "client_gl_proof_operation" FOREIGN KEY ("firmId", "clientId", "engagementId", "operationId") REFERENCES "background_operations"("firmId", "clientId", "engagementId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerProof" ADD CONSTRAINT "ClientLedgerProof_closingId_fkey" FOREIGN KEY ("closingId") REFERENCES "PeriodDataset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerProof" ADD CONSTRAINT "ClientLedgerProof_openingId_fkey" FOREIGN KEY ("openingId") REFERENCES "PeriodDataset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerProofReview" ADD CONSTRAINT "ClientLedgerProofReview_proofId_fkey" FOREIGN KEY ("proofId") REFERENCES "ClientLedgerProof"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientLedgerProofReview" ADD CONSTRAINT "ClientLedgerProofReview_reviewedByUserId_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ClientLedgerProof" ADD CONSTRAINT gl_proof_request CHECK (
  "calculationVersion" = 2 AND length(btrim("evidenceReference")) > 0 AND "reviewRevision" ~ '^[a-f0-9]{64}$'
);
ALTER TABLE "ClientLedgerProofReview" ADD CONSTRAINT gl_proof_review CHECK ("reviewRevision" ~ '^[a-f0-9]{64}$');

CREATE FUNCTION check_gl_proof_pair() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "ClientLedgerBatch" b
    JOIN "PeriodDataset" d ON d.id = NEW."closingId" AND d."periodId" = b."periodId"
      AND d."bookId" IS NOT DISTINCT FROM b."bookId" AND d.currency = b.currency
    JOIN "ClientReportingPeriod" p ON p.id = b."periodId"
    JOIN background_operations v ON v.id = d."operationId"
    JOIN background_operations o ON o.id = NEW."operationId"
    LEFT JOIN "ClientReportingBook" k ON k.id = b."bookId"
    WHERE b.id = NEW."batchId" AND b."importState" = 'SEALED' AND d."importState" = 'SEALED'
      AND (b."firmId",b."clientId",b."engagementId") = (NEW."firmId",NEW."clientId",NEW."engagementId")
      AND (d."firmId",d."clientId",d."engagementId") = (NEW."firmId",NEW."clientId",NEW."engagementId")
      AND p.status IN ('ACTIVE','DRAFT') AND (b."bookId" IS NULL OR k.status IN ('ACTIVE','DRAFT'))
      AND o.type = 'BuildGeneralLedgerCompleteness.v1' AND o.state = 'QUEUED'
      AND v.type = 'ValidateTrialBalance.v1' AND v.state = 'COMPLETED' AND v.result->>'validationStatus' = 'Accepted'
      AND v.result->'balanced' = 'true'::jsonb
      AND EXISTS (SELECT 1 FROM "PeriodDatasetRow" r WHERE r."datasetId" = d.id AND r.entity = b.entity)
      AND NOT EXISTS (SELECT 1 FROM "PeriodDatasetRow" r WHERE r."datasetId" = d.id AND r.entity <> b.entity)
      AND (NEW."openingId" IS NULL OR EXISTS (
        SELECT 1 FROM "PeriodDataset" prior
        JOIN "ClientReportingBook" pk ON pk.id = prior."bookId"
        JOIN "ClientReportingPeriod" pp ON pp.id = prior."periodId"
        JOIN background_operations ov ON ov.id = prior."operationId"
        WHERE prior.id = NEW."openingId" AND prior."periodId" = p."priorPeriodId" AND prior.currency = b.currency
          AND (prior."firmId",prior."clientId",prior."engagementId") = (NEW."firmId",NEW."clientId",NEW."engagementId")
          AND pk.code = k.code AND pk.currency = b.currency AND pk.basis = p.basis AND pp.basis = p.basis
          AND prior."importState" = 'SEALED' AND ov.state = 'COMPLETED' AND ov.result->>'validationStatus' = 'Accepted'
          AND ov.result->'balanced' = 'true'::jsonb
          AND EXISTS (SELECT 1 FROM "PeriodDatasetRow" r WHERE r."datasetId" = prior.id AND r.entity = b.entity)
          AND NOT EXISTS (SELECT 1 FROM "PeriodDatasetRow" r WHERE r."datasetId" = prior.id AND r.entity <> b.entity)
      ))
  ) THEN RAISE EXCEPTION 'Invalid GL completeness source pair' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION retain_gl_proof_result() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE proof_id uuid;
BEGIN
  SELECT p.id INTO proof_id FROM public."ClientLedgerProof" p WHERE p."operationId" = OLD.id;
  IF proof_id IS NULL OR OLD.state <> 'QUEUED' OR NEW.state NOT IN ('COMPLETED','FAILED','CANCELLED')
    OR (NEW.id,NEW.type,NEW."firmId",NEW."clientId",NEW."engagementId") IS DISTINCT FROM
       (OLD.id,OLD.type,OLD."firmId",OLD."clientId",OLD."engagementId") THEN
    RAISE EXCEPTION 'Invalid GL completeness transition' USING ERRCODE = '23514';
  END IF;
  IF NEW.state = 'COMPLETED' AND (
    NEW.result->>'id' = proof_id::text AND NEW.result->>'calculationVersion' = '2'
    AND NEW.result->>'accountResidualDigest' ~ '^[a-f0-9]{64}$'
    AND NEW.result->>'openingMovementResidualDigest' ~ '^[a-f0-9]{64}$'
    AND NEW.result->>'status' IN ('RECONCILED','UNRECONCILED')
    AND jsonb_array_length(NEW.result->'residuals') > 0
  ) IS NOT TRUE THEN RAISE EXCEPTION 'Missing completeness result' USING ERRCODE = '23514'; END IF;
  INSERT INTO public."AuditEvent" (id,"engagementId","actorKind",action,"correlationId","resourceType","resourceId","resourceVersion",payload)
    VALUES (gen_random_uuid(),NEW."engagementId",'SERVICE','LEDGER_PROOF_' || NEW.state,NEW.id::text,'ClientLedgerProof',proof_id::text,1,
      jsonb_build_object('digest',NEW.result->>'accountResidualDigest','status',NEW.result->>'status','errorCode',NEW."errorCode"));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION retain_gl_proof_result() FROM PUBLIC;

CREATE FUNCTION validate_gl_proof_review() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "ClientLedgerProof" p JOIN background_operations o ON p."operationId" = o.id
    JOIN "Engagement" e ON e.id = p."engagementId"
    JOIN "Client" c ON c.id = p."clientId"
    JOIN "ClientLedgerBatch" b ON b.id = p."batchId"
    JOIN "ClientReportingPeriod" r ON r.id = b."periodId"
    WHERE p.id = NEW."proofId" AND p."createdByUserId" <> NEW."reviewedByUserId" AND o.state = 'COMPLETED'
      AND e.state IN ('PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION') AND c.status <> 'ARCHIVED'
      AND r.status IN ('DRAFT','ACTIVE')
      AND NOT EXISTS (SELECT 1 FROM "EngagementHold" h WHERE h."engagementId" = e.id AND h."releasedAt" IS NULL)
      AND (NOT NEW.approve OR (
        o.result->>'status' = 'RECONCILED' AND o.result->'incompleteExtract' = 'false'::jsonb
        AND p."openingId" IS NOT NULL AND o.result->>'absoluteResidual' = '0.000000'
        AND o.result->>'openingMovementResidual' = '0.000000' AND o.result->>'journalExceptionCount' = '0'
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(o.result->'residuals') line
          WHERE line->>'opening' IS NULL OR line->>'movementClosingDifference' IS DISTINCT FROM '0.000000'
             OR line->>'openingMovementDifference' IS DISTINCT FROM '0.000000')
      ))
  ) THEN RAISE EXCEPTION 'Invalid or non-independent GL completeness review' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validate_gl_proof BEFORE INSERT ON "ClientLedgerProof"
  FOR EACH ROW EXECUTE FUNCTION check_gl_proof_pair();
CREATE TRIGGER retain_gl_proof BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientLedgerProof"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
CREATE TRIGGER protect_gl_proof_result AFTER UPDATE ON background_operations
  FOR EACH ROW WHEN (OLD.type = 'BuildGeneralLedgerCompleteness.v1' OR NEW.type = 'BuildGeneralLedgerCompleteness.v1')
  EXECUTE FUNCTION retain_gl_proof_result();
CREATE TRIGGER check_gl_proof_review BEFORE INSERT ON "ClientLedgerProofReview"
  FOR EACH ROW EXECUTE FUNCTION validate_gl_proof_review();
CREATE TRIGGER retain_gl_proof_review BEFORE UPDATE OR DELETE OR TRUNCATE ON "ClientLedgerProofReview"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_transition_mutation();
COMMIT;
